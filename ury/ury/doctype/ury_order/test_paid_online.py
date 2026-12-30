"""A payment the guest already made online stays on the bill and is never collected again (UB-18)."""

import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.loyalty.tests.utils import FakeDoc
from ury.ury.doctype.ury_order import ury_order
from ury.ury.utils import online_payments
from ury.ury_pos import api

ONLINE = "urysquare:PAY-1"
HELD = "demo.held"


def row(mode, amount, reference=None):
	return frappe._dict(mode_of_payment=mode, amount=amount, reference_no=reference)


def bill(total=184.0, **values):
	base = dict(
		name="POS-1", grand_total=total, rounded_total=total, discount_amount=0, change_amount=0, conversion_rate=1,
		payments=[row("Card", 184.0, ONLINE)], docstatus=0, pos_profile="Till 1", branch="Branch 1",
	)
	base.update(values)
	return FakeDoc(base)


def rows(doc):
	return [(p.mode_of_payment, p.amount, p.get("reference_no")) for p in doc.payments]


class Case(unittest.TestCase):
	def setUp(self):
		self.held = None  # what the payment app reports: {reference: amount still held}
		self.start(patch.object(frappe, "get_hooks", side_effect=self.hooks))
		self.start(patch.object(frappe, "get_attr", side_effect=lambda path: lambda references: self.held))
		self.start(patch.object(frappe, "get_system_settings", return_value=None))

	def hooks(self, key, *args, **kwargs):
		return [HELD] if key == online_payments.HELD_HOOK and self.held is not None else []

	def start(self, patcher):
		self.addCleanup(patcher.stop)
		return patcher.start()


class TestPaidOnlineField(Case):
	def totals(self, *bills):
		pair = (bills[0], bills[1] if len(bills) > 1 else None)
		with patch.object(ury_order, "_prepare_invoice_for_payment", return_value=pair):
			got = ury_order.get_payment_totals("Till 1", "POS-1")
		return got["payable"], got["paid_online"]

	def test_payable_stays_the_whole_amount(self):
		self.assertEqual(self.totals(bill()), (184.0, 184.0))

	def test_placeholder_and_points_do_not_count(self):
		doc = bill(payments=[row("Cash", 184.0)], redeem_loyalty_points=1, loyalty_amount=20)
		self.assertEqual(self.totals(doc), (164.0, 0))

	def test_refunds_are_taken_off(self):
		self.held = {ONLINE: 100}
		self.assertEqual(self.totals(bill()), (184.0, 100.0))
		self.held = {ONLINE: 0, "someone:else": 5}
		self.assertEqual(self.totals(bill()), (184.0, 0))

	def test_merged_bills_are_added(self):
		other = bill(50.0, name="POS-2", payments=[row("Card", 50.0, "urysquare:PAY-2")])
		self.assertEqual(self.totals(bill(), other), (234.0, 234.0))

	def test_order_list_rows_use_one_query(self):
		paid = [frappe._dict(parent="POS-1", reference_no=ONLINE, amount=184.0)]
		listed = [
			{"name": "POS-1", "custom_merged_pos_invoice": "POS-2"},
			{"name": "POS-2", "custom_merged_pos_invoice": "POS-1"},
			{"name": "POS-3"},
		]
		with patch.object(frappe, "get_all", return_value=paid) as get_all:
			api._enrich_split_group_meta(listed)
		self.assertEqual([r["paid_online"] for r in listed], [184.0, 184.0, 0])
		get_all.assert_called_once()
		self.assertEqual(set(get_all.call_args.kwargs["filters"]["parent"][1]), {"POS-1", "POS-2", "POS-3"})


class TestTakePayment(Case):
	def pay(self, doc, payments, target=None, extension=None):
		with (
			patch.object(ury_order, "_prepare_invoice_for_payment", return_value=(doc, target)),
			patch.object(ury_order, "_get_closing_user", return_value="cashier@example.com"),
			patch.object(ury_order, "_set_closing_owner") as self.owner,
			patch.object(ury_order, "_submit_and_release_tables") as self.submit,
			patch.object(ury_order, "_check_billing_access", create=True),
			patch.object(frappe, "get_cached_doc", return_value=MagicMock()),
			patch.object(frappe, "get_cached_value", side_effect=lambda dt, mode, field: "Cash" if mode == "Cash" else "Bank"),
			patch.object(ury_order, "_run_make_invoice_extensions", side_effect=extension or (lambda i, p: None)),
		):
			return ury_order.make_invoice("CUST-1", payments, "cashier", "Till 1", "owner", invoice="POS-1")

	def cash(self, amount):
		return [{"mode_of_payment": "Cash", "amount": amount}]

	def refused(self, doc, payments, words="already paid online", **kwargs):
		with self.assertRaisesRegex(frappe.ValidationError, words):
			self.pay(doc, payments, **kwargs)
		self.assertFalse(doc.get("saved"))
		self.submit.assert_not_called()

	def test_a_fully_prepaid_bill_closes_with_nothing_collected(self):
		for payments in ([], None, self.cash(0)):
			doc = bill(payments=[row("Cash", 184.0), row("Card", 184.0, ONLINE)], change_amount=184.0)
			self.pay(doc, payments)
			self.assertEqual(rows(doc), [("Card", 184.0, ONLINE)])
			self.assertEqual((doc.paid_amount, doc.change_amount), (184.0, 0))
			self.owner.assert_called_once_with(doc, "cashier@example.com")
			self.submit.assert_called_once_with(doc)

	def test_the_full_amount_is_not_taken_twice(self):
		self.refused(bill(), self.cash(184))
		self.refused(bill(), [{"mode_of_payment": "Card", "amount": 184}])

	def test_only_the_rest_is_collected(self):
		doc = bill(204.0)
		self.pay(doc, self.cash(20))
		self.assertEqual(rows(doc), [("Card", 184.0, ONLINE), ("Cash", 20, None)])
		self.assertEqual(doc.paid_amount, 204.0)
		self.refused(bill(204.0), [{"mode_of_payment": "Card", "amount": 21}])
		self.refused(bill(204.0), [{"mode_of_payment": "Card", "amount": 20}, *self.cash(1)])

	def test_cash_may_leave_change(self):
		doc = bill(204.0)
		self.pay(doc, self.cash(50))
		self.assertEqual(rows(doc), [("Card", 184.0, ONLINE), ("Cash", 50, None)])

	def test_a_bill_smaller_than_the_online_payment_is_refused(self):
		self.refused(bill(160.0), [], words="Refund 24.0")

	def test_points_applied_on_payment_count(self):
		def points(doc, payload):
			doc.redeem_loyalty_points, doc.loyalty_amount = 1, 10

		self.refused(bill(204.0), [{"mode_of_payment": "Card", "amount": 20}], extension=points)

	def test_refunded_money_is_collected_again(self):
		self.held = {ONLINE: 0}
		doc = bill()
		self.pay(doc, self.cash(184))
		self.assertEqual(rows(doc), [("Cash", 184, None)])

		self.held = {ONLINE: 100}
		doc = bill()
		self.pay(doc, self.cash(84))
		self.assertEqual(rows(doc), [("Card", 100, ONLINE), ("Cash", 84, None)])

	def test_a_bill_without_an_online_payment_is_paid_as_before(self):
		doc = bill(payments=[row("Card", 184.0)])
		self.pay(doc, [{"mode_of_payment": "Card", "amount": 200}, *self.cash(0)])
		self.assertEqual(rows(doc), [("Card", 200, None), ("Cash", 0, None)])

	def test_each_merged_bill_keeps_its_own_online_payment(self):
		doc = bill(204.0)
		other = bill(50.0, name="POS-2", payments=[row("Card", 40.0, "urysquare:PAY-2")])
		self.pay(doc, self.cash(30), target=other)
		self.assertEqual(rows(doc), [("Card", 184.0, ONLINE), ("Cash", 20, None)])
		self.assertEqual(rows(other), [("Card", 40.0, "urysquare:PAY-2"), ("Cash", 10, None)])
		self.refused(bill(204.0), [{"mode_of_payment": "Card", "amount": 71}], target=bill(50.0, name="POS-2", payments=[]))


class TestSubmitSavedBill(Case):
	def submit(self, doc, other=None):
		docs = {"POS-1": doc, "POS-2": other}
		with (
			patch.object(frappe, "get_doc", side_effect=lambda dt, name: docs[name]),
			patch.object(ury_order, "_check_billing_access", create=True),
			patch.object(frappe, "get_cached_doc", return_value=frappe._dict(name="Till 1")),
			patch.object(ury_order, "_get_closing_user", return_value="cashier@example.com"),
			patch.object(ury_order, "_set_closing_owner") as self.owner,
			patch.object(frappe, "get_cached_value", side_effect=lambda dt, mode, field: "Cash" if mode == "Cash" else "Bank"),
			patch.object(ury_order, "_submit_and_release_tables") as submit,
		):
			try:
				ury_order.submit_order_invoice("POS-1")
			finally:
				self.submitted = submit.called
		return self.submitted

	def test_prepaid_bill_is_submitted(self):
		self.assertTrue(self.submit(bill(payments=[row("Cash", 0), row("Card", 184.0, ONLINE)])))
		self.assertTrue(self.submit(bill(204.0, payments=[row("Cash", 20), row("Card", 184.0, ONLINE)])))

	def test_paid_online_after_the_till_saved_its_payment(self):
		with self.assertRaisesRegex(frappe.ValidationError, "already paid online"):
			self.submit(bill(payments=[row("Cash", 184.0), row("Card", 184.0, ONLINE)]))
		self.assertFalse(self.submitted)

	def test_the_bill_goes_to_the_shift_that_closes_it(self):
		doc, other = bill(custom_merged_pos_invoice="POS-2"), bill(50.0, name="POS-2", payments=[row("Cash", 50.0)])
		self.submit(bill())
		self.assertEqual(self.owner.call_args.args[1], "cashier@example.com")
		doc.payments, other.payments = [row("Card", 184.0, ONLINE)], [row("Card", 50.0, "urysquare:PAY-2")]
		self.submit(doc, other)
		self.assertEqual([c.args for c in self.owner.call_args_list], [(doc, "cashier@example.com"), (other, "cashier@example.com")])

	def test_the_other_merged_bill_is_checked_too(self):
		other = bill(50.0, name="POS-2", payments=[row("Cash", 50.0), row("Card", 50.0, "urysquare:PAY-2")])
		with self.assertRaisesRegex(frappe.ValidationError, "already paid online"):
			self.submit(bill(custom_merged_pos_invoice="POS-2"), other)

	def test_a_refunded_payment_does_not_close_the_bill(self):
		self.held = {ONLINE: 0}
		with self.assertRaisesRegex(frappe.ValidationError, "was refunded"):
			self.submit(bill())


class BillWithItems(FakeDoc):
	items = [frappe._dict(item_code="A", item_name="A", qty=1, rate=1, amount=1)]


class TestMergeKeepsPayments(Case):
	def merge(self, first, second):
		docs = {"POS-1": first, "POS-2": second}
		with (
			patch.object(frappe, "get_doc", side_effect=lambda dt, name: docs[name]),
			patch.object(frappe, "has_permission", return_value=True),
			patch.object(api, "check_permitted_branches", create=True),
			patch.object(frappe, "db", MagicMock()),
		):
			return api.merge_bills("POS-1", "POS-2")["status"]

	def test_payments_are_not_copied_when_one_bill_is_paid_online(self):
		first, second = BillWithItems(bill(payments=[])), BillWithItems(bill(name="POS-2"))
		self.assertEqual(self.merge(first, second), "success")
		self.assertTrue(first.flags.ignore_payment_sync and second.flags.ignore_payment_sync)

	def test_other_bills_merge_as_before(self):
		first = BillWithItems(bill(payments=[]))
		second = BillWithItems(bill(name="POS-2", payments=[row("Cash", 184.0)]))
		self.assertEqual(self.merge(first, second), "success")
		self.assertFalse(first.flags.ignore_payment_sync or second.flags.ignore_payment_sync)

	def test_editing_a_merged_order_keeps_the_online_payment_of_the_other_bill(self):
		for other, kept in ((bill(name="POS-2"), True), (bill(name="POS-2", payments=[row("Cash", 184.0)]), None)):
			doc = bill(payments=[row("Cash", 184.0)], custom_merged_pos_invoice="POS-2")
			with patch.object(frappe, "get_doc", return_value=other):
				ury_order._keep_merged_online_payment(doc)
			self.assertEqual(doc.flags.ignore_payment_sync, kept)
