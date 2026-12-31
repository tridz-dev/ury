"""Who may give money back: a return, or cancelling an order that was paid."""

import frappe
from frappe import _

from ury.ury.utils.branch_access import check_permitted_branches, is_administrator

DEFAULT_ROLES = {"URY Manager"}


def refund_roles(pos_profile):
	rows = frappe.get_cached_doc("POS Profile", pos_profile).get("role_allowed_to_refund")
	return {row.role for row in rows or []} or DEFAULT_ROLES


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


def check_refund_access(invoice):
	"""Only a role in the POS Profile's "Roles Allowed To Refund", in one of the user's branches. Empty: URY Manager.

	Administrator, which server jobs run as, and System Manager pass.
	"""
	if is_administrator():
		return
	for pos_profile, branch in _tills(invoice):
		if not branch:
			continue  # Not a URY till.
		check_permitted_branches([branch])
		allowed = refund_roles(pos_profile)
		if not allowed & set(frappe.get_roles()):
			frappe.throw(
				_("You are not allowed to refund or cancel a paid order. Ask someone with one of these roles: {0}.").format(
					", ".join(sorted(allowed))
				),
				frappe.PermissionError,
			)
