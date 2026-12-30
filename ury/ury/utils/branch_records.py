"""Keep reservations and service requests to the staff of their branch, on every route.

`permission_query_conditions` covers lists and reports, `has_permission` single
documents. A service request has no branch of its own: its table gives it.
URY Admin covers all branches.
"""

import frappe

from ury.ury.utils.branch_access import get_permitted_branches


def _branch_limit(user):
	"""The branches the user is limited to, or None for no limit."""
	user = user or frappe.session.user
	if user == "Administrator" or "URY Admin" in frappe.get_roles(user):
		return None
	return get_permitted_branches(user)


def _in_list(branches):
	return ", ".join(frappe.db.escape(branch) for branch in branches)


def reservation_conditions(user=None, doctype=None):
	branches = _branch_limit(user)
	if branches is None:
		return ""
	if not branches:
		return "1=0"
	return f"`tabURY Table Reservation`.`branch` in ({_in_list(branches)})"


def service_request_conditions(user=None, doctype=None):
	branches = _branch_limit(user)
	if branches is None:
		return ""
	if not branches:
		return "1=0"
	return (
		"`tabURY Service Request`.`table` in "
		f"(select name from `tabURY Table` where branch in ({_in_list(branches)}))"
	)


def _table_branch(table):
	return table and frappe.db.get_value("URY Table", table, "branch")


def _allowed(user, doc, branch_of):
	branches = _branch_limit(user)
	if branches is None:
		return True
	# The stored row too: a save must not take over another branch's record by moving it.
	stored = doc.name and frappe.db.get_value(doc.doctype, doc.name, "*", as_dict=True)
	return all(branch_of(row) in branches for row in (doc, stored) if row)


def has_reservation_permission(doc, ptype=None, user=None, debug=False):
	# A new row may have no branch yet; the controller takes it from the table.
	return _allowed(user, doc, lambda row: row.get("branch") or _table_branch(row.get("reserved_table")))


def has_service_request_permission(doc, ptype=None, user=None, debug=False):
	return _allowed(user, doc, lambda row: _table_branch(row.get("table")))
