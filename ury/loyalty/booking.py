"""Where the ledger shows points that were taken as a discount (URY Loyalty Settings -> Points in the Ledger).

As a discount (default): the bill is booked net of it, like any discount. To the loyalty account: the guest's total and
the tax are the same, and the consolidated invoice also debits the loyalty account with the points' share of the net
discount and credits the income account with it, so income shows gross and the cost of the points has its own line.
"""

import frappe
from frappe.utils import flt

from ury.loyalty import status

TO_ACCOUNT = "To the loyalty account"
FIELD = "ury_loyalty_discount"


def record(invoice):
	"""At submit of a POS Invoice: keep what points took off its discount. The provider's own records of the points
	may be gone later (a full return gives them back). Never blocks the sale."""
	try:
		if invoice.doctype != "POS Invoice" or invoice.get("is_return") or not flt(invoice.get("discount_amount")):
			return
		if not frappe.db.has_column("POS Invoice", FIELD):
			return
		amount = sum(flt(provider.discounted_points(invoice)) for provider in status.installed().values())
		if amount:
			invoice.db_set(FIELD, amount, update_modified=False)
	except Exception:
		frappe.log_error(title="ury loyalty: points discount not recorded")


def _bills(names):
	if not names:
		return {}
	rows = frappe.get_all(
		"POS Invoice",
		filters={"name": ["in", list(names)]},
		fields=["name", "return_against", "discount_amount", FIELD],
	)
	return {row.name: row for row in rows}


def points_ratios(pos_invoices):
	"""{POS Invoice: the part of its discount that points are}. A return takes its original's."""
	bills = _bills(pos_invoices)
	originals = _bills({bill.return_against for bill in bills.values() if bill.return_against})
	out = {}
	for name, bill in bills.items():
		source = originals.get(bill.return_against) if bill.return_against else bill
		if source and flt(source.get(FIELD)) and flt(source.discount_amount):
			out[name] = min(abs(flt(source.get(FIELD)) / flt(source.discount_amount)), 1.0)
	return out
