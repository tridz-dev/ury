"""Double-award guard: points must be awarded by one system only.

An external provider (one that does not earn through ERPNext's Loyalty Point Entry) cannot be enabled while an
ERPNext Loyalty Program is active for a company it serves: ERPNext would award points on the same sales. The
companies checked are the mapped ones, or every company when nothing is mapped. At run time the invoice hook also
clears `loyalty_program` on bills while such a provider is active (ury.loyalty.invoice.before_validate).
"""

import frappe
from frappe import _
from frappe.utils import getdate, today

from ury.loyalty import registry


def active_programs(companies=None, on_date=None, upcoming=False):
	"""[(program, company)] of ERPNext Loyalty Programs running on `on_date` for the companies (all when None);
	with `upcoming`, those that start later too."""
	on_date = on_date or today()
	filters = {} if upcoming else {"from_date": ["<=", on_date]}
	if companies:
		filters["company"] = ["in", list(companies)]
	rows = frappe.get_all(
		"Loyalty Program",
		filters=filters,
		or_filters=[["to_date", "is", "not set"], ["to_date", ">=", on_date]],
		fields=["name", "company"],
	)
	return [(row.name, row.company) for row in rows]


def check(provider, companies=None):
	"""Throw when `provider` would award points next to an active ERPNext program."""
	if provider.awards_through_erpnext():
		return
	clashes = active_programs(companies or None, upcoming=True)
	if clashes:
		listed = ", ".join(f"{program} ({company})" for program, company in clashes)
		frappe.throw(
			_(
				"ERPNext loyalty is active for {0}. End those Loyalty Programs (set a To Date) before enabling the "
				"{1} provider, or points would be awarded twice."
			).format(listed, provider.name),
			title=_("Points would be awarded twice"),
		)


def earning_by_itself():
	"""Titles of the installed providers that award points from their own hooks."""
	from ury.loyalty import status

	try:
		return [status.title_of(n, p) for n, p in status.installed().items() if p.earns_by_itself()]
	except Exception:
		frappe.log_error(title="ury loyalty: cannot tell whether a provider awards points")
		return []


def on_program_validate(doc, method=None):
	"""Loyalty Program `validate`: while an external provider is chosen, no program of a company it serves may be
	created, reopened or extended. Ending one is allowed."""
	if doc.get("to_date") and getdate(doc.to_date) < getdate(today()):
		return
	provider = registry.active_provider()
	if not provider or provider.awards_through_erpnext():
		earning = earning_by_itself()
		if earning:
			frappe.throw(
				_(
					"{0} still awards points on its own. Switch that off before making a Loyalty Program, or points "
					"would be awarded twice."
				).format(", ".join(earning)),
				title=_("Points would be awarded twice"),
			)
		return
	served = {row.company for row in (provider.settings.get("program_companies") if provider.settings else None) or []}
	if served and doc.company not in served:
		return
	frappe.throw(
		_(
			"URY Loyalty Settings uses another loyalty provider, so ERPNext loyalty is blocked. Set a past To Date on "
			"this program, or choose ERPNext loyalty in URY Loyalty Settings."
		),
		title=_("Loyalty"),
	)
