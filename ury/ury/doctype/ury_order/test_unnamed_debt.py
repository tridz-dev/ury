"""No part payment for the customer used when nobody is named (R22-3)."""

import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.loyalty.tests.utils import FakeDoc
from ury.ury.doctype.ury_order import ury_order

CONFIG = {
	"default_customer": {"customer": "Walk-in"},
	"order_type_customer_map": {"Take Away": {"customer": "Take Away Guest"}},
}


def bill(name="POS-1", paid=60, customer="Walk-in", **values):
	base = dict(
		name=name, customer=customer, pos_profile="Till 1", docstatus=0, grand_total=125.0, rounded_total=125.0,
		payments=[frappe._dict(mode_of_payment="Cash", amount=paid, reference_no=None)],
		restaurant_table=None, custom_merged_pos_invoice=None, custom_merged_tables=None,
	)
	base.update(values)
	doc = FakeDoc(base)
	doc.submit = MagicMock()
	return doc


class TestUnnamedDebt(unittest.TestCase):
	def close(self, doc, other=None, partial=1):
		profile = MagicMock(get=lambda key: {"allow_partial_payment": partial}.get(key))
		with (
			patch.object(frappe, "get_cached_doc", return_value=profile),
			patch.object(frappe, "get_doc", return_value=other),
			patch.object(ury_order, "get_default_customer_config", return_value=CONFIG),
			patch.object(ury_order, "_free_tables_if_no_open_invoices"),
		):
			ury_order._submit_and_release_tables(doc)

	def refused(self, doc, **kwargs):
		with self.assertRaisesRegex(frappe.ValidationError, "named customer"):
			self.close(doc, **kwargs)
		doc.submit.assert_not_called()

	def closes(self, doc, **kwargs):
		self.close(doc, **kwargs)
		doc.submit.assert_called_once_with()

	def test_a_part_payment_for_the_unnamed_customer_is_refused(self):
		self.refused(bill())
		self.refused(bill(customer="Take Away Guest"))

	def test_a_named_customer_may_pay_a_part(self):
		self.closes(bill(customer="CUST-1"))

	def test_paid_in_full_by_money_and_points_closes(self):
		self.closes(bill(paid=125))
		self.closes(bill(paid=105, redeem_loyalty_points=1, loyalty_amount=20))

	def test_a_return_and_a_profile_without_part_payment_are_left_alone(self):
		self.closes(bill(is_return=1))
		self.closes(bill(), partial=0)  # ERPNext refuses it itself

	def test_the_other_bill_of_a_merged_pair_is_checked_too(self):
		printed = bill(paid=125, customer="CUST-1", custom_merged_pos_invoice="POS-2")
		self.refused(printed, other=bill("POS-2"))
