# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# For license information, please see license.txt
#
# Table-service extensions for one URY Self Ordering Profile: assistance
# calls, pack-leftovers requests and take-away from a table. One row per
# profile (named after it); a profile without a row uses DEFAULTS.

import frappe
from frappe.model.document import Document

DEFAULTS = {
	"enable_request_assistance": 1,
	"enable_pack_leftovers": 1,
	"allow_takeaway_from_table": 0,
	"assistance_cooldown_seconds": 60,
}


class URYOrderProfile(Document):
	def validate(self):
		if (self.assistance_cooldown_seconds or 0) < 0:
			frappe.throw(frappe._("Assistance cooldown cannot be negative"))


def settings_for(ordering_profile):
	"""The table extension settings of `ordering_profile` as a dict."""
	row = frappe.db.get_value("URY Order Profile", ordering_profile, list(DEFAULTS), as_dict=True)
	out = dict(DEFAULTS)
	if row:
		out.update({k: v for k, v in row.items() if v is not None})
	return frappe._dict(out)
