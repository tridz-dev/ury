"""Which branches the user may see: those that list them, narrowed by their Branch User Permissions."""

import frappe
from frappe import _
from frappe.core.doctype.user_permission.user_permission import get_permitted_documents


def is_administrator():
	return frappe.session.user == "Administrator" or "System Manager" in frappe.get_roles()


def get_permitted_branches():
	"""Return the user's branches, or None when they are not limited to any."""
	permitted = get_permitted_documents("Branch")
	if is_administrator():
		return permitted or None

	listed = frappe.get_all(
		"URY User", filters={"user": frappe.session.user, "parenttype": "Branch"}, pluck="parent", distinct=True
	)
	return [branch for branch in listed if not permitted or branch in permitted]


def check_permitted_branches(branches):
	permitted = get_permitted_branches()
	if permitted is not None and not set(branches) <= set(permitted):
		frappe.throw(_("You don't have access to this branch"), frappe.PermissionError)


def get_branch_scope(branch=None):
	"""Return the branches to report on: the given one, or all the user may see (None = no limit)."""
	frappe.has_permission("POS Invoice", "read", throw=True)

	permitted = get_permitted_branches()
	if permitted is not None and not (branch in permitted if branch else permitted):
		frappe.throw(_("You don't have access to this branch"), frappe.PermissionError)
	return [branch] if branch else permitted


def check_branch_access(branch):
	if get_branch_scope(branch) is not None and not branch:
		frappe.throw(_("Select a branch"))


def check_closing_access(doc):
	"""A shift is closed in one of the user's branches, under its own cashier, by that cashier or a URY Manager.

	Administrator (the day rollover) and System Manager may close any shift, but not under another name: the closing
	takes the bills of its `user`, so the cashier's would be left out.
	"""
	opening = frappe.db.get_value("POS Opening Entry", doc.pos_opening_entry, ["user", "pos_profile"], as_dict=True)
	opening = opening or frappe._dict()
	profiles = {doc.pos_profile, opening.pos_profile} - {None, ""}
	branches = {frappe.db.get_value("POS Profile", name, "branch") for name in profiles} - {None, ""}
	if not branches:
		return  # A POS Profile without a branch is not a URY till.

	check_permitted_branches(branches)
	if doc.user != opening.user:
		frappe.throw(_("This shift was opened by {0}. Close it for that cashier, not for {1}.").format(opening.user, doc.user))
	if opening.user != frappe.session.user and not is_administrator() and "URY Manager" not in frappe.get_roles():
		frappe.throw(_("Only {0} or a manager can close this shift.").format(opening.user), frappe.PermissionError)
