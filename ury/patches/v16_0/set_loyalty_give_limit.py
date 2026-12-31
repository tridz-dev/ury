import frappe


def execute():
	"""Saving the settings would store 0 for a field never set, which stops a URY Manager giving points."""
	if frappe.db.get_singles_dict("URY Loyalty Settings").get("manager_give_limit") in (None, ""):
		frappe.db.set_single_value("URY Loyalty Settings", "manager_give_limit", 500)
