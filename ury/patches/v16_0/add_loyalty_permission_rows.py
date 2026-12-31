"""A site that customised the permissions of URY Loyalty Settings has no rows for the new permission levels, so a change
there would be dropped. Add the standard rows of those levels for the roles the site kept (and System Manager). Nothing
is removed or changed. Also re-applies the Journal Entry mark, which is no longer copied to a reversal or a copy."""

import frappe
from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

from ury.setup_customizations import get_custom_fields

SETTINGS = "URY Loyalty Settings"
RIGHTS = ["role", "permlevel", "read", "write"]


def create_journal_field():
	create_custom_fields({"Journal Entry": get_custom_fields()["Journal Entry"]}, update=True)
	frappe.clear_cache(doctype="Journal Entry")


def execute():
	create_journal_field()
	custom = frappe.get_all("Custom DocPerm", {"parent": SETTINGS}, RIGHTS)
	if not custom:
		return
	have = {(row.role, row.permlevel) for row in custom}
	roles = {row.role for row in custom if not row.permlevel} | {"System Manager"}
	standard = frappe.get_all("DocPerm", {"parent": SETTINGS}, RIGHTS)
	# a role the site left without write gets none on the higher levels either
	writers = {row.role for row in custom if not row.permlevel and row.write}
	if not any(row.role == "System Manager" and not row.permlevel for row in custom):
		writers.add("System Manager")
	added = [row for row in standard if row.permlevel and row.role in roles and (row.role, row.permlevel) not in have]
	for row in added:
		frappe.get_doc({"doctype": "Custom DocPerm", "parent": SETTINGS, "parenttype": "DocType",
			"parentfield": "permissions", "role": row.role, "permlevel": row.permlevel, "read": row.read,
			"write": row.write if row.role in writers else 0}).insert(ignore_permissions=True)
	frappe.clear_cache(doctype=SETTINGS)
	left = sorted({row.role for row in standard} - roles)
	report = "Added to the customised permissions of {0}: {1}. Not in the site's set, so not added: {2}.".format(
		SETTINGS, ", ".join(f"{row.role} level {row.permlevel}" for row in added) or "nothing", ", ".join(left) or "none"
	)
	print(report)
	frappe.log_error(title="ury loyalty: permission rows added", message=report)
