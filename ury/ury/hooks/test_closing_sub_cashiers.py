"""A main closing adds every sub closing of its own till and shift, and no other."""

import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.ury.hooks.ury_pos_closing_entry import calculate_closing_amount


def sub(name, cash, start="2026-12-31 10:00:00", profile="Till 1", docstatus=1):
	return frappe._dict(name=name, pos_profile=profile, period_start_date=start, posting_date=start[:10], docstatus=docstatus,
		cash=cash)


class Closing(frappe._dict):
	def is_new(self):
		return False


MATCH = {
	"=": lambda value, wanted: value == wanted,
	">=": lambda value, wanted: value >= wanted,
	"<=": lambda value, wanted: value <= wanted,
	"between": lambda value, wanted: wanted[0] <= value <= wanted[1],
}


class TestSubClosingsOfTheShift(unittest.TestCase):
	def total(self, *subs, profile="Till 1"):
		"""Cash of the main closing, 09:00 to 22:00, where the main cashier counted 650."""

		def get_all(doctype, filters, fields):
			return [s for s in subs if all(MATCH[op](s[field], wanted) for field, op, wanted in filters)]

		def get_value(doctype, filters, fieldname):
			if doctype == "POS Profile":
				return 1
			return next(s.cash for s in subs if s.name == filters["parent"])

		row = frappe._dict(mode_of_payment="Cash", expected_amount=1000.0, custom_closing_amount=650.0)
		doc = Closing(pos_profile=profile, posting_date="2026-12-31", period_start_date="2026-12-31 09:00:00",
			period_end_date="2026-12-31 22:00:00", payment_reconciliation=[row])
		with (
			patch.object(frappe, "db", MagicMock(get_value=get_value)),
			patch.object(frappe, "get_all", side_effect=get_all),
			patch.object(frappe, "throw", side_effect=frappe.ValidationError),
		):
			calculate_closing_amount(doc, "validate")
		self.assertEqual(row.difference, row.closing_amount - 1000)
		return row.closing_amount

	def test_two_branches_closing_at_the_same_time(self):
		subs = (sub("B", 80.0, profile="Till 2"), sub("A", 300.0))
		self.assertEqual(self.total(*subs), 950)
		self.assertEqual(self.total(*subs, profile="Till 2"), 730)

	def test_every_sub_cashier_is_added(self):
		self.assertEqual(self.total(sub("A", 300.0), sub("C", 50.0, start="2026-12-31 15:00:00")), 1000)

	def test_a_sub_closing_of_another_shift_is_left_out(self):
		earlier = sub("OLD", 40.0, start="2026-12-31 07:00:00")
		later = sub("NEW", 20.0, start="2026-12-31 22:30:00")
		self.assertEqual(self.total(later, earlier, sub("A", 300.0)), 950)

	def test_refused_without_a_sub_closing_of_this_shift(self):
		draft, elsewhere = sub("A", 300.0, docstatus=0), sub("B", 80.0, profile="Till 2")
		with self.assertRaises(frappe.ValidationError):
			self.total(draft, elsewhere, sub("OLD", 40.0, start="2026-12-31 07:00:00"))


if __name__ == "__main__":
	unittest.main()
