"""Money the guest already paid online on a bill that is still open.

An app that takes online payments books each one as a row in the bill's payments table and puts its own reference in
`reference_no`. Nothing in URY writes that field, so a row with a reference is money received, and a row without one is
what the till entered or the placeholder URY adds to every new bill.

The row does not change when the money is refunded. The app that took the payment reports that through the hook
`ury_online_payments_held`: dotted paths called as fn(references) that return {reference: amount still held} for the
references they know. A reference nobody reports on counts with the amount of its row. A hook that fails, or gives
something that is not a number for a reference, leaves the amount unknown: that is logged, order lists leave
`paid_online` out for the bill, and no payment is taken on it.
"""

import math
import re
from decimal import Decimal

import frappe
from frappe import _
from frappe.utils import flt

from ury.ury.utils.totals import amount_due

HELD_HOOK = "ury_online_payments_held"


def online_rows(invoice):
	return [row for row in invoice.get("payments") or [] if row.get("reference_no") and flt(row.get("amount")) > 0]


def _reported(references):
	"""What the apps say is still held: ({reference: amount}, references whose amount is unknown)."""
	amounts, unknown = {}, set()
	for path in frappe.get_hooks(HELD_HOOK) if references else ():
		try:
			answer = frappe.get_attr(path)(list(references))
			if answer is not None and not isinstance(answer, dict):
				raise TypeError(f"expected a dict, got {type(answer).__name__}")
			answer = {ref: amount for ref, amount in (answer or {}).items() if ref in references}
			odd = {ref for ref, amount in answer.items() if not _is_amount(amount)}
			problem = f"Not a number for {', '.join(sorted(odd))}" if odd else None
		except Exception:
			answer, odd, problem = {}, set(references), frappe.get_traceback()
		if problem:
			unknown |= odd
			# Deferred, so that refusing the payment does not roll the log back.
			frappe.log_error(title="Online payment check failed", message=f"{path}: {problem}", defer_insert=True)
		amounts.update({ref: flt(amount) for ref, amount in answer.items() if ref not in odd})
	return amounts, unknown


def _is_amount(value):
	return isinstance(value, int | float | Decimal) and not isinstance(value, bool) and math.isfinite(value)


def _by_reference(rows):
	totals = {}
	for row in rows:
		totals[row.get("reference_no")] = flt(totals.get(row.get("reference_no"), 0) + flt(row.get("amount")), 6)
	return totals


def _cap(rows, reported):
	return {ref: max(min(amount, reported.get(ref, amount)), 0.0) for ref, amount in _by_reference(rows).items()}


def held_amounts(rows):
	"""{reference: amount still held} of the given online payment rows. Refuses when an app cannot tell."""
	reported, unknown = _reported(_by_reference(rows))
	if unknown:
		frappe.throw(
			_("Could not check the online payment {0}. Try again in a moment, before taking any payment.").format(
				", ".join(sorted(unknown))
			),
			title=_("Online Payment Not Checked"),
		)
	return _cap(rows, reported)


def paid_online(invoice):
	return flt(sum(held_amounts(online_rows(invoice)).values()), 6)


def _lower_to_held(rows):
	"""Set each online row to the amount still held. Returns True when a refund changed one."""
	left, changed = held_amounts(rows), False
	for row in rows:
		amount = flt(min(flt(row.amount), left[row.reference_no]), 6)
		left[row.reference_no] = flt(left[row.reference_no] - amount, 6)
		changed = changed or amount != flt(row.amount)
		row.amount = amount
	return changed


def keep_online_rows(invoice):
	"""Leave only the online payments on the bill, each with the amount still held."""
	rows = online_rows(invoice)
	_lower_to_held(rows)
	invoice.set("payments", [row for row in rows if row.amount > 0])


def is_settling(invoice):
	"""False for a return, and for the submit that cancelling a draft needs."""
	return not (invoice.get("is_return") or invoice.flags.get("ury_cancel_order"))


def take_off_refunds(invoice):
	"""Before a bill is closed: its online rows go down to the money still held, and that must be enough with the rest."""
	rows = online_rows(invoice)
	if not rows or not _lower_to_held(rows):
		return
	invoice.set("payments", [row for row in invoice.payments if row.amount > 0 or not row.get("reference_no")])
	invoice.flags.ury_refund_taken_off = True
	# What is left pays this bill; it must not be copied to the bill merged with it.
	invoice.flags.ignore_payment_sync = True
	if flt(amount_due(invoice) - money_on(invoice), invoice.precision("grand_total")) > 0:
		frappe.throw(_("The online payment of bill {0} was refunded. Take the payment again.").format(invoice.name))


def money_on(invoice):
	"""What pays the bill besides points: till rows, online money still held, and the amount written off."""
	till = sum(flt(row.get("amount")) for row in invoice.get("payments") or [] if not row.get("reference_no"))
	return flt(till + paid_online(invoice) + flt(invoice.get("write_off_amount")), 6)


def check_online_rows_kept(invoice):
	"""Refuse a save that removes or lowers an online payment that was not refunded."""
	before = invoice.get_doc_before_save()
	if not before or before.docstatus != 0 or not is_settling(invoice):
		return
	rows = online_rows(before)
	now = _by_reference(online_rows(invoice))
	if all(now.get(ref, 0) >= amount for ref, amount in _by_reference(rows).items()):
		return
	for ref, held in held_amounts(rows).items():
		if flt(held - now.get(ref, 0), 6) > 0:
			frappe.throw(
				_("{0} was paid online for bill {1} ({2}). This payment cannot be removed or lowered.").format(
					held, invoice.name, ref
				),
				title=_("Already Paid Online"),
			)


def check_final_total(invoice):
	"""A reward is priced again while the bill is submitted, after the payment was checked: that can lower the total."""
	if not online_rows(invoice) or not is_settling(invoice):
		return
	precision = invoice.precision("grand_total")
	due = flt(amount_due(invoice), precision)
	taken = flt(sum(flt(row.amount) for row in invoice.payments) - flt(invoice.get("change_amount")), precision)
	if taken <= due:
		return
	# The draft must show the new total, or it could not be closed after the refund.
	name, discount = invoice.name, {
		field: invoice.get(field) for field in ("apply_discount_on", "additional_discount_percentage", "discount_amount")
	}
	frappe.db.after_rollback.add(lambda: _set_draft_discount(name, discount))
	frappe.throw(
		_("The discount on bill {0} changed: {1} is due, but {2} was paid. Open the bill again and refund or correct {3}.").format(
			name, due, taken, flt(taken - due, precision)
		),
		title=_("Paid Too Much"),
	)


def _set_draft_discount(name, discount):
	try:
		doc = frappe.get_doc("POS Invoice", name, for_update=True)
		if doc.docstatus != 0:
			return
		doc.update(discount)
		doc.flags.ignore_permissions = True
		doc.save()
		frappe.db.commit()
	except Exception:
		frappe.db.rollback()
		frappe.log_error(title="Bill not updated after its discount changed", message=f"{name}: {frappe.get_traceback()}")
		frappe.db.commit()


def paid_online_by_invoice(names):
	"""{invoice: amount} for many bills, in one query. None when the amount could not be checked."""
	if not names:
		return {}
	rows = frappe.get_all(
		"Sales Invoice Payment",
		filters={
			"parenttype": "POS Invoice",
			"parent": ["in", list(names)],
			"reference_no": ["is", "set"],
			"amount": [">", 0],
		},
		fields=["parent", "reference_no", "amount"],
	)
	reported, unknown = _reported(_by_reference(rows))
	bills = {}
	for row in rows:
		bills.setdefault(row.parent, []).append(row)
	return {
		name: None if unknown.intersection(_by_reference(own)) else flt(sum(_cap(own, reported).values()), 6)
		for name, own in bills.items()
	}


def paid_by_payment_request(invoice_name):
	"""Money taken for the bill through URY's own Pay Online, which adds no payment row."""
	requests = frappe.get_all(
		"Payment Request",
		filters={
			"reference_doctype": "POS Invoice", "reference_name": invoice_name, "docstatus": 1,
			"status": ["in", ["Paid", "Partially Paid"]],
		},
		fields=["grand_total", "outstanding_amount"],
	)
	return flt(sum(flt(row.grand_total) - flt(row.outstanding_amount) for row in requests), 6)


def has_online_money(invoice_name):
	"""Any online payment recorded for the bill, refunded or not. Asks no app, so it cannot fail or log."""
	return bool(
		frappe.db.exists("Sales Invoice Payment", {
			"parenttype": "POS Invoice", "parent": invoice_name, "reference_no": ["is", "set"], "amount": [">", 0],
		})
	) or paid_by_payment_request(invoice_name) > 0


def can_make_refund_task():
	"""Only an app that takes online payments as rows on the bill can ask staff to refund them."""
	return bool(frappe.get_hooks(HELD_HOOK))


def refund_task_made(invoice_name, since):
	"""True when a ToDo naming the bill was opened, or added to, since `since`. The app that holds the money does that
	while the bill is cancelled, in the same transaction."""
	named = re.compile(rf"(?<![\w-]){re.escape(invoice_name)}(?![\w-])")
	tasks = frappe.get_all(
		"ToDo",
		filters={"status": "Open", "modified": [">=", since], "description": ["like", f"%{invoice_name}%"]},
		pluck="description",
	)
	return any(named.search(task) for task in tasks)
