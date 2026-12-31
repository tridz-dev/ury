"""Who took a payment, cancelled a bill and counted a shift. New installs get the fields from after_install; existing
sites get them here."""

import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

from ury.setup_customizations import get_custom_fields

FIELDS = {
	"POS Invoice": (
		"custom_till_handled_by", "custom_cancelled_by", "custom_cancelled_on", "custom_cancelled_after_payment",
	),
	"POS Closing Entry": ("custom_counted_by",),
}


def execute():
	every = get_custom_fields()
	create_custom_fields(
		{doctype: [df for df in every[doctype] if df["fieldname"] in names] for doctype, names in FIELDS.items()},
		update=True,
	)
	for doctype in FIELDS:
		frappe.clear_cache(doctype=doctype)
