"""Accounting for points, chosen per company in URY Loyalty Settings. A company without a row takes the default.

- Discount when used (default): the bill is booked net of the points, like any discount. Nothing to set up.
- Own account when used: the guest's total and the tax are the same, and the points' share of the discount gets its own
  ledger line (ury.loyalty.booking).
- Liability when earned: the settings are checked, but nothing posts it yet, so it cannot be saved.
"""

import frappe
from frappe import _
from frappe.utils import flt

from ury.loyalty import status

DISCOUNT = "Discount when used"
OWN = "Own account when used"
LIABILITY = "Liability when earned"
ROLES = {"Accounts Manager", "System Manager"}
FIELDS = (
	"company",
	"method",
	"expense_account",
	"cost_center",
	"liability_account",
	"earn_account",
	"expected_use_share",
)


def row_for(settings, company):
	return next((r for r in settings.get("company_accounting") or [] if r.company == company), None)


def method_of(settings, company):
	row = row_for(settings, company)
	return (row.get("method") if row else None) or DISCOUNT


def validate(settings):
	"""On save of URY Loyalty Settings."""
	_check_who(settings)
	seen = set()
	for row in settings.get("company_accounting") or []:
		if row.company in seen:
			_refuse(row, _("Keep one row for {0}.").format(row.company))
		seen.add(row.company)
		if row.get("method") == OWN:
			_check_own(row)
		elif row.get("method") == LIABILITY:
			_check_liability(settings, row)


def _rows(settings):
	return [
		tuple(r.get(f) or None for f in FIELDS) for r in (settings and settings.get("company_accounting")) or []
	]


def _check_who(settings):
	before = settings.get_doc_before_save()
	if _rows(settings) != _rows(before) and not ROLES & set(frappe.get_roles()):
		frappe.throw(
			_("Only an Accounts Manager or System Manager can change the accounting for points."),
			frappe.PermissionError,
		)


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
	if _crosses_companies(settings):
		_refuse(
			row,
			_(
				"Points earned in one company can be used in another here, which needs inter-company entries. Liability "
				"accounting does not support that yet."
			),
		)
	_refuse(row, _("Liability accounting is not available yet: nothing would post it. Choose another method."))


def _crosses_companies(settings):
	"""One balance of points usable in more than one company: a shared program, or a provider's own pool."""
	if len({r.company for r in settings.get("program_companies") or []}) > 1:
		return True
	if (settings.get("provider") or "erpnext") == "erpnext":
		return False
	return len({till.company for till in status.till_profiles()}) > 1
