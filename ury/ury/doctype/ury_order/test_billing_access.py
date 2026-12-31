"""Who may take payment: the roles the POS Profile names, in their own branches (RS-10)."""

import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.loyalty.tests.utils import FakeDoc
from ury.ury.doctype.ury_order import ury_order
from ury.ury.utils import branch_access

PROFILES = {"Till 1": ["URY Cashier"], "Open Till": ["URY Cashier", "URY Captain"], "No Roles": []}


class TestBillingAccess(unittest.TestCase):
	def run_as(self, roles, call, user="staff@example.com", branches=("Branch 1",), saved_profile="Till 1"):
		doc = FakeDoc(name="POS-1", branch="Branch 1", pos_profile=saved_profile, docstatus=0, payments=[],
			grand_total=10.0, rounded_total=10.0)
		profile = lambda dt, name: frappe._dict(  # noqa: E731
			name=name, role_allowed_for_billing=[frappe._dict(role=role) for role in PROFILES[name]])
		with (
			patch.object(frappe, "get_roles", return_value=list(roles)),
			patch.object(frappe, "session", frappe._dict(user=user)),
			patch.object(frappe, "db", MagicMock(get_value=MagicMock(return_value=saved_profile))),
			patch.object(frappe, "get_cached_doc", side_effect=profile),
			patch.object(frappe, "get_cached_value", return_value="Cash"),
			patch.object(frappe, "get_doc", return_value=doc),
			patch.object(branch_access, "get_permitted_documents", return_value=[]),
			patch.object(frappe, "get_all", return_value=list(branches)),
			# the table locks and the moved-order check read real rows; test_table_locks covers them
			patch.object(ury_order, "lock_tables"),
			patch.object(ury_order, "_refuse_moved_order"),
			patch.object(ury_order, "_prepare_invoice_for_payment", return_value=(doc, None)),
			patch.object(ury_order, "_get_closing_user", return_value=None),
			patch.object(ury_order, "_run_make_invoice_extensions"),
			patch.object(ury_order, "_submit_and_release_tables") as submit,
		):
			try:
				call()
			finally:
				self.changed = submit.called or bool(doc.get("saved"))
		return self.changed

	def pay(self, pos_profile="Till 1"):
		cash = [{"mode_of_payment": "Cash", "amount": 10}]
		return lambda: ury_order.make_invoice("C", cash, "c", pos_profile, "o", invoice="POS-1", submit_invoice=0)

	def close(self):
		ury_order.submit_order_invoice("POS-1")

	def refused(self, *args, **kwargs):
		with self.assertRaises(frappe.PermissionError):
			self.run_as(*args, **kwargs)
		self.assertFalse(self.changed)

	def test_a_named_role_may_bill(self):
		for call in (self.pay(), self.close):
			self.assertTrue(self.run_as(["URY Cashier"], call))

	def test_other_roles_may_not(self):
		for call in (self.pay(), self.close):
			self.refused(["URY Captain"], call)

	def test_a_profile_without_billing_roles_still_takes_payment(self):
		for call in (self.pay("No Roles"), self.close):
			self.assertTrue(self.run_as(["URY Captain"], call, saved_profile="No Roles"))
			self.refused(["URY Captain"], call, saved_profile="No Roles", branches=("Branch 2",))
		# Naming that profile does not open a bill of a profile that has roles.
		self.refused(["URY Captain"], self.pay("No Roles"))

	def test_another_branch_is_refused(self):
		for call in (self.pay(), self.close):
			self.refused(["URY Cashier"], call, branches=["Branch 2"])

	def test_any_of_the_users_branches_will_do(self):
		self.assertTrue(self.run_as(["URY Cashier"], self.close, branches=["Branch 2", "Branch 1"]))

	def test_both_the_bills_and_the_tills_profile_must_allow_it(self):
		self.refused(["URY Captain"], self.pay("Open Till"))
		self.refused(["URY Captain"], self.pay("Till 1"), saved_profile="Open Till")

	def test_server_side_settlement_is_not_stopped(self):
		self.assertTrue(self.run_as(["Administrator"], self.close, user="Administrator", branches=[]))


if __name__ == "__main__":
	unittest.main()
