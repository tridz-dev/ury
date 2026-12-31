"""The main closing holds the count of both cashiers, whether it comes from the POS or from Desk (UB-69)."""

import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.ury.hooks.ury_pos_closing_entry import calculate_closing_amount


DESK = "new-pos-closing-entry-detail-xyzabc"


class Closing(frappe._dict):
	def is_new(self):
		return bool(self.get("__islocal"))


class TestClosingAmountTwoCashiers(unittest.TestCase):
	def save(self, doc, multiple=1, sub=300.0):
		value = lambda doctype, *args, **kwargs: multiple if doctype == "POS Profile" else sub  # noqa: E731
		with (
			patch.object(frappe, "db", MagicMock(get_value=value)),
			patch.object(frappe, "get_all", return_value=[frappe._dict(name="SUB-1")]),
		):
			calculate_closing_amount(doc, "validate")
		doc.pop("__islocal", None)
		row = doc.payment_reconciliation[0]
		row.pop("__temporary_name", None)
		return row.custom_closing_amount, row.closing_amount, row.get("difference")

	def closing(self, **row):
		values = dict(mode_of_payment="Cash", expected_amount=1000.0, custom_closing_amount=0) | row
		# Frappe gives a row that arrives without a name, as from the POS, a random temporary one.
		values.setdefault("__temporary_name", "a1b2c3d4e5")
		return Closing(__islocal=1, pos_profile="Till 1", payment_reconciliation=[frappe._dict(values)])

	def test_the_count_sent_by_the_pos_is_kept(self):
		doc = self.closing(closing_amount=650.0)
		self.assertEqual(self.save(doc), (650.0, 950.0, -50.0))
		# The POS submits the saved entry in a second call: the sub closing is not added again.
		self.assertEqual(self.save(doc), (650.0, 950.0, -50.0))

	def test_desk_counts_in_its_own_field(self):
		doc = self.closing(custom_closing_amount=650.0, closing_amount=1000.0, __temporary_name=DESK)
		self.assertEqual(self.save(doc), (650.0, 950.0, -50.0))
		doc.payment_reconciliation[0].custom_closing_amount = 700.0
		self.assertEqual(self.save(doc), (700.0, 1000.0, 0))

	def test_the_amount_desk_fills_in_is_not_a_count(self):
		doc = self.closing(closing_amount=1000.0, __temporary_name=DESK)
		self.assertEqual(self.save(doc), (0, 300.0, -700.0))

	def test_an_empty_drawer_counted_in_the_pos_stays_empty(self):
		doc = self.closing(closing_amount=0)
		self.assertEqual(self.save(doc), (0, 300.0, -700.0))
		self.assertEqual(self.save(doc), (0, 300.0, -700.0))

	def test_a_till_with_one_cashier_is_left_alone(self):
		self.assertEqual(self.save(self.closing(closing_amount=650.0), multiple=0), (0, 650.0, None))


if __name__ == "__main__":
	unittest.main()
