"""Only a role on the POS Profile's list gives money back; without a list, a URY Manager (DECISIONS_PLAN R3)."""

import csv
import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury import hooks as ury_hooks
from ury.ury.doctype.ury_order import ury_order
from ury.ury.hooks import ury_pos_invoice as hooks
from ury.ury.utils import branch_access

CASHIER, MANAGER = ["URY Cashier"], ["URY Manager"]


class WentOn(Exception):
	"""The checks are passed and the cancel starts to change things."""


class TestRefundAccess(unittest.TestCase):
	def setUp(self):
		self.roles, self.user, self.listed, self.allowed, self.online = CASHIER, "a@x", ["Creek"], [], 0
		# "Kiosk" lets a cashier refund, "Shop" has no branch.
		profile = lambda dt, name: frappe._dict(  # noqa: E731
			name=name, branch=None if name == "Shop" else "Creek", role_allowed_to_refund=[
				frappe._dict(role=role) for role in (CASHIER if name == "Kiosk" else self.allowed)])
		self.saved = {}
		others = ("calculate_and_set_times", "validate_invoice_print", "check_payment", "ro_reload_submit",
			"set_commission_attribution", "apply_disposable_items", "_open_shift_user")
		for patcher in (
			*(patch.object(hooks, name) for name in others),
			patch.object(frappe, "get_roles", side_effect=lambda *a: self.roles),
			patch.object(frappe, "get_cached_doc", side_effect=profile),
			patch.object(frappe, "get_all", side_effect=lambda *a, **k: self.listed),
			patch.object(frappe, "has_permission", return_value=True),
			patch.object(frappe, "db", MagicMock(get_value=lambda dt, name, *a, **k: self.saved.get(name))),
			patch.object(branch_access, "get_permitted_documents", return_value=[]),
			patch.object(hooks, "now_datetime"),
			patch.object(ury_order, "paid_online", side_effect=lambda bill: self.online),
			patch.object(ury_order, "paid_by_payment_request", return_value=0),
			patch.object(ury_order, "can_make_refund_task", return_value=True),
			patch.object(ury_order, "cancel_kot", side_effect=WentOn),
		):
			patcher.start()
			self.addCleanup(patcher.stop)

	def bill(self, **values):
		return frappe._dict(dict(name="S1", pos_profile="Till 1", branch="Creek", docstatus=0, payments=[], flags=frappe._dict()) | values)

	def signed_in(self):
		return patch.object(frappe, "session", frappe._dict(user=self.user))

	def cancel_order(self, **values):
		with self.signed_in(), patch.object(frappe, "get_doc", return_value=self.bill(**values)):
			ury_order.cancel_order("S1", "guest left")

	def give_back(self, **values):
		with self.signed_in():
			hooks.before_submit(self.bill(is_return=1, docstatus=1, **values), None)

	def cancel_in_desk(self, **values):
		with self.signed_in():
			hooks.before_cancel(self.bill(docstatus=2, **values), None)

	def refused(self, step, words="not allowed to refund or cancel a paid order", **values):
		with self.assertRaisesRegex(frappe.PermissionError, words):
			step(**values)

	def test_a_cashier_cancels_an_unpaid_order_only(self):
		with self.assertRaises(WentOn):
			self.cancel_order()
		self.refused(self.cancel_order, docstatus=1)
		self.online = 40
		self.refused(self.cancel_order)

	def test_a_cashier_makes_no_return_and_cancels_no_closed_bill_in_desk(self):
		self.refused(self.give_back)
		self.refused(self.cancel_in_desk)

	def all_of_them(self):
		for paid in (dict(docstatus=1), dict(docstatus=0)):
			self.online = 40
			with self.assertRaises(WentOn):
				self.cancel_order(**paid)
		self.give_back()
		self.cancel_in_desk()

	def test_a_manager_may_when_there_is_no_list(self):
		self.roles = MANAGER
		self.all_of_them()

	def test_a_cashier_may_when_listed(self):
		self.allowed = ["URY Cashier", "URY Manager"]
		self.all_of_them()

	def test_the_list_replaces_the_manager(self):
		self.allowed, self.roles = ["URY Admin"], MANAGER
		self.refused(self.give_back, "one of these roles: URY Admin")

	def test_a_manager_of_another_branch(self):
		self.roles, self.listed = MANAGER, ["Marina"]
		self.refused(self.give_back, "access to this branch")
		self.refused(self.cancel_in_desk, "access to this branch")
		self.refused(self.cancel_order, "another branch", docstatus=1)

	def test_system_manager_and_server_jobs(self):
		self.allowed, self.listed = ["URY Manager"], []
		self.user, self.roles = "sys@x", ["System Manager"]
		self.all_of_them()
		self.user, self.roles = "Administrator", []
		self.all_of_them()

	def test_the_steps_of_an_allowed_cancel_and_a_sale_are_not_asked_again(self):
		with self.signed_in():
			hooks.before_cancel(self.bill(flags=frappe._dict(ury_cancel_order=True)), None)
			hooks.before_submit(self.bill(docstatus=1), None)

	def test_a_return_follows_the_till_of_its_bill(self):
		self.saved["S0"] = frappe._dict(pos_profile="Till 1", branch="Creek")
		for own in (dict(pos_profile="Kiosk"), dict(pos_profile="Shop", branch=None)):
			with self.subTest(own):
				self.refused(self.give_back, name="R1", return_against="S0", **own)
		self.saved["S0"].pos_profile = "Kiosk"
		self.give_back(name="R1", return_against="S0", pos_profile="Kiosk")
		self.saved["S0"].branch = "Marina"
		self.refused(self.give_back, "access to this branch", name="R1", return_against="S0", pos_profile="Kiosk")

	def test_a_cancel_follows_the_saved_bill(self):
		self.saved["S1"] = frappe._dict(pos_profile="Till 1", branch="Creek")
		self.refused(self.cancel_in_desk, pos_profile="Kiosk")

	def discard(self, online=0, requested=0):
		# The document sent has no payment; the saved one counts.
		with (
			patch.object(frappe, "get_doc", return_value=self.bill(saved=1)),
			patch.object(hooks, "paid_online", side_effect=lambda bill: online if bill.get("saved") else 0),
			patch.object(hooks, "paid_by_payment_request", return_value=requested),
		):
			hooks.before_discard(self.bill(), None)

	def test_an_order_paid_online_is_not_discarded_by_anyone(self):
		self.discard()  # not paid, or refunded
		for roles in (CASHIER, MANAGER, ["System Manager"]):
			self.roles = roles
			for paid in (dict(online=40), dict(requested=40)):
				with self.assertRaisesRegex(frappe.ValidationError, "Use Cancel Order in the POS"):
					self.discard(**paid)
		self.assertEqual(ury_hooks.doc_events["POS Invoice"]["before_discard"], "ury.ury.hooks.ury_pos_invoice.before_discard")

	def test_the_messages_are_in_arabic(self):
		with open(frappe.get_app_path("ury", "translations", "ar.csv"), encoding="utf-8") as file:
			known = {row[0] for row in csv.reader(file) if len(row) > 1 and row[1]}
		for text in ("You don't have access to this branch",
			"You are not allowed to refund or cancel a paid order. Ask someone with one of these roles: {0}.",
			"Money was paid online for this order, so it cannot be discarded. Use Cancel Order in the POS, which also asks for the refund."):
			self.assertIn(text, known)

	def test_a_till_without_a_branch_is_not_a_ury_till(self):
		with self.signed_in(), patch.object(frappe, "get_cached_doc", return_value=frappe._dict()):
			hooks.before_submit(self.bill(is_return=1, branch=None), None)


if __name__ == "__main__":
	unittest.main()
