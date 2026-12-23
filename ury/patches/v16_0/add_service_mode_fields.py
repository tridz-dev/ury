"""Service mode fields (T-SM1): reload URY Ordering Session (service_mode,
service_location, timing, mode_fields) and add the matching POS Invoice
custom fields."""

import frappe

from ury.ury.api.self_ordering_modes import ensure_pos_invoice_fields


def execute():
	frappe.reload_doc("ury", "doctype", "ury_ordering_session")
	ensure_pos_invoice_fields()
