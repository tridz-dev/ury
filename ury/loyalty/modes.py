"""Which loyalty applies to a till and to a bill.

URY Loyalty Settings picks one system for the site: off, ERPNext loyalty, or an external provider. A POS Profile can
switch loyalty off for its own till (`ury_loyalty_enabled`); the site setting is the master. A bill of a URY till whose
loyalty is off earns and newly uses nothing. ERPNext loyalty on bills outside URY's point of sale (ERPNext's own
selling, a POS Profile without a branch) is not touched.

An open bill keeps the system it started with: one already saved with ERPNext points stays on its Loyalty Program.
"""

import frappe
from frappe.utils import cint

from ury.loyalty import registry

TILL_FIELD = "ury_loyalty_enabled"
# POS Invoice and Sales Invoice: the loyalty system that applied when the bill was submitted
SYSTEM_FIELD = "ury_loyalty_system"


def profile_on(pos_profile):
	"""The till's own switch. No profile, or a site not migrated yet: on."""
	if not pos_profile or not frappe.db.has_column("POS Profile", TILL_FIELD):
		return True
	value = frappe.db.get_value("POS Profile", pos_profile, TILL_FIELD)
	return value is None or bool(cint(value))


def ury_till(doc):
	"""The POS Profile of a bill made by URY's point of sale, else None."""
	if doc.doctype == "Sales Invoice" and not (doc.get("is_pos") or doc.get("is_consolidated")):
		return None
	profile = doc.get("pos_profile")
	if not profile or not frappe.db.get_value("POS Profile", profile, "branch"):
		return None
	return profile


def off_for(doc):
	"""True for a URY till's bill while loyalty is off, for the site or for that till."""
	profile = ury_till(doc)
	if not profile:
		return False
	try:
		settings = registry.get_settings()
	except Exception:
		return False  # not migrated yet: leave the bill alone
	return not settings.get("enabled") or not profile_on(profile)


def started_in_erpnext(doc):
	"""The saved bill already holds ERPNext points."""
	if not (doc.get("redeem_loyalty_points") and doc.get("loyalty_program")) or doc.is_new():
		return False
	row = frappe.db.get_value(doc.doctype, doc.name, ["redeem_loyalty_points", "loyalty_program"], as_dict=True)
	return bool(row and row.get("redeem_loyalty_points") and row.get("loyalty_program"))


def earning_system(doc):
	"""Which loyalty may award points for a bill: "off", "erpnext" or "external", or None when the bill is not from
	URY's point of sale and URY has no say. For other apps that award points; they read this and keep no copy of the
	setting. Errors are raised: a caller that cannot read the answer must not guess one.

	A submitted bill answers with what was written on it at submit (`SYSTEM_FIELD`), so a question asked later is
	answered with the settings of the bill's time. A bill outside URY's point of sale is URY's business only when
	ERPNext loyalty awards it, so that nobody else does too.
	"""
	# only on a submitted or cancelled bill: a draft made through the API can carry any value
	if doc.get("docstatus") and doc.get(SYSTEM_FIELD):
		return doc.get(SYSTEM_FIELD)
	profile = ury_till(doc)
	if not profile:
		if not doc.get("loyalty_program") or doc.get("is_consolidated"):
			return None
		settings = registry.get_settings()
		external = settings.get("enabled") and not registry.get_provider(settings).awards_through_erpnext()
		return None if external else "erpnext"
	# A bill that holds ERPNext points started there, whatever the setting says now. Another system's redemption
	# clears the program.
	if doc.get("redeem_loyalty_points") and doc.get("loyalty_program"):
		return "erpnext"
	settings = registry.get_settings()
	if not settings.get("enabled") or not profile_on(profile):
		return "off"
	return "erpnext" if registry.get_provider(settings).awards_through_erpnext() else "external"
