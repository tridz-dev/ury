# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# For license information, please see license.txt

"""Service mode registry: the global catalogue and the effective-state resolver.

Precedence for a mode on one branch profile:
1. catalogue row disabled -> off (always wins);
2. lifecycle plug-in or UI step missing -> off (SM_MODE_NOT_IMPLEMENTED);
3. the branch profile's own row;
4. the brand default profile's row (same restaurant, is_brand_default);
5. otherwise the catalogue state (on).
Packaging is not stored: it derives from group (DINING eat in, TAKEAWAY take away).
"""

import json
import re

import frappe
from frappe import _
from frappe.model.document import Document

GROUP_ORDER_TYPES = {"DINING": {"Dine In"}, "TAKEAWAY": {"Take Away", "Delivery"}}
PACKAGING_BY_GROUP = {"DINING": "EAT_IN", "TAKEAWAY": "TAKE_AWAY"}
CODE_PATTERN = re.compile(r"^[A-Z_]{3,20}$")

ENUMS = {
    "proof": {"TABLE_QR", "TABLE_DEVICE", "ENTRANCE_CODE", "KIOSK", "GEOFENCE", "STAFF", "NONE"},
    "allowed_locations": {"AT_TABLE", "IN_STORE", "AWAY"},
    "timing": {"ASAP", "SCHEDULED"},
    "payment_allowed": {"PAY_NOW", "PAY_AT_END", "PAY_AT_COUNTER", "CASH_ON_DELIVERY"},
}
REQUIRED_FIELD_TYPES = {"string", "enum", "address", "slot", "phone"}

# Plug-ins shipped with core. Apps add more through the hooks
# `ury_service_mode_lifecycles` and `ury_service_mode_ui_steps`.
CORE_LIFECYCLES = ("sm.table.v1", "sm.collect.v1", "sm.delivery.v1")
CORE_UI_STEPS = ("TableTentStep", "PickupTimeStep", "AddressStep")


def known_lifecycles():
    return set(CORE_LIFECYCLES) | set(frappe.get_hooks("ury_service_mode_lifecycles") or [])


def known_ui_steps():
    return set(CORE_UI_STEPS) | set(frappe.get_hooks("ury_service_mode_ui_steps") or [])


def plugin_missing(mode):
    """True when the mode's lifecycle or UI step is not registered."""
    if mode.lifecycle not in known_lifecycles():
        return True
    return bool(mode.ui_step) and mode.ui_step not in known_ui_steps()


def _as_list(value):
    if value in (None, ""):
        return []
    if isinstance(value, str):
        value = json.loads(value)
    return value


class URYServiceMode(Document):
    def validate(self):
        self.code = (self.code or "").strip().upper()
        if not CODE_PATTERN.match(self.code):
            frappe.throw(_("Service mode code must be 3-20 characters of A-Z and _"), frappe.ValidationError)
        if self.order_type not in GROUP_ORDER_TYPES.get(self.group, set()):
            frappe.throw(
                _("Order type {0} does not match group {1}").format(self.order_type, self.group),
                frappe.ValidationError,
            )
        for field, allowed in ENUMS.items():
            self._check_enum_list(field, allowed)
        self._check_required_fields()
        if self.overrides and not isinstance(_as_list(self.overrides), dict):
            frappe.throw(_("Overrides must be an object keyed by location"), frappe.ValidationError)
        if self.enabled and plugin_missing(self):
            self.enabled = 0
            frappe.msgprint(
                _("Service mode {0} disabled: its lifecycle or UI step is not registered").format(self.code),
                alert=True,
            )

    def _check_enum_list(self, field, allowed):
        try:
            values = _as_list(self.get(field))
        except ValueError:
            frappe.throw(_("{0} must be a JSON list").format(field), frappe.ValidationError)
        if not isinstance(values, list) or not set(values) <= allowed:
            frappe.throw(
                _("{0} must be a list of: {1}").format(field, ", ".join(sorted(allowed))),
                frappe.ValidationError,
            )

    def _check_required_fields(self):
        for row in _as_list(self.required_fields):
            if not isinstance(row, dict) or not row.get("key") or row.get("type") not in REQUIRED_FIELD_TYPES:
                frappe.throw(_("Each required field needs a key and a valid type"), frappe.ValidationError)

    @property
    def packaging(self):
        return PACKAGING_BY_GROUP[self.group]


def _rows_by_mode(profile):
    return {row.service_mode: row for row in (profile.get("service_modes") or [])}


def _brand_profile(profile):
    if profile.get("is_brand_default") or not profile.get("restaurant"):
        return None
    name = frappe.db.get_value(
        "URY Self Ordering Profile",
        {"restaurant": profile.restaurant, "is_brand_default": 1, "name": ("!=", profile.name)},
        "name",
    )
    return frappe.get_cached_doc("URY Self Ordering Profile", name) if name else None


def resolve_mode(mode, branch_row=None, brand_row=None):
    """Effective state of one catalogue mode: {code, enabled, reason, sort, payment_allowed, fire_before_paid}."""
    row = branch_row or brand_row
    state = {
        "code": mode.code,
        "group": mode.group,
        "order_type": mode.order_type,
        "packaging": PACKAGING_BY_GROUP[mode.group],
        "sort": (row.sort if row and row.sort else mode.sort) or 0,
        "payment_allowed": _as_list(row.payment_allowed) if row and row.payment_allowed else _as_list(mode.payment_allowed),
        "fire_before_paid": bool(mode.fire_before_paid),
    }
    if row and row.fire_before_paid:
        state["fire_before_paid"] = row.fire_before_paid == "Yes"
    if not mode.enabled:
        enabled, reason = False, "SM_MODE_DISABLED"
    elif plugin_missing(mode):
        enabled, reason = False, "SM_MODE_NOT_IMPLEMENTED"
    elif row is not None:
        enabled = bool(row.enabled)
        reason = None if enabled else "SM_MODE_DISABLED"
    else:
        enabled, reason = True, None
    state.update(enabled=enabled, reason=reason)
    return state


def get_effective_modes(profile):
    """Effective state of every catalogue mode for a branch profile (name or doc), sorted by group then sort."""
    if isinstance(profile, str):
        profile = frappe.get_doc("URY Self Ordering Profile", profile)
    branch_rows = _rows_by_mode(profile)
    brand = _brand_profile(profile)
    brand_rows = _rows_by_mode(brand) if brand else {}
    modes = frappe.get_all("URY Service Mode", pluck="name")
    states = [
        resolve_mode(frappe.get_cached_doc("URY Service Mode", code), branch_rows.get(code), brand_rows.get(code))
        for code in modes
    ]
    return sorted(states, key=lambda s: (s["group"], s["sort"], s["code"]))


def is_mode_enabled(profile, code):
    return any(s["code"] == code and s["enabled"] for s in get_effective_modes(profile))
