"""Add "Web" to the options of POS Invoice "Order Source".

Web sessions (open_web_session) stamp their invoices with source "Web". The
field is a Select custom field, so sites that already have it need the new
option written to the Custom Field record.
"""

import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

from ury.setup_customizations import get_custom_fields

FIELDNAME = "custom_order_source"


def execute():
	fields = [df for df in get_custom_fields()["POS Invoice"] if df["fieldname"] == FIELDNAME]
	create_custom_fields({"POS Invoice": fields}, update=True)
	frappe.clear_cache(doctype="POS Invoice")
