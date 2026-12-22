"""T-SM10: POS Profile "Require Collection Code" (custom_require_collection_code),
read by ury.ury.api.ury_kot_order_number. New installs get it from
after_install; existing sites get it here."""

import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

from ury.setup_customizations import get_custom_fields

FIELDNAME = "custom_require_collection_code"


def execute():
	fields = [df for df in get_custom_fields()["POS Profile"] if df["fieldname"] == FIELDNAME]
	create_custom_fields({"POS Profile": fields}, update=True)
	frappe.clear_cache(doctype="POS Profile")
