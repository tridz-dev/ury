"""Collect action for COUNTER / PICKUP orders (T-SM6).

Staff hand an order over against its 4-digit collection code (from the app or
the receipt), never against the board number alone. A matching code moves the
order called -> collected; a wrong code is refused and logged as a Comment on
the invoice. Codes are opt-in per POS Profile ("Require Collection Code"); an
order without one is not handed over here. At shift end, orders still waiting
(called, or ready but never called) become no_show (owner decision SM-6: no
refund if paid).

The fulfilment state is written to the POS Invoice ``fulfilment_state`` field
when the site has it, else into the ``custom_mode_fields`` JSON, which is where
``order_state.derive_state`` and the collection code live.
"""

import json

import frappe
from frappe import _

from ury.ury.api import order_state
from ury.ury.utils.isolated import run_isolated, self_ordering_in_use

MODE_FIELDS = "custom_mode_fields"
STATE_FIELD = "fulfilment_state"
COLLECTED, NO_SHOW, CALLED = "collected", "no_show", "called"
WAITING = {"ready", CALLED}
NO_SHOW_FAILED = "POS closing: waiting order not marked as no-show"


def _mode_fields(raw):
	if isinstance(raw, dict):
		return dict(raw)
	try:
		value = json.loads(raw) if raw else {}
	except (TypeError, ValueError):
		value = {}
	return value if isinstance(value, dict) else {}


def _has_field(fieldname):
	return frappe.get_meta("POS Invoice").has_field(fieldname)


def _invoice_fields(invoice):
	fields = _mode_fields(frappe.db.get_value("POS Invoice", invoice, MODE_FIELDS) if _has_field(MODE_FIELDS) else None)
	return fields


def _current_state(invoice):
	return order_state.order_state(invoice, order_state.COLLECT)["state"]


def _set_fulfilment(invoice, state, fields):
	if _has_field(STATE_FIELD):
		frappe.db.set_value("POS Invoice", invoice, STATE_FIELD, state, update_modified=False)
	if _has_field(MODE_FIELDS):
		fields = dict(fields, fulfilment_state=state)
		frappe.db.set_value("POS Invoice", invoice, MODE_FIELDS, json.dumps(fields), update_modified=False)


def _log_mismatch(invoice, entered):
	masked = "*" * len(str(entered or ""))
	frappe.get_doc({
		"doctype": "Comment",
		"comment_type": "Info",
		"reference_doctype": "POS Invoice",
		"reference_name": invoice,
		"content": _("Collection code mismatch by {0} (entered {1} digits {2})").format(
			frappe.session.user, len(str(entered or "")), masked),
	}).insert(ignore_permissions=True)


@frappe.whitelist(methods=["POST"])
def collect_order(invoice, code):
	"""Hand over ``invoice`` if ``code`` matches its collection code."""
	frappe.has_permission("POS Invoice", "write", invoice, throw=True)
	fields = _invoice_fields(invoice)
	expected = str(fields.get("collection_code") or "")
	if not expected:
		frappe.throw(_("This order has no collection code"), title="SM_NO_COLLECTION_CODE")
	if str(code or "").strip() != expected:
		_log_mismatch(invoice, code)
		frappe.throw(_("Wrong collection code"), title="SM_CODE_MISMATCH")
	state = _current_state(invoice)
	if not order_state.can_transition(order_state.COLLECT, state, COLLECTED):
		frappe.throw(_("Order is {0}, not ready to collect").format(state), title="SM_BAD_STATE")
	_set_fulfilment(invoice, COLLECTED, fields)
	return {"invoice": invoice, "state": COLLECTED}


def _open_collect_invoices(pos_profile, posting_date=None):
	filters = {"pos_profile": pos_profile, "docstatus": ["<", 2]}
	if posting_date:
		filters["posting_date"] = posting_date
	if _has_field("custom_service_mode"):
		filters["custom_service_mode"] = ["in", ["COUNTER", "PICKUP"]]
	else:
		filters["order_type"] = "Take Away"
	return frappe.get_all("POS Invoice", filters=filters, pluck="name")


@frappe.whitelist(methods=["POST"])
def mark_no_shows(pos_profile, posting_date=None):
	"""Shift end: every waiting COUNTER/PICKUP order becomes no_show."""
	frappe.has_permission("POS Invoice", "write", throw=True)
	return {"no_show": [
		invoice for invoice in _open_collect_invoices(pos_profile, posting_date) if _mark_no_show(invoice)
	]}


def _mark_no_show(invoice):
	if _current_state(invoice) not in WAITING:
		return False
	_set_fulfilment(invoice, NO_SHOW, _invoice_fields(invoice))
	return True


def mark_no_shows_on_closing(doc, event=None):
	"""POS Closing Entry on_submit hook.

	Part of closing the shift, so it asks for no permission beyond that, and it
	never stops the closing: an order that fails is logged and left as it was."""
	if self_ordering_in_use():
		run_isolated(NO_SHOW_FAILED, _mark_closing_no_shows, doc)


def _mark_closing_no_shows(doc):
	for invoice in _open_collect_invoices(doc.pos_profile, doc.get("posting_date")):
		run_isolated(NO_SHOW_FAILED, _mark_no_show, invoice)
