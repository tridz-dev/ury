"""Money the guest already paid online on a bill that is still open.

An app that takes online payments books each one as a row in the bill's payments table and puts its own reference in
`reference_no`. Nothing in URY writes that field, so a row with a reference is money received, and a row without one is
what the till entered or the placeholder URY adds to every new bill.

The row does not change when the money is refunded. The app that took the payment reports that through the hook
`ury_online_payments_held`: dotted paths called as fn(references) that return {reference: amount still held} for the
references they know. A reference nobody reports on counts with the amount of its row.
"""

import frappe
from frappe.utils import flt

HELD_HOOK = "ury_online_payments_held"


def online_rows(invoice):
	return [row for row in invoice.get("payments") or [] if row.get("reference_no") and flt(row.get("amount")) > 0]


def held_amounts(rows):
	"""{reference: amount still held} of the given online payment rows."""
	held = {row.get("reference_no"): flt(row.get("amount")) for row in rows}
	if held:
		for path in frappe.get_hooks(HELD_HOOK):
			for reference, amount in (frappe.get_attr(path)(list(held)) or {}).items():
				if reference in held:
					held[reference] = max(min(held[reference], flt(amount)), 0.0)
	return held


def paid_online(invoice):
	return flt(sum(held_amounts(online_rows(invoice)).values()), 6)


def keep_online_rows(invoice):
	"""Leave only the online payments on the bill, each with the amount still held."""
	rows = online_rows(invoice)
	held = held_amounts(rows)
	for row in rows:
		row.amount = held[row.reference_no]
	invoice.set("payments", [row for row in rows if row.amount > 0])


def paid_online_by_invoice(names):
	"""{invoice: amount} for many bills, in one query."""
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
	held = held_amounts(rows)
	totals = {}
	for row in rows:
		totals[row.parent] = flt(totals.get(row.parent, 0) + held[row.reference_no], 6)
	return totals
