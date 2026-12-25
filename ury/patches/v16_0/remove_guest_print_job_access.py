"""Take the Guest role off URY Print Job on sites with their own permission rows.

A site whose doctype has Custom DocPerm rows ignores the permissions in the
doctype JSON, so removing the Guest row there changes nothing on such a site.
"""

import frappe

DOCTYPE = "URY Print Job"


def execute():
	frappe.db.delete("Custom DocPerm", {"parent": DOCTYPE, "role": "Guest"})
	frappe.clear_cache(doctype=DOCTYPE)
