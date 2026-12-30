"""Delivery dispatch for DELIVERY orders: a staff action to advance the order and a
pluggable DeliveryProvider (same idea as the payment wrapper).

Staff move a DELIVERY order along the ``sm.delivery.v1`` main path
(placed -> accepted -> preparing -> ready -> out_for_delivery -> delivered -> closed)
or cancel it while the lifecycle allows. Each step is checked against the
service-mode plug-in registry (roles included), handed to the active provider,
and recorded in the invoice ``custom_mode_fields`` JSON:

    {"fulfilment_state": "out_for_delivery",
     "dispatch": {"provider": "in_house", "rider": "Ali", "rider_phone": "...",
                  "reference": null, "history": [{"state": ..., "at": ..., "by": ...}]}}

``order_state.derive_state`` reads ``fulfilment_state``; the glue's order.status /
order.events read the same JSON, so guests see the new state on the next poll.

Providers
---------
A provider subclasses ``DeliveryProvider``. The built-in ``in_house`` provider
records a rider typed by staff. Apps add providers through the
``ury_delivery_providers`` hook ({code: "dotted.path.Class"}). Which provider an
order uses is configuration: ``ury_delivery_provider`` in site config, else
``in_house``; an order keeps the provider it was assigned with.
"""

import json

import frappe
from frappe import _
from frappe.utils import now_datetime

from ury.ury.api import order_state, service_mode_plugins

LIFECYCLE = order_state.DELIVERY
MODE_FIELDS = "custom_mode_fields"
STATE_FIELD = "fulfilment_state"
DEFAULT_PROVIDER = "in_house"
PROVIDER_CONFIG_KEY = "ury_delivery_provider"
PROVIDER_HOOK = "ury_delivery_providers"
REALTIME_EVENT = "ury_order_status"
CANCELLED = "cancelled"


class DeliveryError(frappe.ValidationError):
	pass


def _throw(code, message):
	from ury.ury.api.self_ordering import ury_error_class

	frappe.throw(message, ury_error_class(code, DeliveryError))


# ---------------------------------------------------------------------------
# Providers
# ---------------------------------------------------------------------------

class DeliveryProvider:
	"""Interface every delivery provider implements.

	``on_transition`` runs before a state is written; it may refuse (raise) or
	return extra dispatch keys to store (rider, reference, tracking_url, ...).
	"""

	code = None
	label = None
	# State at which a rider must be known; None when the provider assigns one itself.
	rider_required_at = None

	def __init__(self, config=None):
		self.config = config or {}

	def on_transition(self, invoice, dispatch, target, **details):
		raise NotImplementedError

	def describe(self):
		return {"code": self.code, "label": self.label, "rider_required_at": self.rider_required_at}


class InHouseProvider(DeliveryProvider):
	"""Own riders: staff type the rider's name (and phone) when handing the order over."""

	code = "in_house"
	label = "In-house rider"
	rider_required_at = "out_for_delivery"

	def on_transition(self, invoice, dispatch, target, rider=None, rider_phone=None, **details):
		out = {}
		if rider:
			out["rider"] = str(rider).strip()[:140]
		if rider_phone:
			out["rider_phone"] = str(rider_phone).strip()[:32]
		if target == self.rider_required_at and not (out.get("rider") or dispatch.get("rider")):
			_throw("DELIVERY_RIDER_REQUIRED", _("Assign a rider before the order goes out for delivery"))
		return out


BUILTIN_PROVIDERS = {InHouseProvider.code: InHouseProvider}


def provider_classes():
	classes = dict(BUILTIN_PROVIDERS)
	# frappe.get_hooks merges dict hooks into {code: [path, ...]}; the last app wins.
	for code, paths in (frappe.get_hooks(PROVIDER_HOOK) or {}).items():
		path = paths[-1] if isinstance(paths, list) else paths
		classes[code] = frappe.get_attr(path)
	return classes


def configured_provider_code():
	return (frappe.conf.get(PROVIDER_CONFIG_KEY) or DEFAULT_PROVIDER).strip()


def get_provider(code=None):
	code = code or configured_provider_code()
	cls = provider_classes().get(code)
	if not cls:
		_throw("DELIVERY_PROVIDER_UNKNOWN", _("Unknown delivery provider {0}").format(code))
	return cls(config=(frappe.conf.get("ury_delivery_provider_config") or {}).get(code))


# ---------------------------------------------------------------------------
# Invoice state
# ---------------------------------------------------------------------------

def _has_field(fieldname):
	return frappe.get_meta("POS Invoice").has_field(fieldname)


def mode_fields(invoice):
	raw = frappe.db.get_value("POS Invoice", invoice, MODE_FIELDS) if _has_field(MODE_FIELDS) else None
	if isinstance(raw, dict):
		return dict(raw)
	try:
		value = json.loads(raw) if raw else {}
	except (TypeError, ValueError):
		value = {}
	return value if isinstance(value, dict) else {}


def _is_delivery(invoice):
	values = frappe.db.get_value("POS Invoice", invoice, ["order_type"], as_dict=True)
	if not values:
		_throw("NOT_FOUND", _("Order {0} not found").format(invoice))
	mode = frappe.db.get_value("POS Invoice", invoice, "custom_service_mode") if _has_field("custom_service_mode") else None
	return order_state.lifecycle_for(mode, values.order_type) == LIFECYCLE


def current_state(invoice):
	return order_state.order_state(invoice, LIFECYCLE)["state"]


def next_state(state):
	path = order_state.MAIN_PATH[LIFECYCLE]
	if state in path and path.index(state) + 1 < len(path):
		nxt = path[path.index(state) + 1]
		return nxt if order_state.can_transition(LIFECYCLE, state, nxt) else None
	return None


def _write(invoice, fields):
	if _has_field(STATE_FIELD):
		frappe.db.set_value("POS Invoice", invoice, STATE_FIELD, fields["fulfilment_state"], update_modified=False)
	frappe.db.set_value("POS Invoice", invoice, MODE_FIELDS, json.dumps(fields), update_modified=False)


def _lock(invoice):
	frappe.db.get_value("POS Invoice", invoice, "name", for_update=True)


def delivery_view(invoice):
	"""State, allowed next step and dispatch details of a DELIVERY order (staff view)."""
	state = current_state(invoice)
	dispatch = mode_fields(invoice).get("dispatch") or {}
	return {"invoice": invoice, "state": state, "next": next_state(state),
		"can_cancel": order_state.can_transition(LIFECYCLE, state, CANCELLED),
		"provider": dispatch.get("provider") or configured_provider_code(),
		"dispatch": dispatch}


@frappe.whitelist(methods=["GET"])
def get_delivery_status(invoice):
	frappe.has_permission("POS Invoice", "read", invoice, throw=True)
	return delivery_view(invoice)


@frappe.whitelist(methods=["POST"])
def advance_delivery_order(invoice, target=None, rider=None, rider_phone=None, note=None):
	"""Move a DELIVERY order to ``target`` (default: the next main-path state)."""
	frappe.has_permission("POS Invoice", "write", invoice, throw=True)
	if not _has_field(MODE_FIELDS):
		_throw("SM_MODE_UNKNOWN", _("Service mode fields are not installed on this site"))
	if not _is_delivery(invoice):
		_throw("SM_BAD_STATE", _("Order {0} is not a delivery order").format(invoice))
	_lock(invoice)
	state = current_state(invoice)
	target = (target or next_state(state) or "").strip().lower()
	if target and target == state:
		# A replayed request that names the state the order is already in is a no-op.
		return delivery_view(invoice)
	roles = frappe.get_roles()
	if not target or not service_mode_plugins.can_transition(LIFECYCLE, state, target, roles):
		_throw("SM_BAD_STATE", _("Order is {0}; it cannot move to {1}").format(state, target or "-"))
	fields = mode_fields(invoice)
	dispatch = dict(fields.get("dispatch") or {})
	provider = get_provider(dispatch.get("provider"))
	dispatch.update(provider.on_transition(invoice, dispatch, target, rider=rider, rider_phone=rider_phone, note=note) or {})
	dispatch["provider"] = provider.code
	entry = {"state": target, "at": str(now_datetime()), "by": frappe.session.user}
	if note:
		entry["note"] = str(note)[:140]
	dispatch["history"] = list(dispatch.get("history") or []) + [entry]
	fields.update(fulfilment_state=target, dispatch=dispatch)
	_write(invoice, fields)
	view = delivery_view(invoice)
	frappe.publish_realtime(REALTIME_EVENT, {"invoice": invoice, "state": view["state"],
		"version": len(dispatch["history"])}, doctype="POS Invoice", docname=invoice, after_commit=True)
	return view
