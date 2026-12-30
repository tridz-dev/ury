"""Read-only kitchen (KOT) status for the items of a running order."""

import frappe
from frappe import _

from ury.ury_pos.api import getBranch

# Least-advanced first: an item split over several KOTs shows its slowest state.
_STATE_ORDER = ("QUEUED", "IN_PREPARATION", "READY", "SERVED")


@frappe.whitelist()
def get_order_kot_status(invoice):
	"""Return ``{"items": {item_code: state}, "kots": [{name, order_status}]}``.

	``state`` is one of QUEUED / IN_PREPARATION / READY / SERVED, taken from
	URY KOT Item Execution (a KOT item with no execution row is implicitly
	QUEUED; a KOT already marked Served is SERVED). Cancel-type KOTs are skipped.
	"""
	branch = frappe.db.get_value("POS Invoice", invoice, "branch")
	if branch is None and not frappe.db.exists("POS Invoice", invoice):
		frappe.throw(_("Order not found"), frappe.DoesNotExistError)
	if not frappe.has_permission("POS Invoice", "read", doc=invoice):
		frappe.throw(_("Not permitted to view this order"), frappe.PermissionError)

	try:
		user_branch = getBranch()
	except frappe.ValidationError:
		if frappe.session.user == "Administrator" or "System Manager" in frappe.get_roles():
			user_branch = None
		else:
			raise
	if user_branch and branch and branch != user_branch:
		frappe.throw(_("Not permitted to view orders outside your active branch"), frappe.PermissionError)

	return _invoice_kot_states(invoice)


def _invoice_kot_states(invoice):
	"""Item states and KOT list for ``invoice``. No permission checks: callers
	must already have established that the requester may see this invoice.

	KOTs of type Cancelled and Partially cancelled are dropped, so what a
	Partially cancelled KOT still lists is not reported either."""
	kots = frappe.get_all(
		"URY KOT",
		filters={"invoice": invoice, "type": ["not in", ("Cancelled", "Partially cancelled")]},
		fields=["name", "order_status"],
		order_by="creation asc",
	)
	names = [kot.name for kot in kots]
	rows, states = {}, {}
	if names:
		for row in frappe.get_all(
			"URY KOT Items", filters={"parent": ["in", names]}, fields=["name", "item", "parent"]
		):
			rows.setdefault(row.parent, []).append(row)
		for r in frappe.get_all(
			"URY KOT Item Execution", filters={"kot": ["in", names]}, fields=["kot", "kot_item", "state"]
		):
			states[(r.kot, r.kot_item)] = r.state

	items = {}
	for kot in kots:
		served = kot.order_status == "Served"
		for row in rows.get(kot.name, []):
			state = "SERVED" if served else states.get((kot.name, row.name), "QUEUED")
			prev = items.get(row.item)
			if prev is None or _STATE_ORDER.index(state) < _STATE_ORDER.index(prev):
				items[row.item] = state
	return {"items": items, "kots": [dict(k) for k in kots]}


@frappe.whitelist(allow_guest=True)
def get_customer_order_status(session):
	"""Kitchen progress of the invoice of the caller's own ordering session.

	Guest counterpart of ``get_order_kot_status``, which stays staff-only. The
	invoice is never an argument: it is the one the server stored on the
	session behind the session token, so another customer's order cannot be
	asked for. Read-only.

	Returns ``{"invoice", "stage", "items"}``. ``items`` maps item code to
	QUEUED / IN_PREPARATION / READY / SERVED (see ``get_order_kot_status``);
	``stage`` is the least advanced of them, or None while the session has no
	order.
	"""
	from ury.ury.api.self_ordering import _resolve_session

	session = _resolve_session(session, read_only=True)
	if not session.invoice:
		return {"invoice": None, "stage": None, "items": {}}

	items = _invoice_kot_states(session.invoice)["items"]
	stage = min(items.values(), key=_STATE_ORDER.index) if items else "QUEUED"
	return {"invoice": session.invoice, "stage": stage, "items": items}
