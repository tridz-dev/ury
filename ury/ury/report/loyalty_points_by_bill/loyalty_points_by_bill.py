"""Loyalty Points by Bill: the points each bill used and earned, and in which loyalty system.

Every installed provider answers for its own points through `LoyaltyProvider.bill_points`, so the report reads no
provider's tables and shows bills made under an earlier choice too. A bill with rows from two systems earned twice.
"""

import frappe
from frappe import _
from frappe.utils import flt

from ury.loyalty import status


def execute(filters=None):
	filters = frappe._dict(filters or {})
	return columns(), rows(filters)


def columns():
	def col(fieldname, label, fieldtype="Data", width=120, **more):
		return {"fieldname": fieldname, "label": label, "fieldtype": fieldtype, "width": width, **more}

	return [
		col("date", _("Date"), "Date", 100),
		col("bill", _("Bill"), "Link", 160, options="POS Invoice"),
		col("branch", _("Branch"), "Link", 130, options="Branch"),
		col("customer", _("Customer"), "Link", 160, options="Customer"),
		col("used", _("Points Used"), "Int", 100),
		col("value", _("Value"), "Currency", 100),
		col("earned", _("Points Earned"), "Int", 110),
		col("system", _("System"), width=140),
		col("state", _("State"), width=110),
	]


def rows(filters):
	if not (filters.get("from_date") and filters.get("to_date")):
		frappe.throw(_("Choose the dates."))
	conditions = {"posting_date": ["between", [filters.from_date, filters.to_date]], "is_return": 0}
	for key in ("branch", "customer"):
		if filters.get(key):
			conditions[key] = filters[key]
	# get_list: the user's own permissions (branch restrictions) apply
	bills = frappe.get_list(
		"POS Invoice",
		filters=conditions,
		fields=["name", "posting_date", "branch", "customer", "docstatus"],
		order_by="posting_date asc, name asc",
		limit_page_length=0,
	)
	names = [bill.name for bill in bills]
	if not names:
		return []
	returned = set(
		frappe.get_all(
			"POS Invoice",
			filters={"is_return": 1, "docstatus": 1, "return_against": ["in", names]},
			pluck="return_against",
		)
	)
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
			if bill.docstatus == 2:
				state = _("Cancelled")
			elif bill.name in returned:
				state = _("Returned")
			else:
				state = _("Closed") if bill.docstatus == 1 else _("Open")
			out.append(
				{
					"date": bill.posting_date,
					"bill": bill.name,
					"branch": bill.branch,
					"customer": bill.customer,
					"used": int(row.get("used") or 0),
					"value": flt(row.get("value")),
					"earned": int(row.get("earned") or 0),
					"system": system,
					"state": row.get("state") or state,
				}
			)
	return out
