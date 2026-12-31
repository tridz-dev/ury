import frappe


def execute():
	"""Saving the settings would store 0 for a field never set, which stops a URY Manager giving points."""
	stored = frappe.db.get_singles_dict("URY Loyalty Settings")
	for field, default in (("manager_give_limit", 500), ("manager_daily_give_limit", 1000)):
		if stored.get(field) in (None, ""):
			frappe.db.set_single_value("URY Loyalty Settings", field, default)
