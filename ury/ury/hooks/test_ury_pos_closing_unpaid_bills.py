import unittest
from types import SimpleNamespace
from unittest.mock import patch

import frappe
from frappe.tests.utils import FrappeTestCase
from frappe.utils import get_datetime, getdate

from ury.ury.hooks import ury_pos_closing_entry as closing


class TestClosingWithUnpaidBills(FrappeTestCase):
	def validate(self, block, unpaid):
		profile = frappe._dict(custom_block_closing_with_unpaid_bills=block)
		doc = frappe._dict(pos_profile="Till", period_start_date="2026-01-01 09:00:00", period_end_date="2026-01-01 22:00:00")
		with patch("frappe.get_doc", return_value=profile), patch.object(closing, "count_unpaid_bills", return_value=unpaid):
			closing.validate_ported_checks(doc, "validate")

	def test_blocks_unpaid_bills_only_when_the_profile_asks(self):
		self.assertRaisesRegex(frappe.ValidationError, "Unpaid bills: 2", self.validate, 1, 2)
		self.validate(0, 2)
		self.validate(1, 0)

	def test_counts_drafts_of_this_till_since_the_shift_started(self):
		with patch("frappe.db.count", return_value=3) as count, patch.object(closing, "_validate_checklist_branch") as branch:
			self.assertEqual(closing.get_unpaid_bill_count("Till", "2026-01-01 09:00:00"), 3)
		branch.assert_called_once_with("Till")
		count.assert_called_once_with(
			"POS Invoice", {"pos_profile": "Till", "docstatus": 0, "creation": (">=", "2026-01-01 09:00:00")}
		)


class TestUnpaidBillsBelongToTheirShift(unittest.TestCase):
	"""Yesterday's closing (09:00 to 22:00), submitted late, and the bills still open at that moment."""

	def bill(self, created, posted=None):
		day, time = (posted or created).split(" ")
		return frappe._dict(creation=get_datetime(created), posting_date=getdate(day),
			posting_time=get_datetime(posted or created) - get_datetime(day), pos_profile="Till", docstatus=0)

	def validate(self, shift_status, bills):
		def drafts(doctype, filters=None, **kwargs):
			rows = filters if isinstance(filters, list) else [
				[key, *(value if isinstance(value, (list, tuple)) else ("=", value))] for key, value in filters.items()]
			ok = {"=": lambda a, b: a == b, ">=": lambda a, b: get_datetime(a) >= get_datetime(b),
				"<=": lambda a, b: get_datetime(a) <= get_datetime(b), "<": lambda a, b: get_datetime(a) < get_datetime(b)}
			return [row for row in bills if all(ok[op](row[key], value) for key, op, value in rows)]

		profile = frappe._dict(custom_block_closing_with_unpaid_bills=1)
		doc = frappe._dict(pos_profile="Till", pos_opening_entry="OPE-1",
			period_start_date="2026-01-01 09:00:00", period_end_date="2026-01-01 22:00:00")
		db = SimpleNamespace(count=lambda *a: len(drafts(*a)), get_value=lambda *a, **k: shift_status)
		with patch("frappe.get_doc", return_value=profile), patch("frappe.get_all", side_effect=drafts), \
				patch.object(frappe, "db", db), patch.object(closing, "_", str):
			closing.validate_ported_checks(doc, "validate")

	def test_a_closed_shift_counts_only_its_own_open_bills(self):
		todays = self.bill("2026-01-02 09:30:00")
		carried = self.bill("2026-01-01 21:00:00", posted="2026-01-02 09:10:00")  # saved again in the new shift
		before = self.bill("2026-01-01 08:00:00")
		self.validate("Closed", [todays, carried, before])
		self.assertRaisesRegex(frappe.ValidationError, "Unpaid bills: 1", self.validate, "Closed",
			[todays, self.bill("2026-01-01 21:00:00")])

	def test_the_open_shift_counts_an_older_bill_saved_again_in_it(self):
		carried = self.bill("2025-12-31 21:00:00", posted="2026-01-01 09:10:00")
		left = self.bill("2025-12-31 21:00:00")  # not touched: the earlier shift's
		self.assertRaisesRegex(frappe.ValidationError, "Unpaid bills: 1", self.validate, "Open", [carried, left])

	def test_an_open_shift_closed_by_hand_counts_every_bill_since_it_started(self):
		late = self.bill("2026-01-01 22:00:30")  # made after the closing was filled in
		edited = self.bill("2026-01-01 21:00:00", posted="2026-01-01 22:05:00")
		self.assertRaisesRegex(frappe.ValidationError, "Unpaid bills: 2", self.validate, "Open", [late, edited])
