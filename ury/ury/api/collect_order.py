"""Collect action for COUNTER / PICKUP orders.

Staff hand an order over against its 4-digit collection code (from the app or
the receipt), never against the board number alone. A matching code moves the
order called -> collected; a wrong code is refused and logged as a Comment on
the invoice. Codes are opt-in per POS Profile ("Require Collection Code"). When
the profile does not ask for them, an order without a code is handed over on the
word of the staff, once nothing is left to pay for it. At shift end, orders still waiting
(called, or ready but never called) become no_show (no
refund if paid).

The fulfilment state is written to the POS Invoice ``fulfilment_state`` field
when the site has it, else into the ``custom_mode_fields`` JSON, which is where
``order_state.derive_state`` and the collection code live.
"""

import json

import frappe
from frappe import _
from frappe.utils import flt, fmt_money

from ury.ury.api import fire_gate, order_state
from ury.ury.api.ury_kot_order_number import collection_code_required
from ury.ury.utils.isolated import run_isolated, self_ordering_in_use
from ury.ury.utils.online_payments import paid_online
from ury.ury.utils.totals import amount_due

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


def _may_skip_code(doc):
	"""An order without a code is handed over without one when its profile does not ask for codes."""
	mode = doc.get("custom_service_mode") or fire_gate.invoice_mode(doc.name)
	return order_state.MODE_LIFECYCLE.get(mode) == order_state.COLLECT and not collection_code_required(doc)


def _left_to_pay(doc):
	"""Money still to take for a bill: what it costs less points and the online payments still held."""
	if doc.docstatus == 1:
		return 0.0
	return max(flt(amount_due(doc) - paid_online(doc), doc.precision("grand_total")), 0.0)


def _check_without_code(invoice):
	doc = frappe.get_doc("POS Invoice", invoice)
	if not _may_skip_code(doc):
		frappe.throw(_("This order has no collection code"), title="SM_NO_COLLECTION_CODE")
	left = _left_to_pay(doc)
	if left > 0:
		frappe.throw(
			_("{0} is still to pay for this order. Take the payment first.").format(fmt_money(left, currency=doc.currency)),
			title="SM_NOT_PAID",
		)


@frappe.whitelist(methods=["GET"])
def collect_without_code(invoice):
	"""For an order that has no code: ``ready`` when staff can hand it over without one, ``to_pay`` what must be paid first."""
	frappe.has_permission("POS Invoice", "read", invoice, throw=True)
	doc = frappe.get_doc("POS Invoice", invoice)
	ready = (
		not _mode_fields(doc.get(MODE_FIELDS)).get("collection_code")
		and _may_skip_code(doc)
		and order_state.can_transition(order_state.COLLECT, _current_state(invoice), COLLECTED)
	)
	return {"ready": ready, "to_pay": _left_to_pay(doc) if ready else 0.0}


@frappe.whitelist(methods=["POST"])
def collect_order(invoice, code=None):
	"""Hand over ``invoice``: against its collection code, or without one where the profile does not ask for codes."""
	frappe.has_permission("POS Invoice", "write", invoice, throw=True)
	fields = _invoice_fields(invoice)
	expected = str(fields.get("collection_code") or "")
	if not expected:
		_check_without_code(invoice)
	elif str(code or "").strip() != expected:
		_log_mismatch(invoice, code)
		frappe.throw(_("Wrong collection code"), title="SM_CODE_MISMATCH")
	state = _current_state(invoice)
	if state in order_state.EARLY:
		frappe.throw(_("The kitchen has not finished this order yet."), title="SM_BAD_STATE")
	if not order_state.can_transition(order_state.COLLECT, state, COLLECTED):
		frappe.throw(_("This order was already handed over, closed or cancelled."), title="SM_BAD_STATE")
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
