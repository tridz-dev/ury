"""Points taken as a discount, booked to their own account: same totals and tax, a balanced reclassification."""

import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.loyalty import booking
from ury.ury.class_overrides import sales_invoice as si
from ury.ury.class_overrides.sales_invoice import CustomSalesInvoice


class Row:
	def __init__(self, **kw):
		self.project, self.enable_deferred_revenue, self.cost_center = None, 0, "Main"
		self.__dict__.update(kw)

	def get(self, key, default=None):
		return getattr(self, key, default)

	def precision(self, _field):
		return 2


class Invoice(frappe._dict):
	make_pos_discount_gl_entries = CustomSalesInvoice.make_pos_discount_gl_entries
	append_discount_lines = CustomSalesInvoice.append_discount_lines

	def get_gl_dict(self, row, *a, **k):
		return row

	def get_pos_discount_income_account(self, item, deferred=None):
		return item.income_account


def book(shares, ratios, discount_account=None, loyalty_account="Loyalty"):
	items = [Row(pos_invoice_item=name, pos_invoice="POS-1", income_account="Sales") for name in shares]
	invoice = Invoice(is_consolidated=1, customer="C", conversion_rate=1, items=items,
		ury_pos_discount_account=discount_account, ury_loyalty_discount_account=loyalty_account,
		ury_loyalty_discount_cost_center=None)
	entries = []
	with (
		patch.object(si, "get_account_currency", return_value="AED"),
		patch.object(si, "get_pos_discount_shares", return_value=shares),
		patch.object(si.booking, "points_ratios", return_value=ratios),
	):
		invoice.make_pos_discount_gl_entries(entries)
	return [(e["account"], e.get("debit", 0), e.get("credit", 0)) for e in entries]


class TestLedger(unittest.TestCase):
	def test_the_points_share_goes_to_the_loyalty_account(self):
		# 82.90 of points on a tax-inclusive bill: 78.95 of net income, the rest was tax that stays reduced
		self.assertEqual(book({"I1": 78.95}, {"POS-1": 1.0}), [("Loyalty", 78.95, 0), ("Sales", 0, 78.95)])

	def test_the_other_discount_stays_on_the_discount_account(self):
		got = book({"I1": 30.0}, {"POS-1": 0.75}, discount_account="Disc")
		self.assertEqual(got, [("Loyalty", 22.5, 0), ("Sales", 0, 22.5), ("Disc", 7.5, 0), ("Sales", 0, 7.5)])

	def test_a_return_reverses_both_sides(self):
		self.assertEqual(book({"I1": -78.95}, {"POS-1": 1.0}), [("Loyalty", -78.95, 0), ("Sales", 0, -78.95)])

	def test_booked_as_discount_is_as_before(self):
		self.assertEqual(book({"I1": 30.0}, {"POS-1": 1.0}, "Disc", None), [("Disc", 30.0, 0), ("Sales", 0, 30.0)])
		self.assertEqual(book({"I1": 30.0}, {"POS-1": 1.0}, None, None), [])


class TestRatios(unittest.TestCase):
	def test_points_part_of_the_bills_discount_and_a_return_takes_the_originals(self):
		rows = {
			"A": frappe._dict(name="A", return_against=None, discount_amount=100, ury_loyalty_discount=75),
			"R": frappe._dict(name="R", return_against="O", discount_amount=-40, ury_loyalty_discount=0),
			"O": frappe._dict(name="O", return_against=None, discount_amount=80, ury_loyalty_discount=20),
			"N": frappe._dict(name="N", return_against=None, discount_amount=10, ury_loyalty_discount=0),
		}

		def get_all(doctype, filters, **kw):
			return [rows[n] for n in filters["name"][1] if n in rows]

		with patch.object(booking.frappe, "get_all", side_effect=get_all):
			self.assertEqual(booking.points_ratios(["A", "R", "N"]), {"A": 0.75, "R": 0.25})


class TestRecorded(unittest.TestCase):
	def test_the_bill_keeps_what_the_points_paid_at_submit(self):
		engine = MagicMock()
		engine.discounted_points.return_value = 82.9
		bill = MagicMock(doctype="POS Invoice")
		bill.get.side_effect = {"discount_amount": 82.9, "is_return": 0}.get
		with (
			patch.object(booking.status, "installed", return_value={"engine": engine}),
			patch.object(booking.frappe, "db", MagicMock()),
		):
			booking.record(bill)
		bill.db_set.assert_called_once_with("ury_loyalty_discount", 82.9, update_modified=False)


if __name__ == "__main__":
	unittest.main()
