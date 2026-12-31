"""Let URY Manager cancel kitchen tickets, which cancelling an order needs.

A site with its own permission rows on URY KOT ignores the DocType JSON, so the
right is added to its URY Manager row. A site that removed that row keeps it so.
"""

import frappe

ROW = {"parent": "URY KOT", "role": "URY Manager", "permlevel": 0, "if_owner": 0}


def execute():
	name = frappe.db.get_value("Custom DocPerm", ROW)
	if name:
		frappe.db.set_value("Custom DocPerm", name, "cancel", 1)
		frappe.clear_cache(doctype="URY KOT")
