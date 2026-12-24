# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# For license information, please see license.txt

"""GET modes (T-SM17): the guest-safe service-mode list of one branch.

Order of work (ORDERING_SERVICE_MODES.md 9.2, 9.6):
1. effective registry state per branch (catalogue > branch row > brand default; missing plug-in = off);
   disabled and unimplemented modes are absent;
2. location filter: a context (session source) fixes the location and drops modes not allowed there,
   so a kiosk or entrance code sees only COUNTER and PICKUP, never DELIVERY;
3. per-location overrides (PICKUP in store: ASAP only, no time step);
4. proof: with no context, modes that need a scan (TABLE, COUNTER) stay listed with available=false,
   reason SM_LOCATION_UNPROVEN and a proof_step, so the client never auto-skips into them;
5. groups in a fixed order, empty groups dropped, children by sort: the client applies level-skipping
   (one available child skips level 2, one group skips level 1) without hard-coded lists.
"""

import json

import frappe
from frappe import _

from ury.ury.doctype.ury_service_mode.ury_service_mode import get_effective_modes

GROUPS = (("DINING", "group.dining"), ("TAKEAWAY", "group.takeaway"))

# Session source -> (location, proofs the context supplies)
SOURCE_CONTEXT = {
	"QR Table": ("AT_TABLE", {"TABLE_QR"}),
	"Table Tablet": ("AT_TABLE", {"TABLE_DEVICE"}),
	"Kiosk": ("IN_STORE", {"KIOSK"}),
	"QR Pickup": ("IN_STORE", {"ENTRANCE_CODE"}),
	"Web": ("AWAY", {"NONE"}),
}
PROOF_STEPS = {"TABLE_QR": "SCAN_TABLE", "TABLE_DEVICE": "SCAN_TABLE", "ENTRANCE_CODE": "SCAN_ENTRANCE"}
NO_CONTEXT_LOCATION = "AWAY"


class ServiceModesError(frappe.ValidationError):
	def __init__(self, code, message):
		self.code = code
		super().__init__(message)


def _list(value):
	if value in (None, ""):
		return []
	return json.loads(value) if isinstance(value, str) else value


def _resolve_profile(branch):
	"""The enabled profile named `branch` or, failing that, the one profile of that branch."""
	if not branch:
		raise ServiceModesError("NOT_FOUND", _("Branch is required"))
	names = frappe.get_all("URY Self Ordering Profile", filters={"name": branch}, fields=["name", "enabled"]) or \
		frappe.get_all("URY Self Ordering Profile", filters={"branch": branch}, fields=["name", "enabled"], limit=2)
	if not names:
		raise ServiceModesError("NOT_FOUND", _("Branch not found"))
	enabled = [n.name for n in names if n.enabled]
	if len(enabled) != 1:
		raise ServiceModesError("ORDERING_UNAVAILABLE", _("Ordering is not available at this branch"))
	return frappe.get_doc("URY Self Ordering Profile", enabled[0])


def _delivery_available(profile):
	from ury.ury.api.self_ordering import _delivery_available as available

	return available(profile)


def _public_entry(profile, mode, state, location, proofs):
	"""Guest-safe projection (ServiceMode.json#/$defs/PublicEntry) with overrides for `location` applied."""
	override = (_list(mode.overrides) or {}).get(location) or {} if location else {}
	entry = {
		"code": mode.code,
		"group": mode.group,
		"label_key": mode.label_key or f"mode.{mode.code}",
		"sort": state["sort"],
		"available": True,
		"reason": None,
		"proof_step": None,
		"required_fields": override.get("required_fields", _list(mode.required_fields)),
		"timing": override.get("timing", _list(mode.timing)),
		"payment_allowed": state["payment_allowed"],
		"ui_step": override["ui_step"] if "ui_step" in override else (mode.ui_step or None),
		"arrival_signal": bool(mode.arrival_signal),
	}
	if mode.hint_key:
		entry["hint_key"] = mode.hint_key
	needed = set(_list(mode.proof))
	if "NONE" not in needed and not (needed & proofs):
		entry["available"] = False
		entry["reason"] = "SM_LOCATION_UNPROVEN"
		entry["proof_step"] = next((PROOF_STEPS[p] for p in _list(mode.proof) if p in PROOF_STEPS), None)
	elif mode.code == "DELIVERY" and not _delivery_available(profile):
		entry["available"] = False
		entry["reason"] = "SM_DELIVERY_UNAVAILABLE"
	return entry


def build_service_modes(profile, source=None):
	"""ModesResponse for a profile; `source` is the URY Ordering Session source of the context, if any."""
	location, proofs = SOURCE_CONTEXT.get(source, (None, set()))
	by_group = {code: [] for code, _label in GROUPS}
	for state in get_effective_modes(profile):
		if not state["enabled"] or state["group"] not in by_group:
			continue
		mode = frappe.get_cached_doc("URY Service Mode", state["code"])
		if location and location not in _list(mode.allowed_locations):
			continue
		by_group[state["group"]].append(_public_entry(profile, mode, state, location, proofs))
	groups = [
		{"code": code, "label_key": label, "modes": sorted(by_group[code], key=lambda m: (m["sort"], m["code"]))}
		for code, label in GROUPS
		if by_group[code]
	]
	return {"groups": groups, "context_filtered": bool(location), "location": location or NO_CONTEXT_LOCATION}


def _session_header():
	request = getattr(frappe.local, "request", None)
	return request.headers.get("X-Ury-Session") if request is not None else None


@frappe.whitelist(allow_guest=True, methods=["GET"])
def get_service_modes(branch=None, session=None):
	"""Service modes of `branch`, filtered by the session's context when a session handle is sent."""
	from ury.ury.api.self_ordering import _elevated, _resolve_session

	token = session or _session_header()
	with _elevated():
		if token:
			ury_session = _resolve_session(token)
			profile = frappe.get_doc("URY Self Ordering Profile", ury_session.ordering_profile)
			if branch and branch not in (profile.name, profile.branch):
				raise ServiceModesError("NOT_FOUND", _("Branch does not match the ordering session"))
			if not profile.enabled:
				raise ServiceModesError("ORDERING_UNAVAILABLE", _("Ordering is not available at this branch"))
			return build_service_modes(profile, ury_session.source)
		return build_service_modes(_resolve_profile(branch))
