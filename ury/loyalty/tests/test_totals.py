"""Payable and paid totals honour `loyalty_amount` (points are a payment line, not a discount).

Covers get_payment_totals, make_invoice payment rows, the rounding fallback, merged bills (split payments and the
mirrored payments of the other bill), split bills, cancel (the payment filled before cancelling) and returns.
"""

import unittest
from unittest.mock import MagicMock, patch

import frappe
from erpnext.accounts.doctype.pos_invoice.pos_invoice import POSInvoice
from erpnext.accounts.doctype.sales_invoice.sales_invoice import SalesInvoice
from frappe.database.query import Engine
from pypika import Table

from ury.loyalty import invoice as loyalty_invoice
from ury.loyalty.tests.utils import FakeDoc
from ury.ury.class_overrides import pos_invoice_merge_log as merge_log
from ury.ury.doctype.ury_order import ury_order
from ury.ury.hooks import ury_pos_invoice
from ury.ury.utils.totals import amount_due, loyalty_amount, payable_total


def real_order_by(order_by):
	"""Frappe's own check of an `order_by`, so that a stubbed query cannot pass what the database layer refuses."""
	engine = Engine.__new__(Engine)
	engine.doctype, engine.table, engine.db_query_compat = "POS Payment Method", Table("tabPOS Payment Method"), False
	engine.function_aliases, engine.field_aliases = set(), set()
	engine.check_filter_field_permission = lambda *a, **k: None
	return engine._validate_order_by(order_by)


def payment_modes(*_args, **kwargs):
	real_order_by(kwargs["order_by"])
	return ["Cash"]


def payment_rows(original):
	"""The database as far as "has this bill a payment row" goes."""
	return MagicMock(exists=lambda *_a, **_k: bool(original.get("payments")))


BALANCE = "erpnext.accounts.doctype.loyalty_program.loyalty_program.get_loyalty_program_details_with_points"


def bill(**values):
	base = dict(
		name="POS-1",
		grand_total=100.0,
		rounded_total=100.0,
		discount_amount=0,
		payments=[],
		docstatus=0,
		pos_profile="Till 1",
		company="Brand Co",
	)
	base.update(values)
	return FakeDoc(base)


class PaymentRowsSummed:
	"""A bill whose `set_paid_amount` already ran: ERPNext's own step then adds the points."""

	def __init__(self, doc):
		object.__setattr__(self, "doc", doc)

	def __getattr__(self, key):
		return getattr(self.doc, key)

	def __setattr__(self, key, value):
		self.doc[key] = value

	def set_paid_amount(self):
		pass


class TestTotalsHelpers(unittest.TestCase):
	def test_points_reduce_what_is_due_not_the_bill(self):
		inv = bill(redeem_loyalty_points=1, loyalty_points=60, loyalty_amount=30)
		self.assertEqual((payable_total(inv), loyalty_amount(inv), amount_due(inv)), (100.0, 30.0, 70.0))

	def test_loyalty_amount_without_the_redeem_flag_is_ignored(self):
		self.assertEqual(amount_due(bill(loyalty_amount=30)), 100.0)

	def test_rounding_disabled_falls_back_to_grand_total(self):
		inv = bill(rounded_total=0, grand_total=99.4, redeem_loyalty_points=1, loyalty_amount=9.4)
		self.assertEqual(amount_due(inv), 90.0)

	def test_never_below_zero_and_no_float_noise(self):
		self.assertEqual(amount_due(bill(redeem_loyalty_points=1, loyalty_amount=150)), 0.0)
		self.assertEqual(
			amount_due(bill(rounded_total=100.0, redeem_loyalty_points=1, loyalty_amount=70.3)), 29.7
		)

	def test_dicts_work(self):
		self.assertEqual(
			amount_due({"grand_total": 50, "redeem_loyalty_points": 1, "loyalty_amount": 5}), 45.0
		)


class TestPaymentTotals(unittest.TestCase):
	def totals(self, *bills):
		pair = (bills[0], bills[1] if len(bills) > 1 else None)
		with patch.object(ury_order, "_prepare_invoice_for_payment", return_value=pair):
			return ury_order.get_payment_totals("Till 1", "POS-1")

	def test_payable_is_what_the_rows_must_pay(self):
		got = self.totals(bill(redeem_loyalty_points=1, loyalty_points=60, loyalty_amount=30))
		self.assertEqual(
			(got["bill_total"], got["loyalty"], got["loyalty_points"], got["payable"]),
			(100.0, 30.0, 60, 70.0),
		)

	def test_no_points_unchanged(self):
		got = self.totals(bill(discount_amount=10, grand_total=90, rounded_total=90))
		self.assertEqual(
			(got["subtotal"], got["discount"], got["payable"], got["loyalty"]), (100.0, 10, 90.0, 0)
		)

	def test_merged_bills_add_each_bills_points(self):
		got = self.totals(
			bill(redeem_loyalty_points=1, loyalty_points=20, loyalty_amount=20),
			bill(name="POS-2", grand_total=50, rounded_total=50),
		)
		self.assertEqual((got["bill_total"], got["loyalty"], got["payable"]), (150.0, 20.0, 130.0))


class TestMakeInvoice(unittest.TestCase):
	def run_make_invoice(self, inv, payments, extension=None, target=None):
		with (
			patch.object(ury_order, "_prepare_invoice_for_payment", return_value=(inv, target)),
			patch.object(ury_order, "_get_closing_user", return_value=None),
			patch.object(ury_order, "_set_closing_owner"),
			patch.object(ury_order, "_submit_and_release_tables"),
			patch.object(ury_order.frappe, "get_cached_doc", return_value=MagicMock()),
			patch.object(
				ury_order, "_run_make_invoice_extensions", side_effect=extension or (lambda i, p: None)
			),
		):
			return ury_order.make_invoice("CUST-1", payments, "cashier", "Till 1", "owner", invoice="POS-1")

	def test_rows_pay_the_rest_and_paid_amount_counts_the_points(self):
		inv = bill(redeem_loyalty_points=1, loyalty_points=60, loyalty_amount=30)
		self.run_make_invoice(inv, [{"mode_of_payment": "Cash", "amount": 70}])
		self.assertEqual([(p.mode_of_payment, p.amount) for p in inv.payments], [("Cash", 70)])
		self.assertEqual(inv.paid_amount, 100.0)

	def test_paid_amount_is_set_after_an_extension_applies_points(self):
		inv = bill()

		def extension(invoice, payload):
			invoice.redeem_loyalty_points, invoice.loyalty_points, invoice.loyalty_amount = 1, 40, 20

		self.run_make_invoice(inv, [{"mode_of_payment": "Card", "amount": 80}], extension)
		self.assertEqual(inv.paid_amount, 100.0)


class TestMergedBills(unittest.TestCase):
	def test_other_bill_with_points_is_paid_exactly_its_rest(self):
		printed = bill()
		other = bill(
			name="POS-2", grand_total=50, rounded_total=50, redeem_loyalty_points=1, loyalty_amount=20
		)
		with patch.object(ury_order.frappe, "get_cached_value", return_value="Cash"):
			ury_order._split_merged_payments(printed, other, [{"mode_of_payment": "Cash", "amount": 130}])
		self.assertEqual([(p.mode_of_payment, p.amount) for p in other.payments], [("Cash", 30)])
		self.assertEqual([(p.mode_of_payment, p.amount) for p in printed.payments], [("Cash", 100)])

	def test_mirrored_payments_cover_the_other_bills_rest(self):
		printed = bill(
			payments=[
				frappe._dict(mode_of_payment="Cash", amount=60),
				frappe._dict(mode_of_payment="Card", amount=40),
			]
		)
		other = bill(
			name="POS-2", grand_total=50, rounded_total=50, redeem_loyalty_points=1, loyalty_amount=10
		)
		ury_pos_invoice._mirror_payments(printed, other)
		self.assertEqual(sum(p.amount for p in other.payments), 40)
		self.assertEqual(other.paid_amount, 40)

	def test_saved_split_is_kept_when_the_other_bill_is_paid_its_rest(self):
		rows = [frappe._dict(mode_of_payment="Cash", amount=40)]
		doc = bill(payments=rows)
		doc.get_doc_before_save = lambda: bill(payments=rows)
		other = bill(
			name="POS-2",
			grand_total=50,
			rounded_total=50,
			redeem_loyalty_points=1,
			loyalty_amount=10,
			payments=[frappe._dict(mode_of_payment="Cash", amount=40)],
		)
		self.assertTrue(ury_pos_invoice._keeps_saved_payments(doc, other))


class TestSplitAndCancel(unittest.TestCase):
	def test_split_drops_the_points(self):
		inv = bill(redeem_loyalty_points=1, loyalty_points=60, loyalty_amount=30)
		with patch.object(loyalty_invoice, "_provider", return_value=None):
			self.assertTrue(loyalty_invoice.drop_redemption(inv))
		self.assertEqual((inv.redeem_loyalty_points, inv.loyalty_points, inv.loyalty_amount), (0, 0, 0))
		self.assertFalse(loyalty_invoice.drop_redemption(bill()))

	def test_split_releases_a_providers_hold(self):
		prov = MagicMock()
		inv = bill(redeem_loyalty_points=1, loyalty_points=60, loyalty_amount=30)
		with patch.object(loyalty_invoice, "_provider", return_value=prov):
			loyalty_invoice.drop_redemption(inv)
		prov.release_for_split.assert_called_once_with(inv)

	def test_cancel_fills_only_the_rest(self):
		inv = bill(
			redeem_loyalty_points=1,
			loyalty_amount=30,
			payments=[frappe._dict(mode_of_payment="Cash", amount=0)],
		)
		ury_order._fill_full_payment(inv)
		self.assertEqual(inv.payments[0].amount, 70.0)
		self.assertEqual((inv.change_amount, inv.write_off_amount), (0, 0))


class TestReturns(unittest.TestCase):
	def setUp(self):
		# reads the database; covered by test_followups_pure
		patcher = patch.object(loyalty_invoice, "refuse_if_points_moved")
		patcher.start()
		self.addCleanup(patcher.stop)

	def original(self, **values):
		return bill(
			name="POS-ORIG",
			redeem_loyalty_points=1,
			loyalty_points=60,
			loyalty_amount=30,
			loyalty_program="LP Brand",
			**values,
		)

	def ret(self, grand_total=-100.0):
		return bill(
			name="POS-RET",
			is_return=1,
			return_against="POS-ORIG",
			grand_total=grand_total,
			rounded_total=grand_total,
			redeem_loyalty_points=1,
			loyalty_points=60,
			loyalty_amount=30,
			loyalty_program="LP Brand",
			payments=[frappe._dict(mode_of_payment="Cash", amount=-70)],
		)

	def test_a_full_return_hands_the_points_money_back_to_the_ledger(self):
		ret = self.ret()
		original = self.original(loyalty_redemption_account="Loyalty Exp", loyalty_redemption_cost_center="Main")
		with patch.object(loyalty_invoice.frappe, "get_doc", return_value=original):
			loyalty_invoice.before_validate(ret)
		self.assertEqual((ret.redeem_loyalty_points, ret.loyalty_points, ret.loyalty_amount), (1, -60, -30))
		self.assertEqual((ret.loyalty_redemption_account, ret.loyalty_redemption_cost_center), ("Loyalty Exp", "Main"))
		self.assertIsNone(ret.loyalty_program)  # URY gives the points back, ERPNext must not work them out again
		# cash 70 back plus 30 as points is the whole bill: nothing is left on the guest's account
		# ERPNext's POS Invoice sums the payment rows first, then adds the points
		ret.paid_amount = ret.base_paid_amount = -70
		ret.conversion_rate = 1
		POSInvoice.set_pos_paid_amount(PaymentRowsSummed(ret))
		self.assertEqual(ret.paid_amount, -100)

	def test_erpnext_books_the_reversal_from_those_fields(self):
		ret = self.ret()
		original = self.original(loyalty_redemption_account="Loyalty Exp", loyalty_redemption_cost_center="Main")
		with patch.object(loyalty_invoice.frappe, "get_doc", return_value=original):
			loyalty_invoice.before_validate(ret)
		ret.debit_to, ret.customer, ret.cost_center = "Debtors", "Guest", None
		ret.get_gl_dict = lambda row, *a, **k: row
		entries = []
		SalesInvoice.make_loyalty_point_redemption_gle(ret, entries)
		self.assertEqual(
			[(e["account"], e.get("credit"), e.get("debit"), e.get("against_voucher")) for e in entries],
			[("Debtors", -30, None, "POS-ORIG"), ("Loyalty Exp", None, -30, None)],
		)

	def test_a_full_return_without_the_points_money_is_not_submitted(self):
		ret = self.ret()
		ret.loyalty_amount = 0
		with (
			patch.object(loyalty_invoice.frappe, "get_doc", return_value=self.original()),
			patch.object(loyalty_invoice.frappe, "throw", side_effect=frappe.ValidationError),
			patch.object(loyalty_invoice, "_", side_effect=str),
			self.assertRaises(frappe.ValidationError),
		):
			loyalty_invoice.before_submit(ret)

	def test_a_bill_paid_wholly_with_points_gets_a_zero_payment_row_back(self):
		ret = self.ret()
		ret.payments, ret.pos_profile = [], "Till"
		original = self.original(loyalty_redemption_cost_center="Main")
		with patch.object(loyalty_invoice.frappe, "get_doc", return_value=original), patch.object(
			loyalty_invoice.frappe, "get_all", side_effect=payment_modes
		), patch.object(loyalty_invoice.frappe, "db", payment_rows(original)):
			loyalty_invoice.before_validate(ret)
		self.assertEqual([(p.mode_of_payment, p.amount) for p in ret.payments], [("Cash", 0)])

	def return_of(self, original):
		"""A return without payment rows of a bill whose points are not ERPNext's (an external provider's, or none)."""
		ret = self.ret()
		ret.payments, ret.pos_profile = [], "Till"
		ret.redeem_loyalty_points = ret.loyalty_points = ret.loyalty_amount = 0
		ret.loyalty_program = None
		with (
			patch.object(loyalty_invoice.frappe, "get_doc", return_value=original),
			patch.object(loyalty_invoice.frappe, "get_all", side_effect=payment_modes),
			patch.object(loyalty_invoice.modes, "ury_till", return_value=None),
			patch.object(loyalty_invoice.frappe, "db", payment_rows(original)),
		):
			loyalty_invoice.before_validate(ret)
		return ret

	def test_a_return_of_a_bill_that_took_no_money_gets_a_zero_row(self):
		ret = self.return_of(bill(name="POS-ORIG", grand_total=0.0))
		self.assertEqual([(p.mode_of_payment, p.amount) for p in ret.payments], [("Cash", 0)])
		self.assertEqual((ret.redeem_loyalty_points, ret.loyalty_points), (0, 0))  # the provider gives its own back

	def test_a_return_of_a_bill_that_took_money_still_needs_its_refund_row(self):
		paid = bill(name="POS-ORIG", payments=[frappe._dict(mode_of_payment="Cash", amount=100)])
		self.assertEqual(self.return_of(paid).payments, [])

	def merged(self, payments):
		invoice = bill(name=None, payments=payments)
		with patch.object(merge_log.POSInvoiceMergeLog, "merge_pos_invoice_into", lambda self, doc, data: doc), patch.object(
			loyalty_invoice.frappe, "get_all", side_effect=payment_modes
		):
			log = merge_log.CustomPOSInvoiceMergeLog.__new__(merge_log.CustomPOSInvoiceMergeLog)
			return [(p.mode_of_payment, p.amount) for p in log.merge_pos_invoice_into(invoice, []).payments]

	def test_a_shift_with_only_points_bills_merges_with_a_row_of_nothing(self):
		self.assertEqual(self.merged([]), [("Cash", 0)])

	def test_a_merged_bill_with_money_is_left_as_it_is(self):
		self.assertEqual(self.merged([frappe._dict(mode_of_payment="Card", amount=40)]), [("Card", 40)])

	def test_a_partial_return_draft_carries_nothing(self):
		ret = self.ret(-40.0)
		with patch.object(loyalty_invoice.frappe, "get_doc", return_value=self.original()):
			loyalty_invoice.before_validate(ret)
		self.assertEqual((ret.redeem_loyalty_points, ret.loyalty_points, ret.loyalty_amount), (0, 0, 0))

	def cancel_return(self, balance):
		original = self.original(customer="Guest", company="Brand Co")
		original.make_loyalty_point_entry = MagicMock()
		original.apply_loyalty_points = MagicMock()
		with (
			patch.object(loyalty_invoice.frappe, "get_doc", return_value=original),
			patch.object(loyalty_invoice.frappe, "throw", side_effect=frappe.ValidationError),
			patch.object(loyalty_invoice, "_", side_effect=str),
			patch.object(loyalty_invoice, "_provider", return_value=None),
			patch("ury.loyalty.shared_program.ensure_local_points"),
			patch(BALANCE, return_value=frappe._dict(loyalty_points=balance)),
		):
			try:
				loyalty_invoice.on_cancel(self.ret())
			finally:
				self.calls = (original.make_loyalty_point_entry.call_count, original.apply_loyalty_points.call_count)

	def test_a_cancelled_return_takes_the_points_again(self):
		self.cancel_return(balance=60)
		self.assertEqual(self.calls, (1, 1))

	def test_a_return_cannot_be_cancelled_once_the_points_are_spent(self):
		with self.assertRaises(frappe.ValidationError):
			self.cancel_return(balance=59)
		self.assertEqual(self.calls, (0, 0))

	def test_full_and_partial(self):
		self.assertTrue(loyalty_invoice.is_full_return(self.ret(-100.0), self.original()))
		self.assertFalse(loyalty_invoice.is_full_return(self.ret(-40.0), self.original()))

	def test_partial_return_is_refused(self):
		with (
			patch.object(loyalty_invoice.frappe, "get_doc", return_value=self.original()),
			patch.object(loyalty_invoice.frappe, "throw", side_effect=frappe.ValidationError) as throw,
			patch.object(loyalty_invoice, "_", side_effect=lambda t: t),
		):
			with self.assertRaises(frappe.ValidationError):
				loyalty_invoice.before_submit(self.ret(-40.0))
		throw.assert_called_once()

	def test_full_return_reverses_the_originals_points(self):
		original = self.original()
		original.delete_loyalty_point_entry = MagicMock()
		with (
			patch.object(loyalty_invoice.frappe, "get_doc", return_value=original),
			patch.object(loyalty_invoice, "_provider", return_value=None),
		):
			loyalty_invoice.on_submit(self.ret())
		original.delete_loyalty_point_entry.assert_called_once()

	def test_return_of_a_bill_without_points_is_left_to_erpnext(self):
		ret = self.ret()
		with (
			patch.object(loyalty_invoice.frappe, "get_doc", return_value=bill(name="POS-ORIG")),
			patch.object(loyalty_invoice.modes, "ury_till", return_value=None),
		):
			loyalty_invoice.before_validate(ret)
		self.assertEqual(ret.loyalty_program, "LP Brand")


if __name__ == "__main__":
	unittest.main()
