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

	def test_the_refusal_says_the_amount_in_the_bills_currency(self):
		with patch.object(ury_order, "fmt_money", lambda amount, currency=None: f"{currency} {amount:.2f}"):
			with self.assertRaisesRegex(frappe.ValidationError, r"^AED 65\.00 is still to pay"):
				self.close(bill(currency="AED"))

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

	def pay(self, printed, other, amount, customer):
		profile = MagicMock(get=lambda key: {"allow_partial_payment": 1}.get(key))
		with (
			patch.object(frappe, "get_cached_doc", return_value=profile),
			patch.object(frappe, "get_cached_value", return_value="Cash"),
			patch.object(ury_order, "get_default_customer_config", return_value=CONFIG),
			patch.object(ury_order, "lock_tables"),
			patch.object(ury_order, "_prepare_invoice_for_payment", return_value=(printed, other)),
			patch.object(ury_order, "_check_billing_access"),
			patch.object(ury_order, "_get_closing_user", return_value=None),
			patch.object(ury_order, "_set_closing_owner"),
			patch.object(ury_order, "_run_make_invoice_extensions"),
			patch.object(ury_order, "_submit_and_release_tables"),
		):
			ury_order.make_invoice(
				customer, [{"mode_of_payment": "Cash", "amount": amount}], "c", "Till 1", "o", invoice="POS-1"
			)

	def pair(self, other_customer="Walk-in"):
		return bill(payments=[]), bill("POS-2", payments=[], customer=other_customer)

	def test_the_chosen_customer_takes_what_is_open_on_an_unnamed_merged_bill(self):
		for amount in (60, 185):
			printed, other = self.pair()
			self.pay(printed, other, amount, "CUST-1")
			self.assertEqual(printed.customer, "CUST-1")
			# Below the other bill's total it stays open; above it, it is paid and keeps its customer.
			self.assertEqual(other.customer, "CUST-1" if amount < 125 else "Walk-in")
			self.assertEqual(other.saved, 1)

	def test_a_named_merged_bill_keeps_its_customer(self):
		printed, other = self.pair("CUST-2")
		self.pay(printed, other, 60, "CUST-1")
		self.assertEqual(other.customer, "CUST-2")

	def test_nobody_named_is_still_refused_on_a_merged_pair(self):
		printed, other = self.pair()
		with self.assertRaisesRegex(frappe.ValidationError, "named customer"):
			self.pay(printed, other, 60, "Walk-in")
		self.assertEqual(other.customer, "Walk-in")


class TestPartPaymentNamesTheCustomer(unittest.TestCase):
	"""F2: what a part payment leaves may move from the unnamed customer to a named one, never from a named one."""

	def make_invoice(self, printed, chosen, amount, other=None):
		"""Run make_invoice through the settling checks; return the customer each bill was saved and submitted with."""
		profile = MagicMock(get=lambda key: {"allow_partial_payment": 1}.get(key))
		bills = [printed, other] if other else [printed]
		saved, submitted = {}, {}
		printed.submit = MagicMock(side_effect=lambda: submitted.update({d.name: d.customer for d in bills}))
		if other:
			printed.custom_merged_pos_invoice = other.name
		with (
			patch.object(FakeDoc, "save", lambda doc, *a, **k: saved.__setitem__(doc.name, doc.customer)),
			patch.object(frappe, "get_cached_doc", return_value=profile),
			patch.object(frappe, "get_cached_value", return_value="Cash"),
			patch.object(frappe, "get_doc", return_value=other),
			patch.object(ury_order, "get_default_customer_config", return_value=CONFIG),
			patch.object(ury_order, "lock_tables"),
			patch.object(ury_order, "_prepare_invoice_for_payment", return_value=(printed, other)),
			patch.object(ury_order, "_check_billing_access"),
			patch.object(ury_order, "_get_closing_user", return_value=None),
			patch.object(ury_order, "_set_closing_owner"),
			patch.object(ury_order, "_run_make_invoice_extensions"),
			patch.object(ury_order, "_free_tables_if_no_open_invoices"),
		):
			ury_order.make_invoice(
				chosen, [{"mode_of_payment": "Cash", "amount": amount}], "c", "Till 1", "o", invoice="POS-1"
			)
		return saved, submitted

	def assert_closes(self, expected, chosen, amount, other=None, own="Walk-in"):
		printed = bill(payments=[], customer=own)
		saved, submitted = self.make_invoice(printed, chosen, amount, other)
		self.assertEqual((saved, submitted), (expected, expected))

	def test_a_walk_in_bill_takes_a_part_payment_on_the_chosen_customer(self):
		for own in ("Walk-in", "Take Away Guest"):
			self.assert_closes({"POS-1": "CUST-1"}, "CUST-1", 60, own=own)

	def test_two_unnamed_merged_bills_close_on_the_chosen_customer(self):
		# Above the other bill's total it is paid in full and keeps its customer.
		for amount, other_customer in ((60, "CUST-1"), (185, "Walk-in")):
			expected = {"POS-1": "CUST-1", "POS-2": other_customer}
			self.assert_closes(expected, "CUST-1", amount, bill("POS-2", payments=[]))

	def test_a_walk_in_bill_merged_with_a_named_one_leaves_that_debt_where_it_is(self):
		for chosen in ("CUST-1", "CUST-2"):
			for amount in (60, 185):
				other = bill("POS-2", payments=[], customer="CUST-2")
				self.assert_closes({"POS-1": chosen, "POS-2": "CUST-2"}, chosen, amount, other)

	def test_a_named_guests_debt_is_not_moved_to_somebody_else(self):
		for other_customer in (None, "Walk-in", "CUST-2"):
			for chosen in ("CUST-3", "CUST-2", "Walk-in"):
				# Below and above the other bill's total: the named bill on screen stays open either way.
				for amount in (60, 185) if other_customer else (60,):
					with self.subTest(other=other_customer, chosen=chosen, amount=amount):
						printed = bill(payments=[], customer="CUST-1")
						other = bill("POS-2", payments=[], customer=other_customer) if other_customer else None
						with self.assertRaisesRegex(frappe.ValidationError, "owed by CUST-1|named customer"):
							self.make_invoice(printed, chosen, amount, other)
						printed.submit.assert_not_called()
