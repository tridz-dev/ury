"""URY's own Pay Online when the gateway fails: no unpaid bill looks paid, and no payment is lost or taken twice."""

import os
import subprocess
import sys
import time
from unittest.mock import patch

import frappe
from frappe.integrations.utils import create_request_log
from frappe.utils import add_to_date, now_datetime

from ury.ury.api.self_ordering import create_payment_request, get_order_status, get_payment_status
from ury.ury.api.test_self_ordering_session_endpoints import PayOnlineFixtures
from ury.ury.doctype.ury_order.ury_order import submit_order_invoice
from ury.ury.utils import pay_online
from ury.ury.utils.online_payments import paid_online

CONTROLLER = "erpnext.accounts.doctype.payment_request.payment_request._get_payment_gateway_controller"


class PhoneGateway:
	"""Logs and refuses the way Mpesa does: the log commits, then an error is thrown."""

	def __init__(self, does="accept"):
		self.does, self.asked = does, []

	def validate_transaction_currency(self, currency):
		pass

	def request_for_payment(self, **kwargs):
		self.asked.append((kwargs["reference_docname"], kwargs["request_amount"]))
		if self.does == "timeout":
			frappe.throw("Issue detected with Mpesa configuration")
		if self.does == "die":
			os._exit(9)
		if self.does == "slow":
			time.sleep(3)
		refused = {"errorMessage": "Bad number"} if self.does == "refuse" else None
		create_request_log(kwargs, "Host", "Mpesa", frappe.generate_hash(length=12), refused)
		if refused:
			frappe.throw("Transaction Error")
		if self.does == "accept, then fail":
			raise RuntimeError("worker lost its connection")


_OTHER_TAP = """
import sys
import frappe
from unittest.mock import patch
site, sites_path, raw, does = sys.argv[1:5]
frappe.init(site=site, sites_path=sites_path)
frappe.connect()
frappe.set_user("Guest")
from ury.ury.api.test_pay_online import CONTROLLER, PhoneGateway
from ury.ury.api.self_ordering import create_payment_request
with patch(CONTROLLER, return_value=PhoneGateway(does)):
    out = create_payment_request(raw)
frappe.db.commit()
print("request", out["payment_request"])
"""


class TestPayOnlineFailures(PayOnlineFixtures):
	def setUp(self):
		super().setUp()
		self.use_channel("Phone")
		self.raw = self.web_session()
		self.inv = self.order(self.raw)[0]["invoice"]
		frappe.db.commit()

	def tap(self, does="accept"):
		"""One request: committed when it is answered, rolled back when it fails."""
		self.gateway = PhoneGateway(does)
		with patch(CONTROLLER, return_value=self.gateway):
			try:
				out = create_payment_request(self.raw)
			except Exception:
				frappe.db.rollback()
				raise
		frappe.db.commit()
		return out["payment_request"]

	def other_tap(self, does):
		"""The same tap in a process of its own."""
		return subprocess.Popen(
			[sys.executable, "-c", _OTHER_TAP, frappe.local.site, frappe.local.sites_path, self.raw, does],
			env=dict(os.environ, PYTHONPATH=os.pathsep.join(sys.path)), stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)

	def refused(self, does="accept"):
		with self.assertRaises(frappe.ValidationError) as error:
			self.tap(does)
		return getattr(error.exception, "code", None)

	def paid(self, request):
		"""The gateway's callback, in its own request."""
		frappe.get_doc("Payment Request", request).run_method("on_payment_authorized", "Completed")
		frappe.db.commit()

	def bill(self):
		return frappe.get_doc("POS Invoice", self.inv)

	def rows(self):
		return [(row.amount, row.reference_no) for row in self.bill().payments]

	def todos(self, request, **filters):
		return frappe.get_all("ToDo", filters={"reference_type": "Payment Request", "reference_name": request, **filters}, pluck="name")

	def draft(self):
		return frappe.get_value("Payment Request", {"reference_name": self.inv, "docstatus": 0})

	def close(self):
		try:
			return submit_order_invoice(self.inv)
		finally:
			frappe.db.rollback()

	def later(self, request):
		frappe.db.set_value("Payment Request", request, "creation", add_to_date(now_datetime(), minutes=-1), update_modified=False)
		frappe.db.commit()

	def assert_unpaid(self):
		self.assertEqual(self.rows(), [(0, None)])
		self.assertEqual(paid_online(self.bill()), 0)
		self.assertFalse(get_order_status(self.raw)["fully_paid_online"])

	def test_a_gateway_error_leaves_nothing_on_the_bill_and_can_be_tried_again(self):
		for channel in ("Phone", "Email"):
			with self.subTest(channel=channel):
				self.use_channel(channel)
				if channel == "Email":
					# the same gateway asked for a link: it logs, then fails
					with patch.object(PhoneGateway, "get_payment_url", create=True, side_effect=lambda **k: PhoneGateway(
						"refuse").request_for_payment(**k, request_amount=k["amount"])):
						self.refused()
				else:
					self.refused("refuse")
				self.assert_unpaid()
				with self.assertRaises(frappe.ValidationError):
					self.close()
				self.assertIsNone(self.draft())
				self.assertIsNone(pay_online.unanswered(self.inv))
		self.use_channel("Phone")
		request = self.tap()
		self.assertEqual(self.gateway.asked, [(request, 120)])
		self.assertEqual(self.todos(request), [])
		self.assert_unpaid()

	def test_no_answer_stops_a_second_prompt_and_the_close_until_a_manager_looked(self):
		self.refused("timeout")
		self.assert_unpaid()
		request = self.draft()
		self.assertTrue(self.todos(request, status="Open"))
		self.assertEqual(self.refused(), "PAYMENT_NOT_CHECKED")
		self.assertEqual(self.gateway.asked, [])
		with self.assertRaisesRegex(frappe.ValidationError, "did not answer"):
			self.close()
		# not paid, says the manager: the guest can pay online again
		todo = frappe.get_doc("ToDo", self.todos(request)[0])
		todo.status = "Closed"
		todo.save(ignore_permissions=True)
		frappe.db.commit()
		self.assertNotEqual(self.tap(), request)
		self.assertEqual(len(self.gateway.asked), 1)

	def test_a_payment_whose_answer_was_lost_is_on_the_bill_and_not_asked_again(self):
		for lost in ("timeout", "accept, then fail"):
			with self.subTest(lost=lost):
				self.refused(lost)
				request = self.draft()
				self.assertEqual(self.refused(), "PAYMENT_NOT_CHECKED")
				self.paid(request)
				self.assertEqual(self.rows(), [(120, pay_online.reference(request))])
				self.assertEqual(paid_online(self.bill()), 120)
				self.assertTrue(get_order_status(self.raw)["fully_paid_online"])
				self.assertEqual(self.todos(request), [])
				self.assertEqual(self.refused(), "ALREADY_PAID")
				self.paid(request)  # reported twice
				self.assertEqual(len(self.rows()), 1)
				self.raw = self.web_session()
				self.inv = self.order(self.raw)[0]["invoice"]
				frappe.db.commit()

	def test_the_reply_to_the_guest_was_lost(self):
		request = self.tap()
		self.assertEqual(self.tap(), request)
		self.assertEqual(self.gateway.asked, [])
		self.paid(request)
		self.assertEqual(self.refused(), "ALREADY_PAID")
		self.assertEqual(self.rows(), [(120, pay_online.reference(request))])

	def test_a_worker_that_dies_during_the_call(self):
		dead = self.other_tap("die")
		_out, errors = dead.communicate(timeout=120)
		self.assertEqual(dead.returncode, 9, errors[-1500:])
		frappe.db.commit()
		self.assert_unpaid()
		self.assertEqual(self.refused(), "PAYMENT_NOT_CHECKED")

	def test_two_taps_at_once_ask_the_guest_once(self):
		taps = [self.other_tap("slow"), self.other_tap("slow")]
		answers = [tap.communicate(timeout=120) for tap in taps]
		self.assertEqual([tap.returncode for tap in taps], [0, 0], answers)
		requests = {out.strip().splitlines()[-1].split()[1] for out, _errors in answers}
		self.assertEqual(len(requests), 1)
		frappe.db.commit()
		self.assertEqual(frappe.db.count("Integration Request", {"reference_docname": requests.pop()}), 1)
		self.assertEqual(frappe.db.count("Payment Request", {"reference_name": self.inv}), 1)

	def test_an_earlier_prompt_answered_late_counts(self):
		first = self.tap()
		self.later(first)
		second = self.tap()
		self.assertNotEqual(first, second)
		self.paid(first)
		self.assertEqual(self.refused(), "ALREADY_PAID")
		self.assertEqual(paid_online(self.bill()), 120)

	def test_only_the_next_round_is_asked_after_a_payment(self):
		self.paid(self.tap())
		self.order(self.raw)
		frappe.db.commit()
		request = self.tap()
		self.assertEqual(self.gateway.asked, [(request, 120)])

	def test_a_payment_that_could_not_be_added_is_not_asked_again_and_is_added_later(self):
		request = self.tap()
		with patch.object(pay_online, "_book", side_effect=RuntimeError("locked")):
			self.paid(request)
		self.assertEqual(self.rows(), [(0, None)])
		self.assertEqual(self.refused(), "ALREADY_PAID")
		get_payment_status(self.raw)
		self.assertEqual(self.rows(), [(120, pay_online.reference(request))])

	def test_money_for_a_closed_bill_is_told_to_the_managers(self):
		request = self.tap()
		frappe.db.set_value("POS Invoice", self.inv, {"docstatus": 1, "outstanding_amount": 0})
		frappe.db.commit()
		self.paid(request)
		self.assertEqual(self.rows(), [(0, None)])
		self.assertTrue(self.todos(request, status="Open"))
		frappe.db.set_value("POS Invoice", self.inv, "docstatus", 2)
		frappe.db.commit()

	def test_a_bill_that_changed_while_it_was_unlocked_is_asked_at_its_new_price(self):
		real, changed = pay_online.lock_bill, []

		def lock(invoice):
			real(invoice)
			if len(changed) < 2:
				changed.append(1)
				if len(changed) == 2:
					frappe.db.set_value("POS Invoice", invoice, {"grand_total": 130, "rounded_total": 130})

		with patch.object(pay_online, "lock_bill", side_effect=lock):
			request = self.tap()
		self.assertEqual(self.gateway.asked, [(request, 130)])
		self.assertIsNone(self.draft())
