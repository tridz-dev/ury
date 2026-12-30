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
