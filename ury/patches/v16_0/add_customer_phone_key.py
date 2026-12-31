"""The indexed phone in international form that members are found by; filled for the customers there are."""

import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

from ury.loyalty.phone import KEY, fill_keys
from ury.setup_customizations import get_custom_fields


def execute():
	fields = [df for df in get_custom_fields()["Customer"] if df["fieldname"] == KEY]
	create_custom_fields({"Customer": fields}, update=True)
	frappe.clear_cache(doctype="Customer")
	fill_keys()
