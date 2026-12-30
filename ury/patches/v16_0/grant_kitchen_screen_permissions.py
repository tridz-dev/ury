"""Let the Chef role work the kitchen screen: see the tickets, serve and clear them.

The screen also lists branches, companies and production units. A role that
already has a row on a DocType is left as the site set it.
"""

import frappe
from frappe.permissions import add_permission, update_permission_property

ROLE = "Chef"
# URY's own DocTypes get these from their JSON, unless the site has its own rows.
URY_GRANTS = {"URY KOT": ("select", "write"), "URY Production Unit": ("select",)}
ERPNEXT_GRANTS = {"Branch": ("select",), "Company": ("select",)}


def execute():
	for doctype, ptypes in URY_GRANTS.items():
		if frappe.db.exists("Custom DocPerm", {"parent": doctype}):
			grant(doctype, ptypes)
	for doctype, ptypes in ERPNEXT_GRANTS.items():
		grant(doctype, ptypes)


def grant(doctype, ptypes):
	if frappe.db.exists("Custom DocPerm", {"parent": doctype, "role": ROLE, "permlevel": 0}):
		return
	# Adds the row with read, after copying the shipped rows if the site has none of its own.
	add_permission(doctype, ROLE)
	for ptype, value in (("export", 0), *((ptype, 1) for ptype in ptypes)):
		update_permission_property(doctype, ROLE, 0, ptype, value)
