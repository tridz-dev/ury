"""Keep today's behaviour on self-ordering profiles that exist at upgrade.

New profiles start with the field defaults and the service mode catalogue.
Existing ones are set so that nothing changes until someone opts in:
- modes the catalogue holds until payment send their orders to the kitchen at
  once ("Fire Before Paid Override" = Yes), unless the profile, or the brand
  default it follows, already has a choice;
- unpaid orders are never cancelled by the scheduler;
- no cap on open sessions per table, and old sessions are not deleted.
"""

import frappe

from ury.ury.doctype.ury_service_mode.ury_service_mode import plugin_missing

PROFILE = "URY Self Ordering Profile"
MODE_SETTING = "URY Service Mode Setting"
OFF = {"unpaid_order_cancel_minutes": 0, "max_open_sessions_per_table": 0, "session_retention_days": 0}


def execute():
	profiles = frappe.get_all(PROFILE, fields=["name", "restaurant", "is_brand_default"])
	if not profiles:
		return
	modes = [
		mode.name
		for mode in frappe.get_all(
			"URY Service Mode",
			filters={"enabled": 1, "fire_before_paid": 0},
			fields=["name", "lifecycle", "ui_step"],
			order_by="name asc",
		)
		if not plugin_missing(mode)
	]
	brands = {p.restaurant: p.name for p in profiles if p.is_brand_default and p.restaurant}
	for profile in profiles:
		frappe.db.set_value(PROFILE, profile.name, OFF, update_modified=False)
		brand = None if profile.is_brand_default else brands.get(profile.restaurant)
		for mode in modes:
			_fire_at_once(profile.name, mode, brand)
		frappe.clear_document_cache(PROFILE, profile.name)


def _fire_at_once(profile, mode, brand):
	row = _row(profile, mode)
	if row:
		if not row.fire_before_paid:
			frappe.db.set_value(MODE_SETTING, row.name, "fire_before_paid", "Yes", update_modified=False)
		return
	if brand:
		# The profile follows the brand default, which gets its own row.
		return
	frappe.get_doc({
		"doctype": MODE_SETTING,
		"parent": profile,
		"parenttype": PROFILE,
		"parentfield": "service_modes",
		"idx": frappe.db.count(MODE_SETTING, {"parent": profile, "parenttype": PROFILE}) + 1,
		"service_mode": mode,
		"enabled": 1,
		"fire_before_paid": "Yes",
	}).db_insert()


def _row(profile, mode):
	return frappe.db.get_value(
		MODE_SETTING,
		{"parent": profile, "parenttype": PROFILE, "parentfield": "service_modes", "service_mode": mode},
		["name", "fire_before_paid"],
		as_dict=True,
	)
