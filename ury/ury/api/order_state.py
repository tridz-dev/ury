"""Order state machine per service-mode lifecycle.

The guest-facing order state is derived, never stored: it is rolled up from
the POS Invoice (docstatus, invoice_printed), its KOTs (URY KOT order_status
plus URY KOT Item Execution states) and an optional fulfilment state set by
staff/rider flows (called, collected, out_for_delivery, ...).

Three lifecycles (ORDERING_SERVICE_MODES.md section 4):
- sm.table.v1: TABLE, runs in rounds (one KOT = one round), ready -> served.
- sm.collect.v1: COUNTER and PICKUP, ready -> called -> collected.
- sm.delivery.v1: DELIVERY, ready -> out_for_delivery -> delivered.

``order_status_extras(session, result)`` is the function to register under the
``get_order_status`` call-site hook; it returns ``state``, ``lifecycle``,
``order_number``, ``eta_seconds`` and ``rounds`` to merge into the response.
"""

import json

import frappe
from frappe.utils import get_datetime, now_datetime

from ury.ury.api.ury_kot_remaining_quantity import get_reduced_quantities

TABLE, COLLECT, DELIVERY = "sm.table.v1", "sm.collect.v1", "sm.delivery.v1"

_COMMON = {
	"placed": {"accepted", "rejected", "cancelled"},
	"accepted": {"preparing", "cancelled"},
	"preparing": {"ready"},
	"cancelled": {"refunded"},
}

LIFECYCLES = {
	TABLE: {**_COMMON, "ready": {"served"}, "served": {"closed"}},
	COLLECT: {
		**_COMMON,
		"ready": {"called"},
		"called": {"collected", "no_show"},
		"collected": {"closed"},
	},
	DELIVERY: {
		**_COMMON,
		"ready": {"out_for_delivery"},
		"out_for_delivery": {"delivered", "delivery_failed"},
		"delivered": {"closed"},
	},
}

# Forward path staff walk with "advance"; side exits (cancel, failed, no_show) are not on it.
MAIN_PATH = {
	TABLE: ("placed", "accepted", "preparing", "ready", "served", "closed"),
	COLLECT: ("placed", "accepted", "preparing", "ready", "called", "collected", "closed"),
	DELIVERY: ("placed", "accepted", "preparing", "ready", "out_for_delivery", "delivered", "closed"),
}
EARLY = ("placed", "accepted", "preparing", "ready")

TERMINAL = {"closed", "rejected", "no_show", "delivery_failed", "refunded"}

MODE_LIFECYCLE = {"TABLE": TABLE, "COUNTER": COLLECT, "PICKUP": COLLECT, "DELIVERY": DELIVERY}
ORDER_TYPE_LIFECYCLE = {"Dine In": TABLE, "Take Away": COLLECT, "Delivery": DELIVERY}

# Kitchen item states (URY KOT Item Execution), least advanced first.
KITCHEN_ORDER = ("QUEUED", "IN_PREPARATION", "READY", "SERVED")

DEFAULT_PREP_SECONDS = 900


def states(lifecycle):
	"""Every state a lifecycle can reach."""
	graph = LIFECYCLES[lifecycle]
	return set(graph) | {s for nxt in graph.values() for s in nxt}


def can_transition(lifecycle, current, target):
	return target in LIFECYCLES[lifecycle].get(current, set())


def lifecycle_for(service_mode=None, order_type=None):
	"""Lifecycle code of a service mode, falling back to the POS order type."""
	return MODE_LIFECYCLE.get(service_mode) or ORDER_TYPE_LIFECYCLE.get(order_type) or TABLE


def kot_rollup(item_states):
	"""Roll kitchen item states up to an order state.

	No items -> None (no KOT yet). All SERVED -> served; all READY or SERVED ->
	ready; any item started or done -> preparing; all QUEUED -> accepted.
	"""
	item_states = [s or "QUEUED" for s in item_states]
	if not item_states:
		return None
	if all(s == "SERVED" for s in item_states):
		return "served"
	if all(s in ("READY", "SERVED") for s in item_states):
		return "ready"
	if any(s != "QUEUED" for s in item_states):
		return "preparing"
	return "accepted"


def derive_state(lifecycle, docstatus=0, item_states=(), fulfilment_state=None):
	"""Current order state for one lifecycle.

	``fulfilment_state`` (set by staff/rider flows) wins when it is a state of
	this lifecycle; otherwise the invoice and the KOT roll-up decide. An early
	fulfilment state (accepted, preparing, ready: a staff "advance" ahead of the
	kitchen screen) wins only while the kitchen roll-up is behind it.
	"""
	valid = states(lifecycle)
	if docstatus == 2:
		return "refunded" if fulfilment_state == "refunded" else "cancelled"
	if fulfilment_state in valid and fulfilment_state not in EARLY:
		return fulfilment_state
	if docstatus == 1:
		return "closed"
	derived = _kitchen_state(lifecycle, item_states)
	if fulfilment_state in EARLY and fulfilment_state in valid:
		path = MAIN_PATH[lifecycle]
		if derived in path and path.index(fulfilment_state) > path.index(derived):
			return _after_ready(lifecycle) if fulfilment_state == "ready" else fulfilment_state
	return derived


def _kitchen_state(lifecycle, item_states):
	kitchen = kot_rollup(list(item_states))
	if kitchen is None:
		return "placed"
	if kitchen == "served":
		# Served is a TABLE state; collect/delivery orders stay ready until handed over.
		return "served" if lifecycle == TABLE else _after_ready(lifecycle)
	if kitchen == "ready":
		return _after_ready(lifecycle)
	return kitchen


def _after_ready(lifecycle):
	# COUNTER/PICKUP orders are called automatically once ready.
	return "called" if lifecycle == COLLECT else "ready"


def eta_seconds(state, first_kot_at=None, prep_seconds=DEFAULT_PREP_SECONDS, now=None):
	"""Seconds until ready: full prep time before the kitchen starts, the rest of
	it while preparing, 0 once ready or later, None when the order is over."""
	if state in TERMINAL or state == "cancelled":
		return None
	if state in ("placed", "accepted") and not first_kot_at:
		return prep_seconds
	if state in ("placed", "accepted", "preparing"):
		elapsed = ((now or now_datetime()) - get_datetime(first_kot_at)).total_seconds()
		return max(0, int(prep_seconds - elapsed))
	return 0


# ---------------------------------------------------------------------------
# DB readers
# ---------------------------------------------------------------------------

COLLECT_KOT_TYPES = ("New Order", "Order Modified")


def _collect_item_states(invoice):
	"""Kitchen states of the dishes of a COUNTER/PICKUP order, by the rule guest apps use for "ready" (urysquare order._tickets_done):
	a dish staff took off no longer counts, unless its ticket was served, and a ticket held for payment is not started."""
	kots = frappe.get_all(
		"URY KOT",
		filters={"invoice": invoice, "docstatus": 1, "type": ["in", COLLECT_KOT_TYPES]},
		fields=["name", "order_status"],
	)
	open_kots = [k.name for k in kots if k.order_status != "Served"]
	dishes, executed, left = {}, {}, {}
	if open_kots:
		for row in frappe.get_all(
			"URY KOT Items", filters={"parent": ["in", open_kots], "parenttype": "URY KOT"}, fields=["name", "parent"]
		):
			dishes.setdefault(row.parent, []).append(row.name)
		executed = {
			r.kot_item: r.state
			for r in frappe.get_all("URY KOT Item Execution", filters={"kot": ["in", open_kots]}, fields=["kot_item", "state"])
		}
		if any(executed.get(dish) not in ("READY", "SERVED") for rows in dishes.values() for dish in rows):
			left = get_reduced_quantities([invoice])
	item_states = []
	for kot in kots:
		if kot.order_status == "Served":
			item_states.append("SERVED")
		elif kot.name not in dishes:
			item_states.append("QUEUED")
		else:
			held = kot.order_status == "Awaiting Payment"
			item_states += [
				"QUEUED" if held else executed.get(dish, "QUEUED") for dish in dishes[kot.name] if left.get(dish, 1) > 0
			]
	return item_states


def _kot_rounds(invoice):
	"""One round per live KOT (cancel-type KOTs dropped), oldest first."""
	kots = frappe.get_all(
		"URY KOT",
		filters={"invoice": invoice, "docstatus": ["!=", 2], "type": ["not in", ("Cancelled", "Partially cancelled")]},
		fields=["name", "order_status", "order_no", "creation"],
		order_by="creation asc",
	)
	rounds = []
	for idx, kot in enumerate(kots, start=1):
		rows = frappe.get_all("URY KOT Items", filters={"parent": kot.name}, fields=["name"])
		executed = {
			r.kot_item: r.state
			for r in frappe.get_all("URY KOT Item Execution", filters={"kot": kot.name}, fields=["kot_item", "state"])
		}
		served = kot.order_status == "Served"
		item_states = ["SERVED" if served else executed.get(r.name, "QUEUED") for r in rows]
		rounds.append({
			"round": idx,
			"kot": kot.name,
			"order_no": kot.order_no,
			"placed_at": str(kot.creation),
			"item_states": item_states,
			"state": kot_rollup(item_states) or "accepted",
		})
	return rounds


def _field(doctype, name, fieldname):
	if not frappe.get_meta(doctype).has_field(fieldname):
		return None
	return frappe.db.get_value(doctype, name, fieldname)


def _mode_fields_state(invoice):
	"""Fallback when the site has no ``fulfilment_state`` field: collect_order
	writes the state into the ``custom_mode_fields`` JSON instead."""
	raw = _field("POS Invoice", invoice, "custom_mode_fields")
	if isinstance(raw, str):
		try:
			raw = json.loads(raw) if raw else None
		except ValueError:
			raw = None
	return raw.get("fulfilment_state") if isinstance(raw, dict) else None


def _session_lifecycle(session):
	mode = getattr(session, "service_mode", None)
	if not mode and session.invoice:
		mode = _field("POS Invoice", session.invoice, "service_mode") or _field(
			"POS Invoice", session.invoice, "custom_service_mode"
		)
	return lifecycle_for(mode, getattr(session, "order_type", None))


def order_state(invoice, lifecycle):
	"""State, order number, eta and rounds of ``invoice`` for ``lifecycle``."""
	inv = frappe.db.get_value("POS Invoice", invoice, ["docstatus"], as_dict=True) or frappe._dict(docstatus=0)
	rounds = _kot_rounds(invoice)
	if lifecycle == COLLECT:
		item_states = _collect_item_states(invoice)
	else:
		item_states = [s for r in rounds for s in r["item_states"]]
	fulfilment = _field("POS Invoice", invoice, "fulfilment_state") or _mode_fields_state(invoice)
	state = derive_state(lifecycle, inv.docstatus, item_states, fulfilment)
	order_number = _field("POS Invoice", invoice, "custom_ury_order_number") or next(
		(r["order_no"] for r in rounds if r["order_no"]), None
	)
	first_kot_at = rounds[0]["placed_at"] if rounds else None
	return {
		"state": state,
		"lifecycle": lifecycle,
		"order_number": order_number,
		"eta_seconds": eta_seconds(state, first_kot_at),
		"rounds": [{k: v for k, v in r.items() if k != "item_states"} for r in rounds] if lifecycle == TABLE else [],
	}


def order_status_extras(session, result=None):
	"""Hook for the ``get_order_status`` call site: extra keys for the response."""
	if not session.invoice:
		return {"state": None, "lifecycle": _session_lifecycle(session), "order_number": None,
			"eta_seconds": None, "rounds": []}
	return order_state(session.invoice, _session_lifecycle(session))
