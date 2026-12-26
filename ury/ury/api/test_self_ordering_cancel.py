# Guest cancel of a self-order: own session only, only before the kitchen has
# touched a ticket, safe to repeat, vetoable by the resolve hook.

import os
import subprocess
import sys
import time
from unittest.mock import MagicMock, patch

import frappe

from ury.ury.api.self_ordering import cancel_customer_order
from ury.ury.api.test_self_ordering_session_endpoints import SelfOrderPlacingFixtures, resolve_hooks

CANCEL_KOT = "ury.ury.doctype.ury_order.ury_order.cancel_kot"
CANCEL_ORDER_PATH = "ury.ury.api.self_ordering.cancel_order"

_KITCHEN_WORKER = """
import sys, time
import frappe
site, sites_path, kot, hold = sys.argv[1:5]
frappe.init(site=site, sites_path=sites_path)
frappe.connect()
frappe.db.sql("select name from `tabURY KOT` where name = %s for update", kot)
print("LOCKED", flush=True)
time.sleep(float(hold))
frappe.db.set_value("URY KOT", kot, "order_status", "Served", update_modified=False)
frappe.db.commit()
print("STARTED", flush=True)
"""


def veto_resolver(session, profile, payload, stage):
	if stage == "cancel":
		frappe.throw("Cancelling is closed for this order", frappe.ValidationError)
	return None


class StageRecorder:
	stages = []

	@classmethod
	def resolver(cls, session, profile, payload, stage):
		cls.stages.append((stage, dict(payload)))
		return None


def recording_resolver(session, profile, payload, stage):
	return StageRecorder.resolver(session, profile, payload, stage)


class TestCancelCustomerOrder(SelfOrderPlacingFixtures):
	def setUp(self):
		super().setUp()
		patcher = resolve_hooks("noop_resolver")
		patcher.start()
		self.addCleanup(patcher.stop)

	def placed(self, table=False):
		raw = self.open_real_session(table=table)[0]
		out = self.place(raw)
		return raw, out["invoice"]

	def make_kot(self, invoice, **values):
		fields = {
			"doctype": "URY KOT", "invoice": invoice, "type": "New Order", "date": frappe.utils.today(),
			"order_status": "Ready For Prepare", "naming_series": "KOT-.YYYY.-",
		}
		fields.update(values)
		doc = frappe.get_doc(fields)
		doc.flags.ignore_mandatory = True
		doc.flags.ignore_validate = True
		doc.insert(ignore_permissions=True)
		# set the status after insert: the pay-before-fire gate (before_insert) holds tickets of
		# unpaid orders as Awaiting Payment, which the cancel now treats as not yet started
		frappe.db.sql("update `tabURY KOT` set docstatus = 1, order_status = %s where name = %s",
			(fields["order_status"], doc.name))
		frappe.db.commit()
		return doc.name

	def cancel(self, raw, invoice):
		with patch(CANCEL_KOT):
			return cancel_customer_order(raw, invoice)

	def test_cancels_own_unstarted_order(self):
		raw, invoice = self.placed()
		self.make_kot(invoice)
		out = self.cancel(raw, invoice)
		self.assertEqual(out, {"invoice": invoice, "cancelled": True, "already_cancelled": False})
		self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "docstatus"), 2)
		self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "cancel_reason"), "Cancelled by the guest")
		self.assertFalse(self.session_doc(raw).invoice)

	def test_order_status_reports_a_cancelled_order(self):
		from ury.ury.api.self_ordering import get_order_status
		raw, invoice = self.placed()
		self.assertFalse(get_order_status(raw)["cancelled"])
		self.cancel(raw, invoice)
		# A member cancel from My orders leaves the session pointing at the order.
		frappe.db.set_value("URY Ordering Session", self.session_doc(raw).name, "invoice", invoice)
		status = get_order_status(raw)
		self.assertTrue(status["cancelled"])
		self.assertFalse(status["submitted"])

	def test_audit_comment_on_the_invoice(self):
		raw, invoice = self.placed()
		self.cancel(raw, invoice)
		comments = frappe.get_all(
			"Comment", filters={"reference_doctype": "POS Invoice", "reference_name": invoice, "comment_type": "Comment"},
			pluck="content",
		)
		self.assertTrue(any(self.session_doc(raw).name in c for c in comments), comments)

	def test_repeat_is_idempotent(self):
		raw, invoice = self.placed()
		self.cancel(raw, invoice)
		with patch(CANCEL_ORDER_PATH) as again:
			out = cancel_customer_order(raw, invoice)
		self.assertTrue(out["already_cancelled"])
		again.assert_not_called()

	def test_guest_can_order_again_after_cancelling(self):
		raw, invoice = self.placed()
		self.cancel(raw, invoice)
		second = self.place(raw)
		self.assertNotEqual(second["invoice"], invoice)

	def test_another_session_cannot_cancel(self):
		_raw, invoice = self.placed()
		other = self.open_real_session(table=False)[0]
		with self.assertRaises(frappe.PermissionError):
			self.cancel(other, invoice)
		self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "docstatus"), 0)

	def test_unknown_or_malformed_invoice_is_refused(self):
		raw, _invoice = self.placed()
		with self.assertRaises(frappe.PermissionError):
			self.cancel(raw, "NO-SUCH-INVOICE")
		for bad in ("", None, ["x"], {"a": 1}):
			with self.assertRaises(frappe.ValidationError):
				self.cancel(raw, bad)

	def test_invalid_session_is_refused(self):
		with self.assertRaises(frappe.PermissionError):
			cancel_customer_order("not-a-session", "X")

	def test_refused_once_the_kitchen_started(self):
		for values in ({"order_status": "Served"}, {"order_status": "Preparing"}):
			raw, invoice = self.placed()
			self.make_kot(invoice, **values)
			with self.assertRaises(frappe.ValidationError, msg=str(values)):
				self.cancel(raw, invoice)
			self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "docstatus"), 0)
			self.assertEqual(self.session_doc(raw).invoice, invoice)

	def test_refused_when_a_later_ticket_started(self):
		raw, invoice = self.placed()
		self.make_kot(invoice)
		self.make_kot(invoice, type="Order Modified", order_status="Served")
		with self.assertRaises(frappe.ValidationError):
			self.cancel(raw, invoice)

	def test_refused_once_the_bill_is_printed(self):
		raw, invoice = self.placed()
		frappe.db.set_value("POS Invoice", invoice, "invoice_printed", 1)
		with self.assertRaises(frappe.ValidationError):
			self.cancel(raw, invoice)

	def test_refused_once_submitted(self):
		raw, invoice = self.placed()
		frappe.db.set_value("POS Invoice", invoice, "docstatus", 1, update_modified=False)
		with self.assertRaises(frappe.ValidationError):
			self.cancel(raw, invoice)

	def test_hook_runs_at_stage_cancel_with_the_invoice(self):
		raw, invoice = self.placed()
		StageRecorder.stages = []
		with patch("frappe.get_hooks", _hooks_for("recording_resolver")):
			self.cancel(raw, invoice)
		stages = [s for s, _ in StageRecorder.stages]
		self.assertEqual(stages, ["cancel"])
		self.assertEqual(StageRecorder.stages[0][1]["invoice"], invoice)

	def test_hook_can_veto(self):
		raw, invoice = self.placed()
		with patch("frappe.get_hooks", _hooks_for("veto_resolver")):
			with self.assertRaises(frappe.ValidationError):
				self.cancel(raw, invoice)
		self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "docstatus"), 0)
		self.assertEqual(self.session_doc(raw).invoice, invoice)

	def test_failure_in_cancel_leaves_the_order_open(self):
		raw, invoice = self.placed()
		with patch(CANCEL_ORDER_PATH, side_effect=RuntimeError("boom")):
			with self.assertRaises(frappe.ValidationError):
				cancel_customer_order(raw, invoice)
		self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "docstatus"), 0)

	def test_cancel_is_rate_limited(self):
		raw, _invoice = self.placed()
		frappe.conf.ury_self_order_cancel_rate_limit = 2
		previous_request = getattr(frappe.local, "request", None)
		frappe.local.request = MagicMock(method="POST")
		frappe.local.request_ip = f"2001:db8::{frappe.generate_hash(length=6)}"
		frappe.local.form_dict = frappe._dict(session=raw)
		try:
			for _i in range(2):
				with self.assertRaises(frappe.PermissionError):
					self.cancel(raw, "NO-SUCH-INVOICE")
			with self.assertRaises(frappe.RateLimitExceededError):
				self.cancel(raw, "NO-SUCH-INVOICE")
		finally:
			frappe.local.request = previous_request
			frappe.conf.pop("ury_self_order_cancel_rate_limit", None)
			frappe.local.form_dict = frappe._dict()

	def test_race_with_kitchen_start_refuses_the_cancel(self):
		"""The kitchen holds the ticket row, then starts it; a cancel arriving
		meanwhile waits for it, finds the ticket started and refuses."""
		raw, invoice = self.placed()
		kot = self.make_kot(invoice)
		env = dict(os.environ, PYTHONPATH=os.pathsep.join(sys.path))
		worker = subprocess.Popen(
			[sys.executable, "-c", _KITCHEN_WORKER, frappe.local.site, frappe.local.sites_path, kot, "3"],
			stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
		)
		try:
			self.assertEqual(worker.stdout.readline().strip(), "LOCKED")
			began = time.time()
			with self.assertRaises(frappe.ValidationError):
				self.cancel(raw, invoice)
			self.assertGreater(time.time() - began, 1.5, "the cancel must have waited for the kitchen's lock")
		finally:
			worker.communicate(timeout=60)
		self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "docstatus"), 0)

	def test_an_action_on_another_orders_ticket_does_not_hold_up_the_cancel(self):
		_other_raw, other = self.placed()
		raw, invoice = self.placed()
		other_kot = self.make_kot(other)
		self.make_kot(invoice)
		env = dict(os.environ, PYTHONPATH=os.pathsep.join(sys.path))
		worker = subprocess.Popen(
			[sys.executable, "-c", _KITCHEN_WORKER, frappe.local.site, frappe.local.sites_path, other_kot, "6"],
			stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
		)
		try:
			self.assertEqual(worker.stdout.readline().strip(), "LOCKED")
			self.assertTrue(self.cancel(raw, invoice)["cancelled"])
			self.assertIsNone(worker.poll(), "the cancel must not wait for the other order's ticket")
		finally:
			worker.communicate(timeout=60)

	def test_race_cancel_first_then_kitchen_finds_the_ticket_cancelled(self):
		raw, invoice = self.placed()
		kot = self.make_kot(invoice)
		self.cancel(raw, invoice)
		self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "docstatus"), 2)
		with self.assertRaises(frappe.ValidationError):
			# A kitchen action after the cancel finds a cancelled order.
			frappe.get_doc("POS Invoice", invoice).submit()
		self.assertTrue(frappe.db.exists("URY KOT", kot))


def _hooks_for(name):
	real = frappe.get_hooks

	def get_hooks(hook=None, *args, **kwargs):
		if hook == "self_ordering_resolve_order":
			return [f"{__name__}.{name}"]
		return real(hook, *args, **kwargs)

	return get_hooks
