"""Bench follow-ups: copies of printed bills, the till's currency, moved points, the settings form without access,
the liability job after a mid-month opening, and the permission patch. Stand-in database."""

import unittest
from datetime import date
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import frappe

from ury.loyalty import invoice as loyalty_invoice
from ury.loyalty import liability
from ury.patches.v16_0 import add_loyalty_permission_rows as patch_module
from ury.ury.api import self_ordering
from ury.ury.doctype.ury_loyalty_settings import ury_loyalty_settings as settings_module
from ury.ury.hooks import ury_pos_invoice

_dict = frappe._dict


def refuse(message, *_a, **_k):
	raise frappe.ValidationError(message)


class TestCopiesOfPrintedBills(unittest.TestCase):
	def bill(self, items, new=False, amended_from=None):
		doc = MagicMock(waiter="w", pos_profile="Till", invoice_printed=1, amended_from=amended_from,
			items=[_dict(item_code=code, item_name=code, qty=qty) for code, qty in items])
		doc.name = "SI-1-1" if new else "SI-1"
		doc.is_new.return_value = new
		return doc

	def check(self, doc):
		saved = {"SI-1": SimpleNamespace(items=[_dict(item_code="A", item_name="A", qty=2)])}

		def get_doc(_doctype, name):
			if name not in saved:
				refuse(f"POS Invoice {name} not found")
			return saved[name]

		db = SimpleNamespace(get_value=lambda *a, **k: 0)  # "remove items" is off
		with patch.object(frappe, "db", db), patch.object(frappe, "get_doc", get_doc), patch.object(frappe, "throw", refuse):
			ury_pos_invoice.validate_invoice(doc, "validate")

	def test_a_duplicate_has_no_saved_bill_to_compare_with(self):
		self.check(self.bill([("B", 1)], new=True))

	def test_an_amendment_keeps_the_items_of_the_cancelled_bill(self):
		self.check(self.bill([("A", 2)], new=True, amended_from="SI-1"))
		with self.assertRaisesRegex(frappe.ValidationError, "qty reduced"):
			self.check(self.bill([("A", 1)], new=True, amended_from="SI-1"))

	def test_a_saved_printed_bill_still_keeps_its_items(self):
		with self.assertRaisesRegex(frappe.ValidationError, "Removed items"):
			self.check(self.bill([]))


class TestTillCurrency(unittest.TestCase):
	def test_a_guest_order_is_in_the_currency_of_the_till(self):
		profile = _dict(pos_profile="Till")
		for till, expected in (("AED", "AED"), (None, "INR")):
			bill = _dict(currency="INR")  # the site default, as a new document gets it
			with patch.object(self_ordering, "_profile_currency", lambda p: till):
				self_ordering._use_till_currency(bill, profile)
			self.assertEqual(bill.currency, expected)


class TestPointsMovedToAnotherCompany(unittest.TestCase):
	def submit(self, redeemers):
		def get_all(_doctype, filters, pluck=None):
			return ["EARN-1"] if filters.get("invoice") == "SI-1" else []

		doc = MagicMock(is_return=1, return_against="SI-1", doctype="POS Invoice")
		db = SimpleNamespace(exists=lambda _dt, f: bool(redeemers) and f["invoice_type"] == "Loyalty Point Entry")
		with patch.object(frappe, "get_all", get_all), patch.object(frappe, "db", db), \
				patch.object(frappe, "throw", refuse), patch.object(loyalty_invoice, "_", str):
			loyalty_invoice.refuse_if_points_moved("POS Invoice", "SI-1")

	def test_the_refusal_names_the_bill_not_a_point_entry(self):
		with self.assertRaisesRegex(frappe.ValidationError, "SI-1.*another company"):
			self.submit(["DEBIT-1"])
		self.submit([])


class TestSettingsWithoutAccess(unittest.TestCase):
	def test_the_form_is_told_it_is_no_access_not_off(self):
		doc = SimpleNamespace(has_permlevel_access_to=lambda *a, **k: False)
		with patch.object(frappe, "has_permission", lambda *a, **k: True), patch.object(frappe, "get_doc", lambda *a: doc), \
				patch.object(settings_module, "_", str), patch.object(settings_module.status, "choices", lambda: []), \
				patch.object(settings_module.status, "lines", lambda: [{"ok": True, "text": "Loyalty is off."}]):
			out = settings_module.get_status.__wrapped__() if hasattr(settings_module.get_status, "__wrapped__") \
				else settings_module.get_status()
		self.assertTrue(out.get("no_access"))
		self.assertEqual([line["ok"] for line in out["lines"]], [False])


class TestMonthlyPostingAfterAMidMonthOpening(unittest.TestCase):
	def test_nothing_runs_until_the_month_after_the_opening(self):
		rows = [_dict(company="C", method=liability.accounting.LIABILITY, posting="Monthly")]
		ran = []
		with patch.object(liability.registry, "get_settings", lambda: {"company_accounting": rows}), \
				patch.object(liability, "_journal_dates", lambda company: [date(2026, 1, 15)]), \
				patch.object(liability, "run", lambda company, as_of: ran.append(as_of) or {"status": "posted"}), \
				patch.object(frappe, "db", MagicMock()):
			liability.run_due(date(2026, 1, 20))
			self.assertEqual(ran, [])
			liability.run_due(date(2026, 2, 1))
		self.assertEqual(ran, [date(2026, 1, 31)])


class TestPermissionPatch(unittest.TestCase):
	def test_a_role_that_may_not_write_gets_no_write_on_a_higher_level(self):
		custom = [_dict(role="URY Admin", permlevel=0, read=1, write=0), _dict(role="Accounts Manager", permlevel=0, read=1, write=1)]
		standard = [_dict(role=role, permlevel=2, read=1, write=1) for role in ("URY Admin", "Accounts Manager", "System Manager")]
		added = {}

		def get_doc(values):
			added[values["role"]] = values["write"]
			return MagicMock()

		with patch.object(patch_module, "create_journal_field", lambda: None), \
				patch.object(frappe, "get_all", lambda doctype, *a: custom if doctype == "Custom DocPerm" else standard), \
				patch.object(frappe, "get_doc", get_doc), patch.object(frappe, "clear_cache", lambda **k: None), \
				patch.object(frappe, "log_error", lambda **k: None):
			patch_module.execute()
		self.assertEqual(added, {"URY Admin": 0, "Accounts Manager": 1, "System Manager": 1})
