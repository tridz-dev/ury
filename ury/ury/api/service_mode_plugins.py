"""Service mode plug-in points (T-SM18).

Adding a mode is a registry row plus one plug-in, with no core edits:

1. Lifecycles: a mode's ``lifecycle`` id resolves through the hook
   ``ury_service_mode_lifecycles`` ({id: dotted path}) to a state-machine table
   {"transitions": {state: [next, ...]}, "roles": {target: [role, ...]}}.
   An unregistered (or removed) lifecycle makes the mode count as disabled
   (SM_MODE_NOT_IMPLEMENTED).
2. ``required_fields`` are validated generically against ``mode_fields``, with
   per-location overrides (``overrides: {IN_STORE: {required_fields}}``);
   a missing value raises SM_FIELD_REQUIRED with ``details.field``.
3. Notification templates are keyed ``{event}.{code}``; a mode without its own
   template falls back to ``{event}``.
"""

import json
import re

import frappe
from frappe import _

from ury.ury.api import order_state

HOOK = "ury_service_mode_lifecycles"
TEMPLATE_HOOK = "ury_service_mode_notification_templates"
STAFF_ROLES = ("URY Manager", "URY Captain", "URY Cashier", "System Manager")
GUEST = "Guest"
PHONE_PATTERN = re.compile(r"^\+?[0-9][0-9 \-]{5,19}$")


class ServiceModePluginError(frappe.ValidationError):
	def __init__(self, code, message, details=None):
		self.code = code
		self.details = details or {}
		super().__init__(message)


# ---------------------------------------------------------------------------
# Core lifecycles (registered in ury/hooks.py)
# ---------------------------------------------------------------------------

def _table(lifecycle, guest_targets=("cancelled",)):
	graph = order_state.LIFECYCLES[lifecycle]
	transitions = {state: sorted(nxt) for state, nxt in graph.items()}
	targets = {t for nxt in graph.values() for t in nxt}
	roles = {t: list(STAFF_ROLES) + ([GUEST] if t in guest_targets else []) for t in targets}
	return {"id": lifecycle, "transitions": transitions, "roles": roles, "terminal": sorted(order_state.TERMINAL)}


def table_lifecycle():
	return _table(order_state.TABLE)


def collect_lifecycle():
	return _table(order_state.COLLECT)


def delivery_lifecycle():
	return _table(order_state.DELIVERY)


# ---------------------------------------------------------------------------
# Lifecycle registry
# ---------------------------------------------------------------------------

def _registrations():
	hooks = frappe.get_hooks(HOOK) or {}
	return hooks if isinstance(hooks, dict) else {}


def get_lifecycle(lifecycle_id):
	"""State-machine table of a lifecycle id, or None when it is not registered."""
	paths = _registrations().get(lifecycle_id)
	if not paths:
		return None
	path = paths[-1] if isinstance(paths, (list, tuple)) else paths
	try:
		target = frappe.get_attr(path)
	except Exception:
		return None
	table = target() if callable(target) else target
	if not isinstance(table, dict) or not isinstance(table.get("transitions"), dict):
		return None
	return table


def registered_lifecycles():
	return {lid for lid in _registrations() if get_lifecycle(lid)}


def can_transition(lifecycle_id, current, target, roles=None):
	"""True when ``current -> target`` exists in the lifecycle and, when ``roles``
	is given, one of them may make it."""
	table = get_lifecycle(lifecycle_id)
	if not table or target not in (table["transitions"].get(current) or ()):
		return False
	if roles is None:
		return True
	allowed = (table.get("roles") or {}).get(target)
	return allowed is None or bool(set(allowed) & set(roles))


def _mode_doc(mode):
	return frappe.get_cached_doc("URY Service Mode", mode) if isinstance(mode, str) else mode


def plugin_state(mode):
	"""None when the mode's plug-ins are registered, else SM_MODE_NOT_IMPLEMENTED."""
	from ury.ury.doctype.ury_service_mode.ury_service_mode import plugin_missing

	mode = _mode_doc(mode)
	if get_lifecycle(mode.lifecycle) is None or plugin_missing(mode):
		return "SM_MODE_NOT_IMPLEMENTED"
	return None


def effective_state(profile, code):
	"""Effective state of one mode on a branch profile, with a removed plug-in counted as disabled."""
	from ury.ury.doctype.ury_service_mode.ury_service_mode import get_effective_modes

	state = next((s for s in get_effective_modes(profile) if s["code"] == code), None)
	if state is None:
		return {"code": code, "enabled": False, "reason": "SM_MODE_UNKNOWN"}
	if state["enabled"] and plugin_state(code):
		state.update(enabled=False, reason="SM_MODE_NOT_IMPLEMENTED")
	return state


def ensure_mode_available(profile, code):
	"""Raise the mode's reason code unless it is enabled with its plug-ins registered."""
	state = effective_state(profile, code)
	if not state["enabled"]:
		raise ServiceModePluginError(
			state["reason"] or "SM_MODE_DISABLED",
			_("Service mode {0} is not available").format(code),
			{"mode": code},
		)
	return state


# ---------------------------------------------------------------------------
# required_fields
# ---------------------------------------------------------------------------

def _as(value, default):
	if value in (None, ""):
		return default
	return json.loads(value) if isinstance(value, str) else value


def required_fields_for(mode, location=None):
	mode = _mode_doc(mode)
	override = (_as(mode.overrides, {}) or {}).get(location) or {} if location else {}
	if "required_fields" in override:
		return override["required_fields"] or []
	return _as(mode.required_fields, [])


def _value_ok(kind, value):
	if value in (None, "") or (isinstance(value, (dict, list)) and not value):
		return False
	if kind == "phone":
		return isinstance(value, str) and bool(PHONE_PATTERN.match(value.strip()))
	if kind in ("string", "enum", "slot"):
		return isinstance(value, str) and bool(value.strip())
	if kind == "address":
		return isinstance(value, (str, dict))
	return True


def validate_mode_fields(mode, mode_fields, location=None):
	"""Check ``mode_fields`` against the mode's required_fields (location overrides applied).

	Returns the cleaned dict of known keys; raises SM_FIELD_REQUIRED on the first
	missing or malformed field (``details.field``)."""
	mode_fields = _as(mode_fields, {}) or {}
	clean = {}
	for spec in required_fields_for(mode, location):
		key, kind = spec.get("key"), spec.get("type")
		value = mode_fields.get(key)
		if value in (None, "") and spec.get("optional"):
			continue
		if not _value_ok(kind, value):
			raise ServiceModePluginError(
				"SM_FIELD_REQUIRED",
				_("{0} is required for this service mode").format(key),
				{"field": key},
			)
		if kind == "enum" and spec.get("values") and value not in spec["values"]:
			raise ServiceModePluginError(
				"SM_FIELD_REQUIRED", _("{0} has an invalid value").format(key), {"field": key}
			)
		clean[key] = value.strip() if isinstance(value, str) else value
	return clean


# ---------------------------------------------------------------------------
# Notification templates
# ---------------------------------------------------------------------------

def _template_exists(name):
	for registered in frappe.get_hooks(TEMPLATE_HOOK) or []:
		if registered == name:
			return True
	return bool(frappe.db.exists("Email Template", name))


def notification_template(event, code, exists=None):
	"""Template name for ``event`` in mode ``code``: ``{event}.{code}`` if it exists,
	else ``{event}`` if it exists, else None."""
	exists = exists or _template_exists
	for name in (f"{event}.{code}" if code else None, event):
		if name and exists(name):
			return name
	return None
