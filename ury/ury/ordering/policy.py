# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# For license information, please see license.txt

"""Built-in order rules for self ordering: delivery fee, delivery areas and
minimum order, all read from URY Self Ordering Profile.

The rules apply only while the profile's "Apply Order Rules" is on and no app
registers a `self_ordering_resolve_order` hook. An app that registers one stays
in full charge, so a fee can never be added twice.

`resolve()` follows the hook's contract (see `self_ordering._run_resolve_hook`).
It never matches or creates a Customer: the phone is not verified, so the name
and phone go on the invoice's contact fields only.
"""

import json

import frappe
from frappe import _
from frappe.utils import flt, validate_phone_number

from ury.ury.api import self_ordering_modes as modes
from ury.ury.doctype.ury_service_mode.ury_service_mode import _brand_profile, _rows_by_mode

# What the guest typed at checkout -> longest text kept.
CONTACT_FIELDS = {"name": 140, "phone": 40}
DELIVERY_FIELDS = {**CONTACT_FIELDS, "area": 140, "address": 500}


def rules_on(profile):
	"""True when this module decides for `profile`: switched on, and no app hook in charge."""
	return bool(profile and profile.get("apply_order_rules")) and not frappe.get_hooks("self_ordering_resolve_order")


def offers_delivery(profile):
	"""True when the built-in rules supply Delivery: they are on and the
	profile lists Delivery among its enabled order types."""
	from ury.ury.api.self_ordering import _enabled_order_types

	return rules_on(profile) and "Delivery" in _enabled_order_types(profile)


def delivery_areas(profile):
	return [row for row in profile.get("delivery_areas") or [] if row.enabled]


def area_fee(profile, area=None):
	"""Fee of a delivery area row. Without "Override Fee" the area inherits the
	profile's delivery fee; with it the area's own fee applies, 0 being free."""
	if area and area.override_fee:
		return flt(area.fee)
	return flt(profile.delivery_fee)


def minimum_order(profile, service_mode):
	"""Minimum order of a service mode, or None. The branch profile's row for
	the mode decides, else the brand default profile's row."""
	if not service_mode:
		return None
	row = _rows_by_mode(profile).get(service_mode)
	if row is None:
		brand = _brand_profile(profile)
		row = _rows_by_mode(brand).get(service_mode) if brand else None
	return (flt(row.minimum_order) or None) if row else None


def _session_mode(session, profile):
	if session.get("service_mode"):
		return session.service_mode
	if not modes.registry_active():
		return None
	from ury.ury.api.self_ordering import _session_order_type

	return modes.default_mode(profile, _session_order_type(session), session.source)


def _find_area(profile, name):
	"""The enabled area called `name`, or None when the profile lists no areas."""
	areas = delivery_areas(profile)
	if not areas:
		return None
	if not name:
		modes._throw("SM_FIELD_REQUIRED", _("Please choose a delivery area"), field="area")
	for row in areas:
		if row.area_name == name:
			return row
	frappe.throw(_("We do not deliver to {0}").format(name), frappe.ValidationError)


def _typed(payload, limits):
	"""The guest's non-empty text fields. Anything that is not text is ignored."""
	typed = {}
	for key, limit in limits.items():
		value = payload.get(key)
		if isinstance(value, str) and value.strip():
			typed[key] = value.strip()[:limit]
	if typed.get("phone") and not validate_phone_number(typed["phone"]):
		modes._throw("SM_FIELD_REQUIRED", _("Please enter a valid phone number"), field="phone")
	return typed


def _delivery_details(session, typed, service_mode):
	"""Keep the typed address on the session, which stamps it on the invoice.
	A later order on the same session may leave the fields out."""
	stored = json.loads(session.mode_fields) if session.get("mode_fields") else {}
	details = {**stored, **typed}
	if service_mode:
		modes.check_required_fields(modes.mode_rules(modes.get_mode(service_mode), "AWAY"), details)
	elif not details.get("address"):
		modes._throw("SM_FIELD_REQUIRED", _("{0} is required").format("address"), field="address")
	return details


def _fee_charges(profile, session, fee):
	"""The fee as an invoice charge. A free delivery adds nothing, unless an
	earlier order put a fee on the invoice: the zero then replaces it."""
	account = profile.delivery_fee_account
	if not fee and not (account and session.invoice and frappe.db.exists(
		"Sales Taxes and Charges",
		{"parenttype": "POS Invoice", "parent": session.invoice, "account_head": account, "charge_type": "Actual"},
	)):
		return []
	return [{"account_head": account, "amount": fee, "description": _("Delivery Fee")}]


def resolve(session, profile, payload, stage):
	"""Contact, delivery fee and minimum order of an order, from the profile."""
	if stage != "order":
		return None
	from ury.ury.api.self_ordering import _session_order_type

	service_mode = _session_mode(session, profile)
	delivery = _session_order_type(session) == "Delivery"
	typed = _typed(payload, DELIVERY_FIELDS if delivery else CONTACT_FIELDS)
	charges = []
	if delivery:
		details = _delivery_details(session, typed, service_mode)
		charges = _fee_charges(profile, session, area_fee(profile, _find_area(profile, details.get("area"))))
		session.db_set("mode_fields", json.dumps(details), update_modified=False)
	contact = {"name": typed.get("name"), "mobile": typed.get("phone")}
	return {
		"charges": charges,
		"min_total": minimum_order(profile, service_mode),
		"contact": contact if any(contact.values()) else None,
	}


def context_extras(session, profile):
	"""What the web checkout shows before the order is placed: the same areas,
	fee and minimum `resolve()` applies."""
	extras = {"currency": frappe.db.get_value("POS Profile", profile.pos_profile, "currency")}
	minimum = minimum_order(profile, _session_mode(session, profile))
	if minimum:
		extras["min_total"] = minimum
	if offers_delivery(profile):
		extras["delivery_fee"] = area_fee(profile)
		areas = [{"name": row.area_name, "fee": area_fee(profile, row)} for row in delivery_areas(profile)]
		if areas:
			extras["delivery_areas"] = areas
	return extras


def check_mode_change(profile, session, values, invoice):
	"""Refuse a guest's service mode change that would sidestep the rules once
	an order is placed: the fee and the delivery details are taken when the
	order is, and the new mode may have a higher minimum."""
	if not (invoice and rules_on(profile)) or values["service_mode"] == session.service_mode:
		return
	if "Delivery" in (values["order_type"], invoice.order_type):
		modes._throw("SM_MODE_LOCKED", _("A placed order cannot be changed to or from Delivery; cancel it and order again"))
	minimum = minimum_order(profile, values["service_mode"])
	if minimum and flt(invoice.net_total) < minimum:
		frappe.throw(_("The minimum order total is {0}").format(minimum), frappe.ValidationError)


def validate_profile(profile):
	"""Checks on the profile's delivery settings, run when it is saved."""
	seen = set()
	for row in profile.get("delivery_areas") or []:
		row.area_name = (row.area_name or "").strip()
		if row.area_name in seen:
			frappe.throw(_("Delivery area {0} is listed more than once").format(row.area_name), frappe.ValidationError)
		seen.add(row.area_name)
		if flt(row.fee) and not row.override_fee:
			frappe.throw(
				_("Delivery area {0}: tick Override Fee to use its own fee, or clear the fee").format(row.area_name),
				frappe.ValidationError,
			)
	if not profile.get("apply_order_rules"):
		return
	if not profile.delivery_fee_account:
		if area_fee(profile) or any(area_fee(profile, row) for row in delivery_areas(profile)):
			frappe.throw(_("Set a Delivery Fee Account to charge a delivery fee"), frappe.ValidationError)
		return
	account = frappe.db.get_value("Account", profile.delivery_fee_account, ["company", "is_group", "disabled"], as_dict=True)
	company = frappe.db.get_value("POS Profile", profile.pos_profile, "company")
	if account and (account.is_group or account.disabled or (company and account.company != company)):
		frappe.throw(
			_("Delivery Fee Account must be an active ledger account of company {0}").format(company), frappe.ValidationError
		)
