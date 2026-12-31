"""The fields the ledger choice for points needs (ury.loyalty.booking)."""

import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

from ury.setup_customizations import get_loyalty_booking_fields


def execute():
	create_custom_fields(get_loyalty_booking_fields(), update=True)
	for doctype in get_loyalty_booking_fields():
		frappe.clear_cache(doctype=doctype)
