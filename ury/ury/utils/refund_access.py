"""Who may give money back: a return, or cancelling an order that was paid."""

import frappe
from frappe import _

from ury.ury.utils.branch_access import check_permitted_branches, is_administrator

DEFAULT_ROLES = {"URY Manager"}


def refund_roles(pos_profile):
	rows = frappe.get_cached_doc("POS Profile", pos_profile).get("role_allowed_to_refund")
	return {row.role for row in rows or []} or DEFAULT_ROLES


def check_refund_access(invoice):
	"""Only a role in the POS Profile's "Roles Allowed To Refund", in one of the user's branches. Empty: URY Manager.

	Administrator, which server jobs run as, and System Manager pass.
	"""
	if is_administrator():
		return
	branch = invoice.get("branch") or frappe.get_cached_doc("POS Profile", invoice.pos_profile).get("branch")
	if not branch:
		return  # Not a URY till.
	check_permitted_branches([branch])
	allowed = refund_roles(invoice.pos_profile)
	if not allowed & set(frappe.get_roles()):
		frappe.throw(
			_("You are not allowed to refund. Ask someone with one of these roles: {0}.").format(", ".join(sorted(allowed))),
			frappe.PermissionError,
		)
