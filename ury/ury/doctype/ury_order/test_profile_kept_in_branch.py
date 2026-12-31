"""A save may not put a bill under a POS Profile of another branch; a bill that already is there stays usable (UB-242, R21-2)."""

import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.ury.doctype.ury_order import ury_order
from ury.ury.hooks import ury_pos_invoice as hooks

BRANCH = {"Till A": "A", "Till A2": "A", "Till B": "B", "Shop": None}


class TestProfileKeptInBranch(unittest.TestCase):
	def setUp(self):
		self.bills, self.admin = {}, False

		def get_value(doctype, name, field, **kwargs):
			return BRANCH[name] if doctype == "POS Profile" else self.bills.get(name)

		for patcher in (
			patch.object(frappe, "db", MagicMock(get_value=get_value)),
			patch.object(ury_order, "is_administrator", side_effect=lambda: self.admin),
		):
			patcher.start()
			self.addCleanup(patcher.stop)

	def save(self, profile, branch, before=None, **values):
		doc = MagicMock(pos_profile=profile, branch=branch)
		doc.get = {"pos_profile": profile, "branch": branch, **values}.get
		saved = before and frappe._dict(pos_profile=before[0], branch=before[1])
		doc.get_doc_before_save.return_value = saved
		ury_order.check_profile_kept_in_branch(doc)

	def refused(self, *args, **kwargs):
		with self.assertRaisesRegex(frappe.PermissionError, "does not belong to branch"):
			self.save(*args, **kwargs)

	def test_an_open_bill_does_not_get_another_branch(self):
		own = ("Till A", "A")
		self.save("Till A2", "A", own)
		self.refused("Till B", "A", own)
		self.refused("Till B", "B", own)
		self.refused("Till A", "B", own)  # the first of two steps
		self.refused("Shop", "A", own)

	def test_a_new_bill_is_checked_too(self):
		self.save("Till A", "A")
		self.save("Till A", None)
		self.save("Shop", "A")  # ERPNext's own till, with a default branch
		self.refused("Till B", "A")

	def test_a_bill_that_already_has_another_branch_stays_usable(self):
		mixed = ("Till B", "A")
		self.save("Till B", "A", mixed)  # edited, merged or closed as it is
		self.save("Till A", "A", mixed)  # paid at a till of its branch
		self.save("Till B", "B", mixed)
		self.save("Till A", "A", ("Till A", None))  # an old bill gets its branch
		self.refused("Till B", None, ("Till A", None))
		self.refused("Till B", "B", ("Till A", None))

	def test_a_return_or_split_copies_its_bill(self):
		self.bills["S0"] = frappe._dict(pos_profile="Till B", branch="A")
		for field in ("return_against", "custom_split_from", "amended_from"):
			self.save("Till B", "A", **{field: "S0"})
		self.bills["S0"] = frappe._dict(pos_profile="Till A", branch="A")
		self.refused("Till B", "A", return_against="S0")

	def test_server_jobs_pass(self):
		self.admin = True
		self.save("Till B", "A")

	def test_every_save_asks(self):
		with patch.object(hooks, "check_profile_kept_in_branch", side_effect=frappe.PermissionError) as check:
			with self.assertRaises(frappe.PermissionError):
				hooks.validate(MagicMock(), "validate")
		check.assert_called_once()
