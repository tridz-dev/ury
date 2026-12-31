"""Accounting for points, chosen per company in URY Loyalty Settings. A company without a row takes the default.

- Discount when used (default): the bill is booked net of the points, like any discount. Nothing to set up.
- Own account when used: the guest's total and the tax are the same, and the points' share of the discount gets its own
  ledger line (ury.loyalty.booking).
- Liability when earned: the bill stays as above; a journal brings a liability account to the value of the points
  outstanding (ury.loyalty.liability).
"""

import frappe
from frappe import _
from frappe.utils import flt

from ury.loyalty import registry, status

DISCOUNT = "Discount when used"
OWN = "Own account when used"
LIABILITY = "Liability when earned"

def row_for(settings, company):
	return next((r for r in settings.get("company_accounting") or [] if r.company == company), None)


def method_of(settings, company):
	row = row_for(settings, company)
	return (row.get("method") if row else None) or DISCOUNT


def validate(settings):
	"""On save of URY Loyalty Settings. Who may change it is the DocType's own permission on the field."""
	seen = set()
	for row in settings.get("company_accounting") or []:
		if row.company in seen:
			_refuse(row, _("Keep one row for {0}.").format(row.company))
		seen.add(row.company)
		if row.get("method") == OWN:
			_check_own(row)
		elif row.get("method") == LIABILITY:
			_check_liability(settings, row)


def _refuse(row, message):
	frappe.throw(_("Accounting for Points, row {0}: {1}").format(row.idx, message))


def _account(row, name, label):
	"""A ledger account of the row's company that can be posted to in company currency."""
	account = name and frappe.db.get_value(
		"Account",
		name,
		["company", "is_group", "disabled", "account_currency", "root_type", "report_type", "account_type"],
		as_dict=True,
	)
	if not account:
		_refuse(row, _("Choose the {0}.").format(label))
	if account.company != row.company:
		_refuse(row, _("{0} belongs to company {1}.").format(name, account.company))
	if account.is_group or account.disabled:
		_refuse(row, _("{0} is a group or disabled account.").format(name))
	currency = frappe.get_cached_value("Company", row.company, "default_currency")
	if account.account_currency and account.account_currency != currency:
		_refuse(row, _("{0} must be in {1}.").format(name, currency))
	return account


def _check_cost_center(row):
	name = row.get("cost_center")
	if name and frappe.db.get_value("Cost Center", name, "company") != row.company:
		_refuse(row, _("Cost center {0} belongs to another company.").format(name))


def _check_own(row):
	if _account(row, row.get("expense_account"), _("Loyalty Account")).report_type != "Profit and Loss":
		_refuse(row, _("The Loyalty Account must be an expense account."))
	_check_cost_center(row)


def _check_liability(settings, row):
	liability = _account(row, row.get("liability_account"), _("Loyalty Points Liability account"))
	if liability.root_type != "Liability":
		_refuse(row, _("{0} is not a liability account.").format(row.liability_account))
	if liability.account_type in ("Receivable", "Payable"):
		_refuse(row, _("The liability account must not be a receivable or payable account."))
	earn = _account(row, row.get("earn_account"), _("account charged when points are earned"))
	if earn.root_type not in ("Income", "Expense"):
		_refuse(row, _("Points earned are charged to sales or an expense account."))
	if not 0 < flt(row.get("expected_use_share")) <= 100:
		_refuse(row, _("The expected use share is between 0 and 100 percent."))
	_check_cost_center(row)
	_check_program_accounts(row)
	shared = sharing(settings, row)
	if shared:
		_refuse(row, shared)


def _check_program_accounts(row):
	"""ERPNext books used points to its program's expense account; on the liability account they would count twice."""
	if frappe.get_all("Loyalty Program", {"company": row.company, "expense_account": row.liability_account}, limit=1):
		_refuse(row, _("A Loyalty Program books used points to {0}. Choose another liability account.").format(row.liability_account))


def sharing(settings, row):
	"""Why points of the row's company can be earned in one company and used in another, or None. That needs
	inter-company entries, so no liability is kept there."""
	unsupported = " " + _("That needs inter-company entries, which liability accounting does not support.")
	mapped = {r.company for r in settings.get("program_companies") or []}
	if len(mapped) > 1:
		return _("One loyalty program is shared by {0}.").format(", ".join(sorted(mapped))) + unsupported
	name = settings.get("provider") or "erpnext"
	if name == "erpnext":
		return None
	# an external provider keeps one pool of points, whatever the company
	companies = {till.company for till in status.till_profiles()}
	companies |= set(registry.get_provider(settings, name).earning_companies())
	companies.add(row.company)
	if len(companies) > 1:
		return _("{0} earn or use the same points of the external provider.").format(", ".join(sorted(companies))) + unsupported
	if not row.get("points_not_shared"):
		return _(
			"The external provider's points are one pool. Tick No One Else Earns or Uses the Points only if no other "
			"company, shop, website or app does."
		) + unsupported
	return None
