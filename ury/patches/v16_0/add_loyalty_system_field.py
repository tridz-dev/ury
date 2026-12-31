"""The bill field that keeps the loyalty system of its time (ury.loyalty.modes.earning_system)."""

import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

from ury.setup_customizations import get_custom_fields

FIELD = "ury_loyalty_system"


def execute():
	all_fields = get_custom_fields()
	fields = {d: [f for f in all_fields[d] if f["fieldname"] == FIELD] for d in ("POS Invoice", "Sales Invoice")}
	create_custom_fields(fields, update=True)
	for doctype in fields:
		frappe.clear_cache(doctype=doctype)
