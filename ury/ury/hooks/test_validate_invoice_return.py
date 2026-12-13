"""validate_invoice must not reload a POS Invoice that does not exist yet.

A credit note (is_return) of a printed bill copies invoice_printed=1 but has its own, unsaved name; the item-removal check reloaded
"POS Invoice <that name>" and raised DoesNotExistError, so a printed bill could never be returned.
"""

from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import frappe
from frappe.tests.utils import FrappeTestCase

from ury.ury.hooks.ury_pos_invoice import validate_invoice

MODULE = "ury.ury.hooks.ury_pos_invoice"


def _doc(is_return=0, is_new=False, qty=1):
	items = [SimpleNamespace(item_code="MOM", qty=qty, item_name="Momo")]
	return SimpleNamespace(
		waiter="w", modified_by="u", pos_profile="P", invoice_printed=1, is_return=is_return, items=items, name="new-pos-invoice-x",
		is_new=lambda: is_new, flags=frappe._dict(),
	)


class TestValidateInvoiceReturn(FrappeTestCase):
	@patch(f"{MODULE}.frappe.get_doc")
	@patch(f"{MODULE}.frappe.db.get_value", return_value=0)
	def test_credit_note_of_a_printed_bill_does_not_reload_a_missing_invoice(self, _gv, get_doc):
		get_doc.side_effect = frappe.DoesNotExistError("POS Invoice new-pos-invoice-x not found")
		validate_invoice(_doc(is_return=1, is_new=True, qty=-1), None)
		get_doc.assert_not_called()

	@patch(f"{MODULE}.frappe.get_doc")
	@patch(f"{MODULE}.frappe.db.get_value", return_value=0)
	def test_new_unsaved_invoice_is_not_reloaded(self, _gv, get_doc):
		validate_invoice(_doc(is_new=True), None)
		get_doc.assert_not_called()

	@patch(f"{MODULE}.frappe.get_doc")
	@patch(f"{MODULE}.frappe.db.get_value", return_value=0)
	def test_saved_printed_bill_is_still_checked_against_the_stored_items(self, _gv, get_doc):
		get_doc.return_value = SimpleNamespace(items=[SimpleNamespace(item_code="MOM", qty=2, item_name="Momo")])
		with self.assertRaises(frappe.ValidationError):
			validate_invoice(_doc(qty=1), None)  # qty reduced 2 -> 1 on a printed bill is still refused
		get_doc.assert_called_once()
