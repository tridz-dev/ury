"""The per POS Profile loyalty switch (on for every existing till) and the mode of an existing site.

A site that never turned URY loyalty on still earned ERPNext points on its till bills, because ERPNext fetches the
customer's program onto them. "Off" now stops that, so such a site is set to ERPNext loyalty, the default. A site with
another provider installed is left as it is: that app decides its own mode.
"""

import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields
from frappe.utils import cint

from ury.loyalty import registry
from ury.setup_customizations import get_custom_fields

SETTINGS = "URY Loyalty Settings"


def execute():
	field = next(df for df in get_custom_fields()["POS Profile"] if df["fieldname"] == "ury_loyalty_enabled")
	create_custom_fields({"POS Profile": [field]}, update=True)
	frappe.clear_cache(doctype="POS Profile")
	frappe.db.sql("update `tabPOS Profile` set ury_loyalty_enabled = 1")
	keep_earning()


def keep_earning():
	if cint(frappe.db.get_singles_dict(SETTINGS).get("enabled")) or registry.provider_names() != ["erpnext"]:
		return
	frappe.db.set_single_value(SETTINGS, "provider", "erpnext")
	frappe.db.set_single_value(SETTINGS, "enabled", 1)
