"""A manager reaches a shift another cashier left open, and nobody works on bills of another branch (RS-14, RS-11)."""

import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.ury.utils import branch_access
from ury.ury_pos import api

OPEN = [frappe._dict(name="POE-1", user="cashier@example.com"), frappe._dict(name="POE-2", user="manager@example.com")]


class Case(unittest.TestCase):
	def as_user(self, user, roles, branches):
		def get_all(doctype, filters=None, **kwargs):
			if doctype == "URY User":
				return list(branches)
			return [entry for entry in OPEN if filters.get("user") in (None, entry.user)]

		for patcher in (
			patch.object(frappe, "session", frappe._dict(user=user)),
			patch.object(frappe, "get_roles", return_value=roles),
			patch.object(frappe, "has_permission", return_value=True),
			patch.object(frappe, "get_all", side_effect=get_all),
			patch.object(frappe, "db", MagicMock(get_value=MagicMock(return_value="Branch 1"))),
			patch.object(branch_access, "get_permitted_documents", return_value=[]),
			patch.object(frappe, "get_cached_value", return_value="Asha"),
		):
			patcher.start()
			self.addCleanup(patcher.stop)


class TestOpenShifts(Case):
	def names(self):
		return [entry.name for entry in api.get_open_pos_opening_entries("Till 1")]

	def test_a_manager_sees_the_shift_of_a_cashier(self):
		self.as_user("manager@example.com", ["URY Manager"], ["Branch 1"])
		self.assertEqual(self.names(), ["POE-1", "POE-2"])
		self.assertEqual(api.get_open_pos_opening_entries("Till 1")[0].full_name, "Asha")

	def test_a_manager_of_several_branches_reaches_each_of_them(self):
		self.as_user("manager@example.com", ["URY Manager"], ["Branch 2", "Branch 1"])
		self.assertEqual(self.names(), ["POE-1", "POE-2"])
		api._validate_checklist_branch("Till 1")  # needed to close the shift

	def test_a_manager_of_another_branch_is_refused(self):
		self.as_user("manager@example.com", ["URY Manager"], ["Branch 2"])
		with self.assertRaises(frappe.PermissionError):
			self.names()
		with self.assertRaises(frappe.PermissionError):
			api._validate_checklist_branch("Till 1")

	def test_a_cashier_sees_only_the_own_shift(self):
		self.as_user("cashier@example.com", ["URY Cashier"], ["Branch 1"])
		self.assertEqual(self.names(), ["POE-1"])


class TestMergeBills(Case):
	def merge(self):
		doc = lambda dt, name: MagicMock(  # noqa: E731
			branch="Branch 1", docstatus=0, custom_merged_pos_invoice=None, items=[], **{"get.return_value": None})
		with patch.object(frappe, "get_doc", side_effect=doc), patch.object(frappe, "log_error"):
			return api.merge_bills("POS-1", "POS-2")

	def test_bills_of_another_branch_are_refused(self):
		self.as_user("cashier@example.com", ["URY Cashier"], ["Branch 2"])
		with self.assertRaises(frappe.PermissionError):
			self.merge()

	def test_bills_of_the_own_branch_get_past_the_check(self):
		self.as_user("cashier@example.com", ["URY Cashier"], ["Branch 1"])
		self.assertEqual(self.merge()["message"], "The selected bill has no items to merge.")


if __name__ == "__main__":
	unittest.main()
