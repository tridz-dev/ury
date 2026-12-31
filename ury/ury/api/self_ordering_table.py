# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# For license information, please see license.txt
#
# Table-service extensions of self ordering (plan U01): a guest at a table
# can call staff (request_assistance), ask staff to pack the leftovers
# (request_pack_leftovers), and see whether the venue lets a table order
# switch to take away (allow_takeaway_from_table). The mode change itself is
# the service-mode registry's job (SM01); it asks `check_takeaway_from_table`.
#
# Requests are URY Service Request rows, deduplicated per table: while one
# is Open or Acknowledged, a repeat call returns it instead of creating a
# new one. After staff resolve an assistance call, the table waits
# `assistance_cooldown_seconds` before it can call again.
# Settings live in URY Order Profile, one row per Self Ordering Profile.

import frappe
from frappe import _
from frappe.utils import add_to_date, now_datetime

from ury.ury.api.self_ordering import _elevated, _resolve_session, _throw, bill_to_ask_about, table_of_guests
from ury.ury.doctype.ury_order.ury_order import plain_when_busy
from ury.ury.doctype.ury_order_profile.ury_order_profile import settings_for

ASSISTANCE = "Assistance"
PACK_LEFTOVERS = "Pack Leftovers"
OPEN_STATUSES = ["Open", "Acknowledged"]
TAKEAWAY_MODE = "PICKUP"


@frappe.whitelist(allow_guest=True, methods=["POST"])
@plain_when_busy
def request_assistance(session, idempotency_key=None):
	"""Call staff to the guest's table. Needs a table, not an order."""
	session = _table_session(session)
	settings = settings_for(session.ordering_profile)
	if not settings.enable_request_assistance:
		_throw("FEATURE_DISABLED", _("Calling staff is not enabled"))
	return _open_request(session, ASSISTANCE, settings.assistance_cooldown_seconds)


@frappe.whitelist(allow_guest=True, methods=["POST"])
@plain_when_busy
def request_pack_leftovers(session, idempotency_key=None):
	"""Ask staff to pack what is left on the table. Needs an open bill;
	the service mode does not change (SERVICE_MODES section 1)."""
	session = _table_session(session)
	settings = settings_for(session.ordering_profile)
	if not settings.enable_pack_leftovers:
		_throw("FEATURE_DISABLED", _("Asking to pack leftovers is not enabled"))
	return _open_request(session, _pack_request_type(), 0, bill_to_ask_about(session))


@frappe.whitelist(allow_guest=True)
def get_table_options(session):
	"""The table extensions this session can use."""
	session = _table_session(session)
	settings = settings_for(session.ordering_profile)
	return {
		"request_assistance": bool(settings.enable_request_assistance),
		"pack_leftovers": bool(settings.enable_pack_leftovers),
		"allow_takeaway_from_table": bool(settings.allow_takeaway_from_table),
	}


def allow_takeaway_from_table(ordering_profile):
	return bool(settings_for(ordering_profile).allow_takeaway_from_table)


def check_takeaway_from_table(session, service_mode):
	"""Refuse a table session's switch to take away unless the profile allows
	it. Other modes and table-less sessions pass. For the SM01 mode change."""
	if session.table and service_mode == TAKEAWAY_MODE and not allow_takeaway_from_table(session.ordering_profile):
		_throw("SM_MODE_DISABLED", _("Take away is not offered at this table"))


def _table_session(token):
	session = _resolve_session(token)
	if not session.table:
		_throw("SM_LOCATION_UNPROVEN", _("This request needs a table"), frappe.PermissionError)
	return session


def _pack_request_type():
	"""`Pack Leftovers` once URY Service Request offers it; until then the
	request goes out as an assistance call so staff still come to the table."""
	options = frappe.get_meta("URY Service Request").get_options("request_type") or ""
	return PACK_LEFTOVERS if PACK_LEFTOVERS in options.split("\n") else ASSISTANCE


def _open_request(session, request_type, cooldown_seconds, invoice=None):
	invoice = invoice or session.invoice
	with _elevated():
		table = table_of_guests(session, invoice)
		existing = frappe.db.get_value(
			"URY Service Request",
			{"table": table, "request_type": request_type, "status": ["in", OPEN_STATUSES]},
			"name",
		)
		if existing:
			return {"status": "Already Requested", "request": existing}
		if cooldown_seconds and frappe.db.exists(
			"URY Service Request",
			{
				"table": table,
				"request_type": request_type,
				"status": "Resolved",
				"resolved_at": [">", add_to_date(now_datetime(), seconds=-cooldown_seconds)],
			},
		):
			_throw(
				"RATE_LIMITED",
				_("Staff were just here. Please wait a moment before calling again."),
				frappe.RateLimitExceededError,
			)
		req = frappe.get_doc({
			"doctype": "URY Service Request",
			"request_type": request_type,
			"table": table,
			"invoice": invoice,
			"session": session.name,
			"status": "Open",
			"requested_at": now_datetime(),
		})
		req.insert(ignore_permissions=True)
	return {"status": "Requested", "request": req.name}
