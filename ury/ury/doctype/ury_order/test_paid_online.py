"""A payment the guest already made online stays on the bill and is never collected again (UB-18)."""

import unittest
from decimal import Decimal
from unittest.mock import MagicMock, patch

import frappe

from ury.loyalty.tests.utils import FakeDoc
from ury.ury.doctype.ury_order import ury_order
from ury.ury.utils import online_payments
from ury.ury_pos import api

ONLINE = "urysquare:PAY-1"
HELD = "demo.held"
ODD = (None, "", "100", "abc", True, float("nan"), [1])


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
		self.held = None  # what the payment app reports: {reference: amount still held}, or an error it raises
		self.log = self.start(patch.object(frappe, "log_error"))
		self.start(patch.object(frappe, "get_hooks", side_effect=self.hooks))
		self.start(patch.object(frappe, "get_attr", side_effect=lambda path: self.report))
		self.start(patch.object(frappe, "get_system_settings", return_value=None))

	def hooks(self, key, *args, **kwargs):
		return [HELD] if key == online_payments.HELD_HOOK and self.held is not None else []

	def report(self, references):
		if isinstance(self.held, Exception):
			raise self.held
		return None if self.held == "nothing" else self.held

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

	def test_the_held_amount_stays_within_the_row(self):
		for held, paid in ((500, 184.0), (-5, 0), (Decimal("100.5"), 100.5)):
			self.held = {ONLINE: held}
			self.assertEqual(self.totals(bill()), (184.0, paid))

	def test_an_app_that_knows_nothing_leaves_the_row_as_it_is(self):
		for self.held in ("nothing", {}):
			self.assertEqual(self.totals(bill()), (184.0, 184.0))
		self.log.assert_not_called()

	def test_two_rows_of_one_payment_are_both_counted(self):
		doc = bill(payments=[row("Card", 100.0, ONLINE), row("Card", 84.0, ONLINE)])
		self.assertEqual(self.totals(doc), (184.0, 184.0))
		self.held = {ONLINE: 120}
		self.assertEqual(self.totals(doc), (184.0, 120.0))
		online_payments.keep_online_rows(doc)
		self.assertEqual(rows(doc), [("Card", 100.0, ONLINE), ("Card", 20.0, ONLINE)])

	def test_a_row_without_money_is_not_an_online_payment(self):
		self.assertEqual(online_payments.online_rows(bill(payments=[row("Card", 0, ONLINE)])), [])


class TestOrderLists(Case):
	def listed(self):
		paid = [
			frappe._dict(parent="POS-1", reference_no=ONLINE, amount=184.0),
			frappe._dict(parent="POS-4", reference_no="urysquare:PAY-4", amount=50.0),
		]
		bills = [
			{"name": "POS-1", "custom_merged_pos_invoice": "POS-2"},
			{"name": "POS-2", "custom_merged_pos_invoice": "POS-1"},
			{"name": "POS-3"},
			{"name": "POS-4"},
		]
		with patch.object(frappe, "get_all", return_value=paid) as self.get_all:
			api._enrich_split_group_meta(bills)
		return [r.get("paid_online", "left out") for r in bills]

	def test_one_query_for_all_bills(self):
		self.assertEqual(self.listed(), [184.0, 184.0, 0, 50.0])
		self.get_all.assert_called_once()
		filters = self.get_all.call_args.kwargs["filters"]
		self.assertEqual(set(filters["parent"][1]), {"POS-1", "POS-2", "POS-3", "POS-4"})
		self.assertEqual((filters["reference_no"], filters["amount"]), (["is", "set"], [">", 0]))

	def test_refunds_are_taken_off(self):
		self.held = {ONLINE: 100}
		self.assertEqual(self.listed(), [100.0, 100.0, 0, 50.0])

	def test_the_list_loads_when_the_payment_app_fails(self):
		for self.held in (RuntimeError("down"), [ONLINE]):
			self.assertEqual(self.listed(), ["left out", "left out", 0, "left out"])
		self.assertEqual(self.log.call_count, 2)
		self.assertTrue(self.log.call_args.kwargs["defer_insert"])

	def test_one_odd_amount_leaves_out_only_that_bill(self):
		for amount in ODD:
			self.held = {ONLINE: amount, "urysquare:PAY-4": 20}
			self.assertEqual(self.listed(), ["left out", "left out", 0, 20.0])


class TestTakePayment(Case):
	def pay(self, doc, payments, target=None, extension=None, customer="CUST-1"):
		with (
			patch.object(ury_order, "_prepare_invoice_for_payment", return_value=(doc, target)),
			patch.object(ury_order, "_get_closing_user", return_value="cashier@example.com"),
			patch.object(ury_order, "_set_closing_owner") as self.owner,
			patch.object(ury_order, "_submit_and_release_tables") as self.submit,
			patch.object(ury_order, "_check_billing_access"),
			patch.object(frappe, "get_cached_doc", return_value=MagicMock()),
			patch.object(frappe, "get_cached_value", side_effect=lambda dt, mode, field: "Cash" if mode == "Cash" else "Bank"),
			patch.object(ury_order, "_run_make_invoice_extensions", side_effect=extension or (lambda i, p: None)),
		):
			return ury_order.make_invoice(customer, payments, "cashier", "Till 1", "owner", invoice="POS-1")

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

	def test_no_payment_is_taken_while_the_online_amount_is_unknown(self):
		for held in (RuntimeError("down"), [ONLINE], *({ONLINE: amount} for amount in ODD)):
			self.held = held
			self.refused(bill(), self.cash(184), words="Could not check the online payment")
			self.log.assert_called()
			self.log.reset_mock()
			doc = bill(payments=[row("Cash", 0)])  # nothing paid online on this one
			self.pay(doc, self.cash(184))
			self.assertEqual(rows(doc), [("Cash", 184, None)])

	def test_without_an_online_payment_only_cash_may_be_more_than_due(self):
		doc = bill(payments=[row("Card", 184.0)])
		self.refused(doc, [{"mode_of_payment": "Card", "amount": 200}, *self.cash(0)], words="Only cash can be more")
		doc = bill(payments=[row("Card", 184.0)])
		self.pay(doc, [{"mode_of_payment": "Card", "amount": 184}, *self.cash(16)])
		self.assertEqual(rows(doc), [("Card", 184, None), ("Cash", 16, None)])

	def test_a_part_payment_does_not_put_the_debt_on_another_customer(self):
		doc = bill(payments=[], customer="Walk-in")
		with self.assertRaisesRegex(frappe.ValidationError, "owed by Walk-in"):
			self.pay(doc, self.cash(100), customer="Sara")
		doc = bill(payments=[], customer="Walk-in")
		self.pay(doc, self.cash(184), customer="Sara")  # a loyalty member put on the bill
		self.assertEqual(doc.customer, "Sara")
		for same in ("Walk-in", None):
			doc = bill(payments=[], customer="Walk-in")
			self.pay(doc, self.cash(100), customer=same)
			self.assertEqual(doc.customer, "Walk-in")

	def test_each_merged_bill_keeps_its_own_online_payment(self):
		doc = bill(204.0)
		other = bill(50.0, name="POS-2", payments=[row("Card", 40.0, "urysquare:PAY-2")])
		other.change_amount = other.base_change_amount = 7
		self.pay(doc, self.cash(30), target=other)
		self.assertEqual((other.change_amount, other.base_change_amount), (0, 0))
		self.assertEqual(rows(doc), [("Card", 184.0, ONLINE), ("Cash", 20, None)])
		self.assertEqual(rows(other), [("Card", 40.0, "urysquare:PAY-2"), ("Cash", 10, None)])
		self.refused(bill(204.0), [{"mode_of_payment": "Card", "amount": 71}], target=bill(50.0, name="POS-2", payments=[]))

	def test_a_merged_bill_with_nothing_due_gets_a_payment_row_of_0(self):
		free = lambda **values: bill(0, payments=[], **values)  # noqa: E731
		zero = [("Cash", 0, None)]
		doc, other = free(), free(name="POS-2")
		self.pay(doc, self.cash(0), target=other)
		self.assertEqual((rows(doc), rows(other)), (zero, zero))

		doc, other = bill(payments=[]), free(name="POS-2")  # only the other bill has nothing due
		self.pay(doc, self.cash(184), target=other)
		self.assertEqual((rows(doc), rows(other)), ([("Cash", 184, None)], zero))

		doc, other = free(), bill(name="POS-2")  # paid online: no row is added there
		self.pay(doc, self.cash(0), target=other)
		self.assertEqual((rows(doc), rows(other)), (zero, [("Card", 184.0, ONLINE)]))

	def test_nothing_entered_when_one_merged_bill_is_prepaid_and_the_other_is_free(self):
		for prepaid_first in (True, False):
			prepaid, free = bill(), bill(0, name="POS-2", payments=[])
			pair = (prepaid, free) if prepaid_first else (free, prepaid)
			self.pay(pair[0], [], target=pair[1])
			self.assertEqual((rows(prepaid), rows(free)), ([("Card", 184.0, ONLINE)], [("Card", 0, None)]))


class TestSubmitSavedBill(Case):
	def submit(self, doc, other=None):
		docs = {"POS-1": doc, "POS-2": other}
		with (
			patch.object(frappe, "get_doc", side_effect=lambda dt, name: docs[name]),
			patch.object(ury_order, "_check_billing_access"),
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

	def test_a_bill_reduced_after_paying_closes_once_the_rest_is_refunded(self):
		with self.assertRaisesRegex(frappe.ValidationError, "Refund 24.0"):
			self.submit(bill(160.0))
		self.held = {ONLINE: 160}
		doc = bill(160.0)
		self.assertTrue(self.submit(doc))
		self.assertEqual(rows(doc), [("Card", 160.0, ONLINE)])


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
