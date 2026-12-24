"""Staff service-mode change of an open order (T-SM11, contract `staff.change_service_mode`).

Guests are locked out of a mode change once the kitchen has started
(`SM_MODE_LOCKED`); staff in POS/Captain may still move an order between
TABLE <-> COUNTER and COUNTER <-> PICKUP (in store) with a reason. The change:

- re-derives `order_type` from the registry and re-stamps the POS Invoice
  service-mode fields; saving the draft invoice recomputes taxes (VAT);
- writes an audit comment with the reason;
- reprints the KOT with a CHANGED banner (`kot_banner` on the reprint doc).

Anything -> DELIVERY is refused (cancel and re-order). A submitted (paid)
invoice is re-issued: a credit note (POS return) reverses it and a new draft
invoice carries the order in the new mode, so taxes are computed afresh and
the cashier settles the difference on the new invoice. An invoice already
consolidated into a Sales Invoice is refused (SM_MODE_LOCKED).
"""

import frappe
from frappe import _

# Allowed staff moves, both directions. PICKUP is only reachable in store.
ALLOWED_PAIRS = {frozenset(("TABLE", "COUNTER")), frozenset(("COUNTER", "PICKUP"))}
CHANGED_BANNER = "CHANGED"
STAFF_ROLES = ("URY Captain", "URY Manager", "URY Cashier", "System Manager")


def _throw(code, message, **payload):
	from ury.ury.api.self_ordering_modes import _throw as throw

	throw(code, message, **payload)


def check_transition(current, target, location=None):
	"""Raise unless staff may move an order from `current` to `target`."""
	target = (target or "").strip().upper()
	current = (current or "").strip().upper()
	if target == "DELIVERY":
		_throw("SM_MODE_LOCKED", _("An order cannot be changed to Delivery; cancel it and re-order"))
	if not target or target == current:
		_throw("SM_FIELD_REQUIRED", _("Choose a different service mode"), field="service_mode")
	if frozenset((current, target)) not in ALLOWED_PAIRS:
		_throw("SM_MODE_LOCKED", _("{0} cannot be changed to {1}").format(current or "-", target))
	if "PICKUP" in (current, target) and location not in (None, "IN_STORE"):
		_throw("SM_LOCATION_UNPROVEN", _("Only an in-store pickup order can be changed"))
	return target


def _check_staff():
	if frappe.session.user == "Guest" or not set(STAFF_ROLES) & set(frappe.get_roles()):
		frappe.throw(_("Only staff can change the service mode"), frappe.PermissionError)


def _current_mode(invoice):
	mode = invoice.get("custom_service_mode")
	if mode:
		return mode
	if invoice.order_type == "Take Away":
		return "PICKUP"
	return "TABLE" if invoice.get("restaurant_table") else "COUNTER"


def _target_location(target):
	return "AT_TABLE" if target == "TABLE" else "IN_STORE"


def _reprint_changed(invoice):
	"""Reprint the KOT with the CHANGED banner; a print failure never undoes the change."""
	from ury.ury.api import ury_kot_reprint as kr

	if not kr.is_kot_reprint_enabled(invoice.pos_profile):
		return "Skipped: KOT reprint disabled"
	invoice.kot_banner = CHANGED_BANNER
	try:
		return kr._reprint(invoice)
	except Exception:
		frappe.log_error(title="Service mode change: KOT reprint failed", message=frappe.get_traceback())
		return kr.PRINT_FAILED_MESSAGE


def reissue(doc):
	"""Reverse a submitted POS Invoice with a credit note; return (credit note name, new draft copy)."""
	from erpnext.accounts.doctype.pos_invoice.pos_invoice import make_sales_return

	ret = make_sales_return(doc.name)
	ret.insert()
	ret.submit()
	new = frappe.copy_doc(doc)
	new.amended_from = None
	new.is_return = 0
	new.return_against = None
	for p in new.get("payments") or []:
		p.amount = p.base_amount = 0
	new.paid_amount = new.base_paid_amount = 0
	return ret.name, new


@frappe.whitelist(methods=["POST"])
def change_service_mode(invoice, service_mode, reason=None):
	"""Move an open order to another service mode (staff only, reason required)."""
	from ury.ury.api.self_ordering_modes import (
		check_mode_enabled, staff_gate_profile, registry_active, service_mode_to_order_type, stamp_invoice,
	)

	_check_staff()
	reason = (reason or "").strip()
	if not reason:
		_throw("SM_FIELD_REQUIRED", _("A reason is required"), field="reason")
	if (service_mode or "").strip().upper() == "DELIVERY":
		check_transition(None, service_mode)
	doc = frappe.get_doc("POS Invoice", invoice)
	if not frappe.has_permission("POS Invoice", "write", doc=doc):
		frappe.throw(_("Not permitted to change this order"), frappe.PermissionError)
	if doc.docstatus == 2 or doc.get("status") == "Consolidated" or doc.get("consolidated_invoice"):
		_throw("SM_MODE_LOCKED", _("The service mode cannot change after the order is closed"))
	current = _current_mode(doc)
	target = check_transition(current, service_mode, doc.get("custom_service_location"))
	if target == "TABLE" and not doc.get("restaurant_table"):
		_throw("SM_FIELD_REQUIRED", _("Assign a table first"), field="table")
	if registry_active():
		profile = staff_gate_profile(doc)
		if profile:
			check_mode_enabled(profile, target)
	location = _target_location(target)
	mapped = service_mode_to_order_type(target, location)

	credit_note = None
	if doc.docstatus == 1:
		credit_note, doc = reissue(doc)

	doc.order_type = mapped["order_type"]
	stamp_invoice(doc, frappe._dict(service_mode=target, service_location=location,
		timing=doc.get("custom_service_timing") or "ASAP", mode_fields=doc.get("custom_mode_fields")))
	doc.save() if not doc.is_new() else doc.insert()  # recomputes taxes for the new order type
	note = _("Service mode changed from {0} to {1}: {2}").format(current, target, reason)
	if credit_note:
		note += " " + _("(re-issued from {0}, credit note {1})").format(invoice, credit_note)
	doc.add_comment("Info", note)
	reprint = _reprint_changed(doc)
	return {
		"invoice": doc.name,
		"credit_note": credit_note,
		"from": current,
		"service_mode": target,
		"location": location,
		"order_type": doc.order_type,
		"grand_total": doc.grand_total,
		"kot_banner": CHANGED_BANNER,
		"reprint": reprint,
	}
