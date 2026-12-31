"""Who may give money back: a return, or cancelling an order that was paid."""

import frappe
from frappe import _

from ury.ury.utils.branch_access import is_administrator, may_use_branch

# Who may when the POS Profile names no role.
PAID_CANCEL_ROLES = frozenset(
	{"URY Manager", "Restaurant Manager", "Accounts Manager", "URY Admin", "System Manager", "Administrator"}
)


def refund_roles(pos_profile):
	rows = frappe.get_cached_doc("POS Profile", pos_profile).get("role_allowed_to_refund")
	return {row.role for row in rows or []} or PAID_CANCEL_ROLES


def _tills(invoice):
	"""(POS Profile, branch) the bill was made on, of the original too for a return: its maker can edit their copy."""
	names = [name for name in (invoice.get("name"), invoice.get("return_against")) if name]
	saved = [frappe.db.get_value("POS Invoice", name, ["pos_profile", "branch"], as_dict=True) for name in names]
	tills = {}
	for bill in [invoice, *saved]:
		if bill and bill.get("pos_profile"):
			branch = bill.get("branch") or frappe.get_cached_doc("POS Profile", bill.get("pos_profile")).get("branch")
			tills[bill.get("pos_profile"), branch] = True
	return list(tills)


def refund_refusal(invoice):
	"""Why the session user may not give the money of this bill back, or None.

	Allowed: a role in the POS Profile's "Roles Allowed To Refund", in one of the user's branches. Empty: the managers of
	PAID_CANCEL_ROLES. Administrator, which server jobs run as, and System Manager pass.
	"""
	if is_administrator():
		return None
	for pos_profile, branch in _tills(invoice):
		if not branch:
			continue  # Not a URY till.
		if not may_use_branch(branch):
			return _("You don't have access to this branch")
		allowed = refund_roles(pos_profile)
		if not allowed & set(frappe.get_roles()):
			return _("You are not allowed to refund or cancel a paid order. Ask someone with one of these roles: {0}.").format(
				", ".join(sorted(allowed))
			)
	return None


def check_refund_access(invoice):
	refusal = refund_refusal(invoice)
	if refusal:
		frappe.throw(refusal, frappe.PermissionError)
