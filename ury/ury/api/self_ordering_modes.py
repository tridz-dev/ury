# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# For license information, please see license.txt

"""Service modes on ordering sessions and POS Invoices.

The `URY Service Mode` registry is the source of truth: a mode code maps to
its ERPNext order type, packaging and KOT take-away flag here, never through a
hard-coded list. Location and proof come from the session's source (server
side), never from the client.

Error codes: SM_MODE_UNKNOWN, SM_MODE_DISABLED, SM_MODE_NOT_IMPLEMENTED,
SM_FIELD_REQUIRED (payload carries `field`), SM_LOCATION_UNPROVEN.
"""

import json

import frappe
from frappe import _

from ury.ury.doctype.ury_order.ury_order import plain_when_busy
from ury.ury.doctype.ury_service_mode.ury_service_mode import (
	PACKAGING_BY_GROUP,
	_as_list,
	get_effective_modes,
)

MODE_DOCTYPE = "URY Service Mode"

# Session source -> (location, proof). The branch QR is the entrance code:
# it proves the guest is in the store, so COUNTER is allowed and
# PICKUP gets location IN_STORE. Its stored source is still "QR Pickup"
# until the session doctype option is renamed; guests and staff see the
# label "QR Branch" (SOURCE_LABELS).
ENTRANCE_SOURCES = ("QR Branch", "QR Pickup")
SOURCE_CONTEXT = {
	"QR Table": ("AT_TABLE", "TABLE_QR"),
	"Table Tablet": ("AT_TABLE", "TABLE_DEVICE"),
	"Kiosk": ("IN_STORE", "KIOSK"),
	**{source: ("IN_STORE", "ENTRANCE_CODE") for source in ENTRANCE_SOURCES},
	"Web": ("AWAY", "NONE"),
}
# Contract spelling of the session source.
SOURCE_CODES = {
	"QR Table": "QR_TABLE",
	"Table Tablet": "TABLE_TABLET",
	"Kiosk": "KIOSK",
	**{source: "ENTRANCE_CODE" for source in ENTRANCE_SOURCES},
	"Web": "WEB",
}
SOURCE_LABELS = {source: "QR Branch" for source in ENTRANCE_SOURCES}
# Modes an in-store context without a table offers: Eat here / Take away.
IN_STORE_CHOICES = (("COUNTER", "Eat here"), ("PICKUP", "Take away"))
TIMINGS = ("ASAP", "SCHEDULED")

# POS Invoice custom fields stamped from the session (the existing
# custom_order_source carries the source).
POS_INVOICE_FIELDS = [
	{"fieldname": "custom_service_mode", "fieldtype": "Link", "options": MODE_DOCTYPE, "label": "Service Mode",
	 "insert_after": "order_type", "read_only": 1},
	{"fieldname": "custom_service_location", "fieldtype": "Select", "options": "\nAT_TABLE\nIN_STORE\nAWAY",
	 "label": "Service Location", "insert_after": "custom_service_mode", "read_only": 1},
	{"fieldname": "custom_service_timing", "fieldtype": "Select", "options": "\nASAP\nSCHEDULED",
	 "label": "Service Timing", "insert_after": "custom_service_location", "read_only": 1},
	{"fieldname": "custom_mode_fields", "fieldtype": "JSON", "label": "Mode Fields",
	 "insert_after": "custom_service_timing", "read_only": 1},
]


def _throw(code, message, /, **payload):
	from ury.ury.api.self_ordering import ury_error_class

	if payload:
		frappe.local.response["error_payload"] = payload
	frappe.throw(message, ury_error_class(code, frappe.ValidationError))


def registry_active():
	"""False on a site whose catalogue is not seeded yet: callers then keep
	the order-type-only behaviour."""
	return bool(frappe.db.table_exists(MODE_DOCTYPE) and frappe.db.count(MODE_DOCTYPE))


def get_mode(code):
	code = (code or "").strip().upper()
	if not code or not frappe.db.exists(MODE_DOCTYPE, code):
		_throw("SM_MODE_UNKNOWN", _("Unknown service mode {0}").format(code or "-"))
	return frappe.get_cached_doc(MODE_DOCTYPE, code)


def source_context(source):
	"""(location, proof) a session source establishes."""
	return SOURCE_CONTEXT.get(source, ("AWAY", "NONE"))


def source_label(source):
	"""Display label of a session source ("QR Pickup" -> "QR Branch")."""
	return SOURCE_LABELS.get(source, source)


def has_in_store_proof(source):
	"""True when the source proves the guest is in the store (entrance code,
	kiosk)."""
	return source_context(source)[0] == "IN_STORE"


def in_store_choices(profile, source):
	"""The Eat here / Take away choice for an in-store source: the enabled
	modes among COUNTER and PICKUP, each with its mapping at IN_STORE. Empty
	when the source carries no in-store proof."""
	if not has_in_store_proof(source):
		return []
	enabled = {s["code"] for s in get_effective_modes(profile) if s["enabled"]}
	return [
		{"label": label, **service_mode_to_order_type(code, "IN_STORE")}
		for code, label in IN_STORE_CHOICES
		if code in enabled
	]


def _effective(profile, code):
	"""Effective state of one mode, a mode whose plug-in is missing counted as disabled."""
	from ury.ury.api.service_mode_plugins import effective_state

	state = effective_state(profile, code)
	return None if state.get("reason") == "SM_MODE_UNKNOWN" and not state.get("enabled") else state


def check_session_mode(profile, session):
	"""Re-check an open session's mode against the registry (it may have been disabled since)."""
	if session.get("service_mode") and registry_active():
		check_mode_enabled(profile, session.service_mode)


# Service modes govern staff orders only on an enabled profile that asks for it.
STAFF_GATE = {"enabled": 1, "enforce_service_modes_for_staff": 1}


def staff_gate_profile(doc):
	"""Profile whose service modes bind staff on a POS Invoice: its session's, else
	its branch's. None when there is none, or it does not gate staff orders."""
	name = frappe.db.get_value("URY Ordering Session", {"invoice": doc.name}, "ordering_profile") if doc.get("name") else None
	if not name and not doc.get("branch"):
		return None
	of_order = {"name": name} if name else {"branch": doc.branch}
	return frappe.db.get_value("URY Self Ordering Profile", {**of_order, **STAFF_GATE}, "name")


def check_mode_enabled(profile, code):
	state = _effective(profile, code)
	if state is None:
		_throw("SM_MODE_UNKNOWN", _("Unknown service mode {0}").format(code))
	if not state["enabled"]:
		_throw(state["reason"] or "SM_MODE_DISABLED", _("{0} ordering is not enabled").format(code))
	return state


# Staff POS location: a table order is served at the table, any other
# in-store order at the counter, a delivery away.
def _staff_location(order_type, table):
	if table:
		return "AT_TABLE"
	return "AWAY" if order_type == "Delivery" else "IN_STORE"


def staff_order_modes(profile, order_type, table=None):
	"""Effective states of the registry modes a staff POS order of `order_type`
	maps to at its location. Empty when the registry governs no mode for that
	order type (e.g. Aggregators): such an order is not gated."""
	location = _staff_location(order_type, table)
	codes = [s["code"] for s in get_effective_modes(profile) if s["order_type"] == order_type]
	# _effective also counts a mode whose plug-in is missing as disabled.
	states = [state for state in (_effective(profile, code) for code in codes) if state]
	at_location = [
		s for s in states
		if location in _as_list(frappe.get_cached_doc(MODE_DOCTYPE, s["code"]).allowed_locations)
	]
	return at_location or states


def check_staff_order_mode(branch, order_type, table=None, override_reason=None):
	"""Gate a staff POS order (sync_order) by the registry. Only an enabled
	profile with `enforce_service_modes_for_staff` ticked gates staff orders.

	Refused (SM_MODE_DISABLED) when the branch's profile has every mode for the
	order type disabled, unless the user holds the profile's
	`staff_mode_override_role` and gives `override_reason`. Returns the override
	record to log on the order, or None when no override was used."""
	if not (order_type and branch and registry_active()):
		return None
	profile = frappe.db.get_value("URY Self Ordering Profile", {"branch": branch, **STAFF_GATE}, "name")
	if not profile:
		return None
	states = staff_order_modes(profile, order_type, table)
	if not states or any(s["enabled"] for s in states):
		return None
	codes = ", ".join(s["code"] for s in states)
	role = frappe.db.get_value("URY Self Ordering Profile", profile, "staff_mode_override_role")
	reason = (override_reason or "").strip()
	if role and role in frappe.get_roles() and reason:
		return frappe._dict(profile=profile, order_type=order_type, modes=codes, role=role, reason=reason)
	error_code = states[0]["reason"] or "SM_MODE_DISABLED"
	# The POS reads `code` and `can_override` to offer the override-reason
	# prompt only to a user holding the configured role.
	_throw(error_code,
		_("{0} orders are not enabled for this branch ({1})").format(order_type, codes),
		code=error_code, order_type=order_type, modes=codes, override_role=role or None,
		can_override=bool(role and role in frappe.get_roles()), reason_given=bool(reason))


def log_staff_mode_override(invoice, override):
	"""Audit comment on the POS Invoice for an order taken in a disabled mode."""
	invoice.add_comment("Info", _("Service mode override by {0} ({1}): {2} order while {3} disabled. Reason: {4}").format(
		frappe.session.user, override.role, override.order_type, override.modes, override.reason))


def _overrides(mode, location):
	overrides = _as_list(mode.overrides) if mode.overrides else {}
	return (overrides or {}).get(location) or {}


def mode_rules(mode, location):
	"""required_fields, timing and ui_step of `mode` at `location`, per-location overrides applied."""
	override = _overrides(mode, location)
	return {
		"required_fields": override.get("required_fields", _as_list(mode.required_fields)),
		"timing": override.get("timing", _as_list(mode.timing)) or ["ASAP"],
		"ui_step": override.get("ui_step", mode.ui_step),
	}


def service_mode_to_order_type(code, location=None):
	"""Registry mapping of a mode: {order_type, group, packaging, table_takeaway, lifecycle}.
	Packaging derives from the group; the KOT take-away flag from the registry row."""
	mode = get_mode(code)
	return {
		"service_mode": mode.code,
		"order_type": mode.order_type,
		"group": mode.group,
		"packaging": PACKAGING_BY_GROUP[mode.group],
		"table_takeaway": int(bool(mode.kot_table_takeaway)),
		"lifecycle": mode.lifecycle,
		"location": location,
	}


def check_location(mode, source):
	"""The session's source must place it in one of the mode's locations and
	carry one of the mode's proofs."""
	location, proof = source_context(source)
	allowed = _as_list(mode.allowed_locations)
	proofs = _as_list(mode.proof)
	if (allowed and location not in allowed) or not ("NONE" in proofs or proof in proofs):
		_throw("SM_LOCATION_UNPROVEN", _("{0} is not available from here").format(mode.code))
	return location


def check_required_fields(rules, mode_fields):
	mode_fields = mode_fields or {}
	for row in rules["required_fields"]:
		if row.get("optional"):
			continue
		if mode_fields.get(row["key"]) in (None, ""):
			_throw("SM_FIELD_REQUIRED", _("{0} is required").format(row["key"]), field=row["key"])


def default_mode(profile, order_type, source):
	"""First enabled registry mode for an order type at the source's location
	(Dine In at a table -> TABLE, Dine In at a kiosk -> COUNTER, ...), or None."""
	location, proof = source_context(source)
	for state in get_effective_modes(profile):
		if state["order_type"] != order_type or not state["enabled"]:
			continue
		mode = frappe.get_cached_doc(MODE_DOCTYPE, state["code"])
		proofs = _as_list(mode.proof)
		if location in _as_list(mode.allowed_locations) and ("NONE" in proofs or proof in proofs):
			return mode.code
	return None


def _parse_fields(mode_fields):
	if mode_fields in (None, ""):
		return {}
	if isinstance(mode_fields, str):
		try:
			mode_fields = json.loads(mode_fields)
		except ValueError:
			_throw("SM_FIELD_REQUIRED", _("Mode fields must be an object"), field=None)
	if not isinstance(mode_fields, dict):
		_throw("SM_FIELD_REQUIRED", _("Mode fields must be an object"), field=None)
	return {str(k)[:40]: (str(v)[:140] if v is not None else None) for k, v in mode_fields.items()}


def resolve_session_mode(profile, source, service_mode=None, order_type=None, mode_fields=None, timing=None,
		require_fields=False):
	"""Validate a mode for a session being opened or changed. Returns the
	session field values (service_mode, service_location, timing, mode_fields,
	order_type) or None when the registry is not seeded and no mode was asked
	for. `require_fields` is off when a session opens (fields are collected at
	checkout) and on for set_session_service_mode."""
	if not registry_active():
		if service_mode:
			_throw("SM_MODE_UNKNOWN", _("Unknown service mode {0}").format(service_mode))
		return None
	if not service_mode:
		service_mode = default_mode(profile, order_type, source)
		if not service_mode:
			_throw("SM_MODE_DISABLED", _("{0} ordering is not enabled").format(_(order_type)))
	mode = get_mode(service_mode)
	check_mode_enabled(profile, mode.code)
	location = check_location(mode, source)
	rules = mode_rules(mode, location)
	timing = (timing or "ASAP").upper()
	if timing not in TIMINGS or timing not in rules["timing"]:
		_throw("SM_FIELD_REQUIRED", _("Timing {0} is not offered for {1}").format(timing, mode.code), field="timing")
	fields = _parse_fields(mode_fields)
	if require_fields:
		check_required_fields(rules, fields)
	return {
		"service_mode": mode.code,
		"service_location": location,
		"timing": timing,
		"mode_fields": json.dumps(fields) if fields else None,
		"order_type": mode.order_type,
	}


def session_mode_context(session):
	"""OrderingContext additions for a session (contract 9.4)."""
	if not session.get("service_mode"):
		return {}
	mapped = service_mode_to_order_type(session.service_mode, session.service_location)
	return {
		"service_mode": session.service_mode,
		"group": mapped["group"],
		"location": session.service_location,
		"source_code": SOURCE_CODES.get(session.source),
		"timing": session.timing or "ASAP",
		"mode_fields": json.loads(session.mode_fields) if session.mode_fields else {},
		"lifecycle": mapped["lifecycle"],
	}


def _merged_mode_fields(invoice, session, replaced):
	"""The invoice's mode fields with the session's on top.

	The JSON also holds what others keep on the order (checkout details, the
	collection code, the fulfilment and dispatch state), so only the session's
	own keys are written, and only the `replaced` ones are dropped."""
	from ury.ury.api.ury_kot_order_number import _mode_fields

	fields = {key: value for key, value in _mode_fields(invoice).items() if key not in replaced}
	fields.update(_mode_fields({"custom_mode_fields": session.get("mode_fields")}))
	return json.dumps(fields) if fields else None


def stamp_invoice(invoice, session, replaced=()):
	"""Copy the session's mode onto its POS Invoice (fields present only after the patch).
	`replaced` names the mode fields of an earlier mode of the session."""
	if not session.get("service_mode"):
		return
	meta = frappe.get_meta("POS Invoice")
	values = {
		"custom_service_mode": session.service_mode,
		"custom_service_location": session.service_location,
		"custom_service_timing": session.timing,
		"custom_mode_fields": _merged_mode_fields(invoice, session, replaced),
	}
	for field, value in values.items():
		if meta.has_field(field):
			invoice.set(field, value)


def ensure_pos_invoice_fields():
	from frappe.custom.doctype.custom_field.custom_field import create_custom_fields

	create_custom_fields({"POS Invoice": POS_INVOICE_FIELDS}, update=True)
	frappe.clear_cache(doctype="POS Invoice")


@frappe.whitelist(allow_guest=True)
@plain_when_busy
def set_session_service_mode(session, service_mode, mode_fields=None, timing=None):
	"""Change the service mode of an Active session before its order is
	submitted. Guest-initiated: the effective registry state, location proof
	and required fields are checked. A table session keeps Dine In. A draft
	order is repriced when the new order type has its own menu."""
	from ury.ury.api import self_ordering as so

	so._lock_session(session)
	doc = so._resolve_session(session)  # refuses one past its end, also before the hourly job marked it
	profile = frappe.get_doc("URY Self Ordering Profile", doc.ordering_profile)
	if not registry_active():
		_throw("SM_MODE_UNKNOWN", _("Unknown service mode {0}").format(service_mode))
	check_session_mode(profile, doc)
	values = resolve_session_mode(profile, doc.source, service_mode=service_mode, mode_fields=mode_fields,
		timing=timing, require_fields=True)
	if doc.table and values["order_type"] != "Dine In":
		_throw("SM_LOCATION_UNPROVEN", _("The order type of a table order cannot be changed"))
	if values["order_type"] not in so._enabled_order_types(profile):
		_throw("SM_MODE_DISABLED", _("{0} ordering is not enabled").format(_(values["order_type"])))
	if values["order_type"] == "Delivery" and not so._delivery_available():
		_throw("SM_MODE_DISABLED", _("Delivery ordering is not available"))
	invoice = None
	if doc.invoice:
		invoice = frappe.get_doc("POS Invoice", doc.invoice)
		if invoice.docstatus != 0:
			_throw("SM_MODE_DISABLED", _("The service mode cannot change after the order is closed"))
	earlier_fields = _parse_fields(doc.mode_fields)
	with so._elevated():
		doc.update(values)
		doc.save(ignore_permissions=True)
		if invoice:
			if not doc.table:
				invoice.order_type = values["order_type"]
				so.reprice_draft(invoice, values["order_type"])
			stamp_invoice(invoice, doc, replaced=earlier_fields)
			invoice.save(ignore_permissions=True)
	frappe.db.commit()
	return {"order_type": doc.order_type, **session_mode_context(doc)}
