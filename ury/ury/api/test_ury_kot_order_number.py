"""Tests for ury_kot_order_number (T-SM14).

The order number is one sequence per branch per posting day with a channel
prefix (K kiosk, A app/web/QR, P POS/captain, G aggregators); a 4-digit
collection code goes into custom_mode_fields for COUNTER/PICKUP/DELIVERY or
when the POS Profile toggle says so. The sequence query runs against the
real database; the rest is mocked.
"""

import json
import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.ury.api import ury_kot_order_number as mod
from ury.ury.api.ury_kot_order_number import (
	set_last_invoice_in_pos_open,
	set_order_number,
)


MODULE = "ury.ury.api.ury_kot_order_number"


def _doc(**kw):
	base = dict(name="POS-INV-00105", pos_profile="Main POS", order_type="Dine In",
		branch="Marina", posting_date="2026-12-22", custom_order_source="POS")
	base.update(kw)
	return frappe._dict(base)


class _Meta:
	def __init__(self, fields):
		self.fields = fields

	def has_field(self, name):
		return name in self.fields


class TestBranchDailyNumber(unittest.TestCase):
	def _run(self, doc, seq=12, invoice_fields=(), profile_fields=(), profile_flag=None):
		metas = {"POS Invoice": _Meta(invoice_fields), "POS Profile": _Meta(profile_fields)}
		with patch(f"{MODULE}.next_daily_number", return_value=seq) as nxt, \
			patch(f"{MODULE}.frappe.get_meta", side_effect=lambda dt: metas[dt]), \
			patch(f"{MODULE}.frappe.db", new_callable=MagicMock) as db:
			db.get_value.return_value = profile_flag
			set_order_number(doc, "after_insert")
		return nxt, db

	def test_branch_daily_prefixed_number(self):
		cases = {"Kiosk": "K12", "Web": "A12", "QR Table": "A12", "POS": "P12", "Captain": "P12", None: "P12"}
		for source, expected in cases.items():
			doc = _doc(custom_order_source=source)
			nxt, db = self._run(doc)
			self.assertEqual(doc.custom_ury_order_number, expected)
			args = nxt.call_args[0]
			self.assertEqual(args[0], "Marina")
			self.assertEqual(str(args[2]), "2026-12-22")
			db.set_value.assert_called_once_with(
				"POS Invoice", doc.name, {"custom_ury_order_number": expected}, update_modified=False)
		doc = _doc(order_type="Aggregators")
		self._run(doc, seq=3)
		self.assertEqual(doc.custom_ury_order_number, "G3")

	def test_branch_falls_back_to_profile(self):
		doc = _doc(branch=None)
		with patch(f"{MODULE}.frappe.get_cached_value", return_value="Downtown"):
			nxt, _ = self._run(doc)
		self.assertEqual(nxt.call_args[0][0], "Downtown")

	def test_existing_number_kept(self):
		doc = _doc(custom_ury_order_number="A7")
		nxt, db = self._run(doc)
		nxt.assert_not_called()
		db.set_value.assert_not_called()

	def test_does_not_use_db_set(self):
		doc = MagicMock()
		doc.get.side_effect = lambda k, d=None: {"branch": "Marina", "posting_date": "2026-12-22",
			"custom_order_source": "Kiosk"}.get(k, d)
		doc.name, doc.pos_profile = "POS-INV-1", "Main POS"
		self._run(doc)
		doc.db_set.assert_not_called()
		self.assertEqual(doc.custom_ury_order_number, "K12")

	def test_collection_code_default_by_mode(self):
		for mode, wanted in (("PICKUP", True), ("COUNTER", True), ("DELIVERY", True), ("TABLE", False)):
			doc = _doc(custom_service_mode=mode, custom_mode_fields='{"x": 1}')
			self._run(doc, invoice_fields=("custom_mode_fields",))
			fields = json.loads(doc.custom_mode_fields)
			self.assertEqual("collection_code" in fields, wanted, mode)
			if wanted:
				self.assertRegex(fields["collection_code"], r"^\d{4}$")
				self.assertEqual(fields["x"], 1)

	def test_collection_code_profile_toggle(self):
		doc = _doc(custom_service_mode="PICKUP", custom_mode_fields=None)
		self._run(doc, invoice_fields=("custom_mode_fields",), profile_fields=("custom_require_collection_code",),
			profile_flag=0)
		self.assertIsNone(doc.custom_mode_fields)
		doc = _doc(custom_service_mode="TABLE", custom_mode_fields=None)
		self._run(doc, invoice_fields=("custom_mode_fields",), profile_fields=("custom_require_collection_code",),
			profile_flag=1)
		self.assertRegex(json.loads(doc.custom_mode_fields)["collection_code"], r"^\d{4}$")

	def test_no_code_without_mode_fields_column(self):
		doc = _doc(custom_service_mode="PICKUP")
		self._run(doc)
		self.assertNotIn("custom_mode_fields", doc)

	def test_remembered_invoice_carries_number_to_kot_execute(self):
		from ury.ury.api.ury_production_context import production_context_memo, remember_doc, request_doc

		doc = _doc(doctype="POS Invoice")
		with production_context_memo():
			self._run(doc)
			remember_doc(doc)
			loaded = request_doc("POS Invoice", doc.name)
		self.assertIs(loaded, doc)
		self.assertEqual(loaded.custom_ury_order_number, "P12")


class TestNextDailyNumberQuery(unittest.TestCase):
	"""Runs the real SQL (needs a site): an unused branch/day starts at 1."""

	def test_fresh_day_starts_at_one(self):
		if not getattr(frappe.local, "conf", None) or not frappe.db:
			self.skipTest("no site")
		self.assertEqual(mod.next_daily_number("No Such Branch SM14", "No Profile", "2001-01-01"), 1)
		self.assertEqual(mod.next_daily_number(None, "No Profile SM14", "2001-01-01"), 1)


class TestSetLastInvoiceInPosOpen(unittest.TestCase):
	"""Test set_last_invoice_in_pos_open function for POS Opening Entry."""

	def test_sets_last_regular_invoice(self):
		"""When creating POS Opening Entry, set custom_ury_last_invoice to
		the last non-Aggregator POS Invoice for that profile.
		"""
		doc = MagicMock()
		doc.pos_profile = "Main POS"

		with patch(f"{MODULE}.frappe.get_last_doc") as mock_get_last_doc:
			last_invoice = MagicMock()
			last_invoice.name = "POS-INV-00100"
			mock_get_last_doc.return_value = last_invoice
			set_last_invoice_in_pos_open(doc, "before_insert")
			self.assertEqual(doc.custom_ury_last_invoice, "POS-INV-00100")

	def test_sets_last_aggregator_invoice(self):
		"""When creating POS Opening Entry, also set custom_ury_last_aggregator_invoice."""
		doc = MagicMock()
		doc.pos_profile = "Main POS"

		with patch(f"{MODULE}.frappe.get_last_doc") as mock_get_last_doc:
			agg_invoice = MagicMock()
			agg_invoice.name = "POS-INV-00095"
			
			def get_last_doc_side_effect(doctype, filters=None):
				if filters and filters.get("order_type") == "Aggregators":
					return agg_invoice
				regular_inv = MagicMock()
				regular_inv.name = "POS-INV-00100"
				return regular_inv
			
			mock_get_last_doc.side_effect = get_last_doc_side_effect
			set_last_invoice_in_pos_open(doc, "before_insert")
			self.assertEqual(doc.custom_ury_last_aggregator_invoice, "POS-INV-00095")

	def test_handles_no_previous_invoices_gracefully(self):
		"""When no previous invoices exist, function should not fail."""
		doc = MagicMock()
		doc.pos_profile = "New POS"

		with patch(f"{MODULE}.frappe.get_last_doc") as mock_get_last_doc:
			mock_get_last_doc.side_effect = Exception("No document found")
			try:
				set_last_invoice_in_pos_open(doc, "before_insert")
			except Exception as e:
				self.fail(f"set_last_invoice_in_pos_open raised {e}")

	def test_sets_both_invoice_types(self):
		"""Both regular and aggregator invoices are set when they exist."""
		doc = MagicMock()
		doc.pos_profile = "Main POS"

		with patch(f"{MODULE}.frappe.get_last_doc") as mock_get_last_doc:
			regular_inv = MagicMock()
			regular_inv.name = "POS-INV-00100"
			agg_inv = MagicMock()
			agg_inv.name = "POS-INV-00090"
			
			def side_effect(doctype, filters=None):
				if filters and filters.get("order_type") == "Aggregators":
					return agg_inv
				return regular_inv
			
			mock_get_last_doc.side_effect = side_effect
			set_last_invoice_in_pos_open(doc, "before_insert")
			
			self.assertEqual(doc.custom_ury_last_invoice, "POS-INV-00100")
			self.assertEqual(doc.custom_ury_last_aggregator_invoice, "POS-INV-00090")


if __name__ == "__main__":
	unittest.main()
