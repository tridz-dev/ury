"""Loyalty Points by Bill: the points each bill used and earned, and in which loyalty system.

Every installed provider answers for its own points through `LoyaltyProvider.bill_points`, so the report reads no
provider's tables and shows bills made under an earlier choice too. A bill with rows from two systems earned twice.

Only the user's branches and companies. Cancelled bills are left out; a bill returned in full used and earned nothing.
"""

import frappe
from frappe import _
from frappe.utils import flt

from ury.loyalty import status
from ury.ury.utils.branch_access import get_branch_scope


def execute(filters=None):
	filters = frappe._dict(filters or {})
	out = rows(filters)
	# money of two currencies is not added up
	return columns(), out, None, None, None, len({row["currency"] for row in out}) > 1


def columns():
	def col(fieldname, label, fieldtype="Data", width=120, **more):
		return {"fieldname": fieldname, "label": label, "fieldtype": fieldtype, "width": width, **more}

	return [
		col("date", _("Date"), "Date", 100),
		col("bill", _("Bill"), "Link", 160, options="POS Invoice"),
		col("company", _("Company"), "Link", 140, options="Company"),
		col("branch", _("Branch"), "Link", 130, options="Branch"),
		col("customer", _("Customer"), "Link", 160, options="Customer"),
		col("used", _("Points Used"), "Int", 100),
		col("value", _("Value"), "Currency", 100, options="currency"),
		col("currency", _("Currency"), "Link", 80, options="Currency"),
		col("earned", _("Points Earned"), "Int", 110),
		col("system", _("System"), width=140),
		col("state", _("State"), width=110),
	]


def rows(filters):
	if not (filters.get("from_date") and filters.get("to_date")):
		frappe.throw(_("Choose the dates."))
	conditions = {
		"posting_date": ["between", [filters.from_date, filters.to_date]],
		"is_return": 0,
		"docstatus": ["<", 2],
	}
	for key in ("company", "customer"):
		if filters.get(key):
			conditions[key] = filters[key]
	scope = get_branch_scope(filters.get("branch"))  # None: not limited to any branch
	if scope is not None:
		conditions["branch"] = ["in", scope]
	# get_list: the user's own permissions (companies among them) apply
	bills = frappe.get_list(
		"POS Invoice",
		filters=conditions,
		fields=["name", "posting_date", "company", "branch", "customer", "docstatus", "currency", "grand_total"],
		order_by="posting_date asc, name asc",
		limit_page_length=0,
	)
	names = [bill.name for bill in bills]
	if not names:
		return []
	returned = {}
	for note in frappe.get_all(
		"POS Invoice",
		filters={"is_return": 1, "docstatus": 1, "return_against": ["in", names]},
		fields=["return_against", "grand_total"],
	):
		returned[note.return_against] = returned.get(note.return_against, 0) + abs(flt(note.grand_total))
	systems = {}
	for name, provider in status.installed().items():
		if filters.get("system") and filters.system != name:
			continue
		try:
			systems[status.title_of(name, provider)] = provider.bill_points(names)
		except Exception:
			frappe.log_error(title=f"ury loyalty: report, {name}")
			frappe.msgprint(_("{0} did not answer: its points are missing.").format(status.title_of(name, provider)))

	out = []
	for bill in bills:
		for system, points in systems.items():
			row = points.get(bill.name)
			if not row or not (row.get("used") or row.get("earned")):
				continue
			state = row.get("state") or (_("Closed") if bill.docstatus == 1 else _("Open"))
			if bill.name in returned:
				if returned[bill.name] >= abs(flt(bill.grand_total)) - 0.005:
					# the points it used were given back and those it earned taken back
					row, state = {}, _("Returned")
				else:
					state = _("Part returned")
			out.append(
				{
					"date": bill.posting_date,
					"bill": bill.name,
					"company": bill.company,
					"currency": bill.currency,
					"branch": bill.branch,
					"customer": bill.customer,
					"used": int(row.get("used") or 0),
					"value": flt(row.get("value")),
					"earned": int(row.get("earned") or 0),
					"system": system,
					"state": state,
				}
			)
	return out
