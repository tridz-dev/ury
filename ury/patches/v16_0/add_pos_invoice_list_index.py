"""Index the POS order lists: one branch, one status, newest change first."""

import frappe


def execute():
	# `branch` is a URY custom field; a new site gets it from the fixtures (see after_sync).
	if frappe.db.has_column("POS Invoice", "branch"):
		frappe.db.add_index("POS Invoice", ["branch", "status", "modified"], "branch_status_modified_index")
