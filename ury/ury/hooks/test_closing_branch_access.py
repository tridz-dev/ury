"""A shift is closed only by its cashier or a manager of its branch, also when the closing entry is created directly (RS-14)."""

import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.ury.doctype.sub_pos_closing.sub_pos_closing import SubPOSClosing
from ury.ury.hooks import ury_pos_closing_entry
from ury.ury.utils import branch_access

BRANCH = {"Till 1": "Branch 1", "Till 2": "Branch 2", "Shop": None}
OPENING = {"POE-1": "Till 1", "POE-2": "Till 2", "POE-3": "Shop"}


class PastTheCheck(Exception):
	"""Raised by the first step after the branch check."""


def get_value(doctype, name, fieldname=None, *args, **kwargs):
	if doctype == "POS Opening Entry":
		return frappe._dict(user="cashier@example.com", pos_profile=OPENING[name])
	return BRANCH.get(name)


class TestClosingBranch(unittest.TestCase):
	def close(self, kind, opening, profile, user="manager@example.com", roles=("URY Manager",), branches=("Branch 1",),
			closing_user="cashier@example.com"):
		doc = frappe._dict(pos_opening_entry=opening, pos_profile=profile, user=closing_user)

		def get_all(doctype, **kwargs):
			if doctype == "URY User":
				return list(branches)
			raise PastTheCheck

		with (
			patch.object(frappe, "session", frappe._dict(user=user)),
			patch.object(frappe, "get_roles", return_value=list(roles)),
			patch.object(frappe, "db", MagicMock(get_value=get_value)),
			patch.object(frappe, "get_all", side_effect=get_all),
			patch.object(branch_access, "get_permitted_documents", return_value=[]),
			patch.object(ury_pos_closing_entry, "populate_pos_transactions", side_effect=PastTheCheck),
		):
			if kind == "sub":
				SubPOSClosing.validate(doc)
			else:
				ury_pos_closing_entry.validate(doc, "validate")

	def check(self, error, *args, **kwargs):
		for kind in ("main", "sub"):
			with self.subTest(kind=kind), self.assertRaises(error):
				self.close(kind, *args, **kwargs)

	def test_a_manager_closes_the_shift_of_a_cashier_in_the_own_branches(self):
		self.check(PastTheCheck, "POE-1", "Till 1")
		self.check(PastTheCheck, "POE-2", "Till 2", branches=("Branch 1", "Branch 2"))

	def test_nobody_closes_a_shift_of_another_branch(self):
		self.check(frappe.PermissionError, "POE-2", "Till 2")
		self.check(frappe.PermissionError, "POE-2", "Till 2", user="cashier@example.com", roles=("URY Cashier",))

	def test_naming_the_own_till_does_not_open_the_shift_of_another(self):
		self.check(frappe.PermissionError, "POE-2", "Till 1")

	def test_the_day_rollover_closes_every_branch(self):
		self.check(PastTheCheck, "POE-2", "Till 2", user="Administrator", roles=(), branches=())

	def test_a_cashier_closes_the_own_shift(self):
		self.check(PastTheCheck, "POE-1", "Till 1", user="cashier@example.com", roles=("URY Cashier",))

	def test_a_cashier_does_not_close_the_shift_of_a_colleague(self):
		for name in ("cashier@example.com", "colleague@example.com"):
			self.check(frappe.ValidationError if name.startswith("colleague") else frappe.PermissionError, "POE-1", "Till 1",
				user="colleague@example.com", roles=("URY Cashier",), closing_user=name)

	def test_nobody_closes_a_shift_under_another_name(self):
		self.check(frappe.ValidationError, "POE-1", "Till 1", closing_user="manager@example.com")
		self.check(frappe.ValidationError, "POE-1", "Till 1", user="Administrator", roles=(), closing_user="Administrator")

	def test_a_till_without_a_branch_is_left_alone(self):
		self.check(PastTheCheck, "POE-3", "Shop", branches=())


if __name__ == "__main__":
	unittest.main()
