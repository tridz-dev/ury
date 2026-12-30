"""Take the URY Cashier role off URY Self Ordering Profile on sites with their own permission rows.

The profile holds the key that signs QR links and the shared staff PIN. A site
whose doctype has Custom DocPerm rows ignores the permissions in the doctype
JSON, so removing the cashier row there changes nothing on such a site.
"""

import frappe

DOCTYPE = "URY Self Ordering Profile"


def execute():
	frappe.db.delete("Custom DocPerm", {"parent": DOCTYPE, "role": "URY Cashier"})
	frappe.clear_cache(doctype=DOCTYPE)
