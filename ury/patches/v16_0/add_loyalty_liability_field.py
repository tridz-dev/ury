"""The Journal Entry field that marks points liability journals (ury.loyalty.liability)."""

import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

from ury.setup_customizations import get_custom_fields


def execute():
	create_custom_fields({"Journal Entry": get_custom_fields()["Journal Entry"]}, update=True)
	frappe.clear_cache(doctype="Journal Entry")
