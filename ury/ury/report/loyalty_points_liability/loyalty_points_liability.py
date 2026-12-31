"""Loyalty Points Liability: per company, what the outstanding points say the books should owe, against what they do.

Target is outstanding points at their value times the expected use share. Ledger is the balance of the liability
account. Difference is what the next journal will post; Other Entries is the part of the ledger these journals did not
post (a reversal, or a correction by hand). The history of runs is in URY Points Liability Run.
"""

import frappe
from frappe import _
from frappe.utils import flt, getdate, today

from ury.loyalty import accounting, liability, registry


def execute(filters=None):
	filters = frappe._dict(filters or {})
	return columns(), rows(filters)


def columns():
	def col(fieldname, label, fieldtype="Data", width=130, **more):
		return {"fieldname": fieldname, "label": label, "fieldtype": fieldtype, "width": width, **more}

	money = {"fieldtype": "Currency", "options": "currency"}
	return [
		col("company", _("Company"), "Link", 160, options="Company"),
		col("account", _("Liability Account"), "Link", 180, options="Account"),
		col("points", _("Points Outstanding"), "Int"),
		col("members", _("Members"), "Int", 90),
		col("value", _("Value"), **money),
		col("share", _("Expected Use %"), "Percent", 110),
		col("target", _("Target"), **money),
		col("ledger", _("Ledger Balance"), **money),
		col("difference", _("Difference"), **money),
		col("other", _("Other Entries"), **money),
		col("currency", _("Currency"), "Link", 80, options="Currency"),
		col("note", _("Note"), width=300),
	]


def rows(filters):
	as_of = getdate(filters.get("as_of") or today())
	# get_list: only the companies the user may see
	companies = set(frappe.get_list("Company", pluck="name", limit_page_length=0))
	out = []
	for row in registry.get_settings().get("company_accounting") or []:
		company = row.company
		if company not in companies or row.method != accounting.LIABILITY or not liability.kept(company):
			continue
		line = _line(company, row.liability_account, as_of)
		try:
			found = liability.figures(company, as_of)
		except liability.Stop as stop:
			line["note"] = str(stop)
		else:
			line.update({key: found[key] for key in ("points", "members", "value", "share", "target")})
			line["difference"] = flt(found["target"] - line["ledger"], 6)
		out.append(line)
	# a liability that is no longer kept shows until it is closed
	for company in liability.to_close():
		if company not in companies:
			continue
		for account, left in liability._posted(company).items():
			if flt(left, 6):
				line = _line(company, account, as_of)
				line["note"] = _("No longer kept, {0} is left from earlier postings. Post the closing entry.").format(left)
				out.append(line)
	if filters.get("company"):
		return [line for line in out if line["company"] == filters.company]
	return out


def _line(company, account, as_of):
	ledger = liability.ledger_balance(company, account, as_of)
	return {"company": company, "account": account,
		"currency": frappe.get_cached_value("Company", company, "default_currency"),
		"ledger": ledger, "other": flt(ledger - liability._journalled(company).get(account, 0), 6)}
