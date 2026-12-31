# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# For license information, please see license.txt

"""Pay-before-fire gate.

A service mode with ``fire_before_paid = false`` (COUNTER, PICKUP by default) sends
nothing to the kitchen until the order is paid or staff "mark paid":

- ``hold_kot`` (URY KOT before_insert) marks a new ticket of an unpaid gated order
  ``order_status = "Awaiting Payment"``;
- ``FireGateKOT.on_submit`` skips printing and the kitchen display for a held ticket;
- ``release`` (invoice submitted, payment, or ``mark_paid``) sets held tickets to
  ``Ready For Prepare`` and prints/displays them;
- ``release_paid_held`` (every minute) fires paid tickets that are still held because
  releasing them failed when the bill was submitted;
- ``auto_cancel_unpaid`` (every minute) cancels orders still held and unpaid
  after the profile's ``unpaid_order_cancel_minutes`` (0 = never).

"Paid" = POS Invoice submitted, a paid Payment Request, a staff mark-paid
marker comment on the invoice, or a draft with nothing left to pay (points,
a coupon or a discount cover it).
"""

import frappe
from frappe import _
from frappe.utils import add_to_date, get_datetime, now_datetime

from ury.ury.doctype.ury_kot.ury_kot import URYKOT
from ury.ury.api.ury_kot_remaining_quantity import get_fully_cancelled_kots, get_reduced_quantities
from ury.ury.utils.isolated import run_isolated, self_ordering_in_use
from ury.ury.utils.online_payments import has_online_money
from ury.ury.utils.totals import amount_due

HELD_STATUS = "Awaiting Payment"
RELEASED_STATUS = "Ready For Prepare"
FIRING_TYPES = ("New Order", "Order Modified")
RELEASE_RETRY_HOURS = 24
MARK_PAID_MARKER = "fire_gate:marked_paid"
RELEASE_FAILED = "Fire gate: paid kitchen ticket not released"
AUTO_CANCEL_REASON = "Unpaid order auto-cancelled"


def _field(doctype, name, fieldname):
	if not name or not frappe.get_meta(doctype).has_field(fieldname):
		return None
	return frappe.db.get_value(doctype, name, fieldname)


def _session_of(invoice):
	return _field("POS Invoice", invoice, "custom_ordering_session")


ORDER_TYPE_MODES = {"Take Away": "PICKUP", "Delivery": "DELIVERY"}


def mode_from_order_type(order_type, table=None):
	"""Registry code implied by a POS order type: dine-in with a table is TABLE,
	dine-in without one is COUNTER, Take Away is PICKUP, Delivery is DELIVERY."""
	if order_type == "Dine In":
		return "TABLE" if table else "COUNTER"
	return ORDER_TYPE_MODES.get(order_type)


def invoice_mode(invoice):
	"""Service mode code of ``invoice``: an explicit ``service_mode`` field (invoice,
	then ordering session) wins, else it is derived from the session's order type
	and table, else from the invoice's own order type and table."""
	session = _session_of(invoice)
	explicit = _field("POS Invoice", invoice, "service_mode") or _field(
		"URY Ordering Session", session, "service_mode"
	)
	if explicit:
		return explicit
	if session:
		row = frappe.db.get_value("URY Ordering Session", session, ["order_type", "table"], as_dict=True)
		if row and row.order_type:
			return mode_from_order_type(row.order_type, row.table)
	order_type = _field("POS Invoice", invoice, "order_type")
	return mode_from_order_type(order_type, _field("POS Invoice", invoice, "restaurant_table"))


def fire_before_paid(invoice):
	"""Effective ``fire_before_paid`` of the invoice's mode; True (no gate) when unknown."""
	mode = invoice_mode(invoice)
	profile = _field("URY Ordering Session", _session_of(invoice), "ordering_profile")
	if not mode or not profile:
		return True
	from ury.ury.doctype.ury_service_mode.ury_service_mode import get_effective_modes

	state = next((s for s in get_effective_modes(profile) if s["code"] == mode), None)
	return True if state is None else bool(state["fire_before_paid"])


def nothing_due(invoice):
	"""True when the bill has items and no money is left to collect. Read from the bill each time, not marked: a later
	round that costs money is held again."""
	row = frappe.db.get_value("POS Invoice", invoice,
		["grand_total", "rounded_total", "redeem_loyalty_points", "loyalty_amount"], as_dict=True)
	return bool(row) and amount_due(row) <= 0 and bool(frappe.db.exists("POS Invoice Item", {"parent": invoice}))


def is_paid(invoice):
	if frappe.db.get_value("POS Invoice", invoice, "docstatus") == 1:
		return True
	if frappe.db.exists("Payment Request", {"reference_doctype": "POS Invoice", "reference_name": invoice, "status": "Paid"}):
		return True
	return bool(frappe.db.exists(
		"Comment",
		{"reference_doctype": "POS Invoice", "reference_name": invoice, "comment_type": "Info", "content": MARK_PAID_MARKER},
	)) or nothing_due(invoice)


def should_hold(invoice):
	return bool(invoice) and not fire_before_paid(invoice) and not is_paid(invoice)


def hold_kot(doc, method=None):
	"""URY KOT before_insert: hold a new ticket of an unpaid gated order."""
	if doc.type in FIRING_TYPES and should_hold(doc.invoice):
		doc.order_status = HELD_STATUS


def is_held(kot):
	return kot.order_status == HELD_STATUS


class FireGateKOT(URYKOT):
	def on_submit(self):
		if is_held(self):
			return
		super().on_submit()


def held_kots(invoice):
	return frappe.get_all(
		"URY KOT", filters={"invoice": invoice, "docstatus": 1, "order_status": HELD_STATUS}, pluck="name"
	)


def release(invoice):
	"""Fire every held ticket of ``invoice``; returns their names."""
	names = held_kots(invoice)
	for name in names:
		_release_kot(name)
	return names


def _release_kot(name):
	from ury.ury.printing.kot_print_jobs import queue_kot_print

	frappe.db.set_value("URY KOT", name, "order_status", RELEASED_STATUS)
	# Staff took every line off the bill while it was held: it stops waiting for payment, and nothing is printed.
	invoice = frappe.db.get_value("URY KOT", name, "invoice")
	if get_fully_cancelled_kots([name], get_reduced_quantities([invoice])):
		return
	# The live update only saves the kitchen screen a refresh: its failure must not hold the food back.
	run_isolated("Fire gate: kitchen screen not notified", _notify_display, name)
	# Last, so that a ticket that failed above and stays held is not printed.
	queue_kot_print(name)


def _notify_display(name):
	frappe.get_doc("URY KOT", name).kotDisplayRealtime()


def on_invoice_submit(doc, method=None):
	"""POS Invoice on_submit: fire the held tickets of the paid order.

	Never stops the bill. A ticket that could not be fired stays held, the
	cashier is told, and ``release_paid_held`` tries again every minute."""
	if not self_ordering_in_use():
		return
	fired = []
	if not run_isolated(RELEASE_FAILED, _release_each, doc.name, fired) or not all(fired):
		frappe.msgprint(
			_("The bill is saved, but the kitchen ticket of this order was not sent yet. It is retried every minute. Check with the kitchen."),
			indicator="orange", alert=True,
		)


def _release_each(invoice, fired):
	for name in held_kots(invoice):
		fired.append(run_isolated(RELEASE_FAILED, _release_kot, name))


def release_paid_held():
	"""Scheduler: fire tickets of the last day still held although their order is
	paid. A ticket that fails again is logged again, so it stays visible."""
	if not self_ordering_in_use():
		return []
	released = []
	filters = {
		"docstatus": 1, "order_status": HELD_STATUS,
		"creation": (">", add_to_date(now_datetime(), hours=-RELEASE_RETRY_HOURS)),
	}
	for name in frappe.get_all("URY KOT", filters=filters, pluck="name"):
		# A new snapshot per ticket: a bill submitted meanwhile has fired its tickets
		# in the same commit, so paid and still held are never read apart.
		frappe.db.commit()
		kot = frappe.db.get_value("URY KOT", name, ["invoice", "order_status"], as_dict=True)
		if not kot or not is_held(kot) or frappe.db.get_value("POS Invoice", kot.invoice, "docstatus") not in (0, 1):
			continue
		if is_paid(kot.invoice) and run_isolated(RELEASE_FAILED, _release_kot, name):
			released.append(name)
	frappe.db.commit()
	return released


@frappe.whitelist(methods=["POST"])
def mark_paid(invoice):
	"""Staff send a held order to the kitchen before its bill is settled.

	This opens the pay-before-fire gate only. It adds a marker comment (who and
	when) to the invoice and fires the held tickets; ``paid`` in the result means
	"counts as paid for the gate". No payment is recorded: the invoice stays a
	draft with its payments and outstanding amount unchanged, nothing is posted
	to the ledger, and the bill must still be settled at the till.

	Needs write permission on the invoice. An order with no held ticket is
	refused, except one already marked or paid: pressing twice fires nothing more.
	"""
	if not frappe.has_permission("POS Invoice", "write", doc=invoice):
		frappe.throw(_("Not permitted to send this order to the kitchen"), frappe.PermissionError)
	# Nothing is written yet. Ending the transaction gives the reads after the row
	# lock a fresh snapshot, so a second press sees what the first one released.
	frappe.db.commit()
	if frappe.db.get_value("POS Invoice", invoice, "docstatus", for_update=True) == 2:
		frappe.throw(_("This order is cancelled"), frappe.ValidationError)
	paid = is_paid(invoice)
	if not paid:
		if not held_kots(invoice):
			frappe.throw(_("This order is not waiting for payment"), frappe.ValidationError)
		frappe.get_doc("POS Invoice", invoice).add_comment("Info", MARK_PAID_MARKER)
	return {"invoice": invoice, "paid": True, "fired": release(invoice)}


def _cancel_minutes_by_profile():
	"""{profile: minutes} of the profiles that cancel unpaid orders."""
	return dict(frappe.get_all(
		"URY Self Ordering Profile",
		filters={"unpaid_order_cancel_minutes": (">", 0)},
		fields=["name", "unpaid_order_cancel_minutes"],
		as_list=True,
	))


def food_sent(invoice):
	"""True when a round of this bill reached the kitchen: cancelling it would throw cooked food away."""
	return bool(frappe.db.exists("URY KOT", {"invoice": invoice, "docstatus": 1, "type": ("in", list(FIRING_TYPES)),
		"order_status": ("!=", HELD_STATUS)}))


def stale_unpaid_invoices():
	"""Unpaid draft invoices with a ticket held longer than their profile allows, and no food in the kitchen."""
	minutes = _cancel_minutes_by_profile()
	if not minutes:
		return []
	now = now_datetime()
	held_since = {}
	for kot in frappe.get_all(
		"URY KOT",
		filters={
			"docstatus": 1,
			"order_status": HELD_STATUS,
			"creation": ("<", add_to_date(now, minutes=-min(minutes.values()))),
		},
		fields=["invoice", "creation"],
		order_by="creation asc",
	):
		held_since.setdefault(kot.invoice, get_datetime(kot.creation))
	stale = []
	for invoice, since in held_since.items():
		limit = minutes.get(_field("URY Ordering Session", _session_of(invoice), "ordering_profile"))
		if not limit or since >= add_to_date(now, minutes=-limit):
			continue
		# A bill with online money is left for staff, who have to refund it.
		if (frappe.db.get_value("POS Invoice", invoice, "docstatus") == 0 and not has_online_money(invoice)
				and not is_paid(invoice) and not food_sent(invoice)):
			stale.append(invoice)
	return stale


def auto_cancel_unpaid():
	"""Scheduler: cancel orders held unpaid longer than their profile allows."""
	from ury.ury.doctype.ury_order.ury_order import cancel_order, lock_bill, lock_tables

	cancelled = []
	for invoice in stale_unpaid_invoices():
		try:
			# Paid, billed or released since the list was read? The new
			# transaction takes the row locks first (tables, then the bill, as
			# cancel_order needs them), so these reads are current.
			frappe.db.commit()
			lock_tables(invoice=invoice, then=lambda: lock_bill(invoice))
			docstatus = frappe.db.get_value("POS Invoice", invoice, "docstatus", for_update=True)
			if (docstatus != 0 or has_online_money(invoice) or is_paid(invoice) or not held_kots(invoice)
					or food_sent(invoice)):
				continue
			cancel_order(invoice, AUTO_CANCEL_REASON)
			frappe.db.commit()
			cancelled.append(invoice)
		except Exception:
			frappe.db.rollback()
			frappe.log_error(title="Fire gate auto-cancel failed", message=frappe.get_traceback())
	return cancelled
