"""The points liability in the ledger, for a company that chose "Liability when earned" (ury.loyalty.accounting).

No bill is touched. One Journal Entry brings the liability account to the value of the points outstanding, times the
expected use share: up charges the chosen sales or expense account, down (use, expiry, return, take back) gives it
back. A change of liability account moves what was posted. A journal is never deleted or changed here: a correction is
the next journal, and a cancelled one no longer counts. Nothing is posted before an accounts role posts the opening
balance, and nothing when the figure cannot be trusted. Every run keeps its figures in URY Points Liability Run:
ERPNext deletes point entries on a cancel or return, so a past balance cannot be worked out again.
"""

import frappe
from frappe import _
from frappe.utils import add_days, flt, get_last_day, getdate, today

from ury.loyalty import accounting, registry, status
from ury.loyalty.provider import LoyaltyError

MARK = "ury_points_liability"  # Journal Entry: the date the figure is as of
RUN = "URY Points Liability Run"


class Stop(Exception):
	"""Nothing can be posted; the message says why."""


def figures(company, as_of):
	"""{row, system, members, points, value, currency, share, target} of a company that books the liability."""
	settings = registry.get_settings()
	row = accounting.row_for(settings, company)
	if not row or row.method != accounting.LIABILITY:
		raise Stop(_("{0} does not book a points liability.").format(company))
	system = status.mode_of(settings)
	if system == status.OFF:
		raise Stop(_("Loyalty is off, so the points outstanding are not read. Nothing is posted for {0}.").format(company))
	if accounting._crosses_companies(settings):
		raise Stop(_("Points can be used across companies here, which this accounting does not support."))
	try:
		out = registry.get_provider(settings).outstanding_points(company, as_of)
	except LoyaltyError as error:
		raise Stop(_("The points outstanding of {0} could not be read: {1}").format(company, error.message)) from error
	currency = frappe.get_cached_value("Company", company, "default_currency")
	if out["value"] and out.get("currency") != currency:
		raise Stop(_("The points are valued in {0}, the books of {1} are in {2}.").format(out.get("currency"), company, currency))
	share = flt(row.expected_use_share)
	return {**out, "row": row, "system": system, "share": share,
		"target": flt(flt(out["value"]) * share / 100, _precision())}


def plan_lines(target, posted, liability_account, earn_account, precision=2):
	"""Journal lines that leave `target` on the liability account and nothing on any earlier one. Balanced."""
	changes = {account: -amount for account, amount in posted.items() if account != liability_account}
	changes[liability_account] = target - posted.get(liability_account, 0)
	lines = []
	for account, change in changes.items():
		change = flt(change, precision)
		if change:
			lines.append({"account": account, "debit": max(-change, 0), "credit": max(change, 0)})
	total = flt(sum(line["credit"] - line["debit"] for line in lines), precision)
	if total:
		lines.append({"account": earn_account, "debit": max(total, 0), "credit": max(-total, 0)})
	return lines


def open_day(company, day):
	"""The first day from `day` on which the books take a journal."""
	while True:
		until = _closed_until(company, day)
		if not until:
			return day
		day = getdate(add_days(until, 1))


def run(company, as_of, start=False, opening_account=None, preview=False):
	"""Bring the ledger of `company` to the outstanding value as of `as_of`. `start` is the explicit opening (or
	re-opening after a change of loyalty system); `preview` posts nothing."""
	as_of = getdate(as_of)
	if not preview:
		# one run a company at a time: the lock is taken before anything is read, and held until the commit
		frappe.db.commit()
		frappe.db.get_value("Company", company, "name", for_update=True)
	try:
		found = figures(company, as_of)
		row, system = found.pop("row"), found["system"]
		if not start:
			began = _started_with(company)
			if not began:
				raise Stop(_("The opening balance of {0} has not been posted.").format(company))
			if began != system:
				raise Stop(_(
					"The liability of {0} was opened with another loyalty system. An accounts role has to check the "
					"balance and post it again; nothing is moved by itself."
				).format(company))
		dates = _journal_dates(company)
		if as_of in dates:
			return {**found, "status": "exists", "message": _("A journal for {0} exists already.").format(as_of)}
		if any(other > as_of for other in dates):
			raise Stop(_("A journal for a later date than {0} exists.").format(as_of))
	except Stop as stop:
		return {"status": "stopped", "message": str(stop)}
	posted = _posted(company)
	lines = plan_lines(found["target"], posted, row.liability_account, opening_account or row.earn_account, _precision())
	posting_date = open_day(company, as_of)
	out = {**found, "posted": flt(sum(posted.values()), _precision()), "lines": lines, "posting_date": posting_date}
	if preview:
		return {**out, "status": "preview"}
	if start:
		_start(company, system)
	before = {"posted_before": out["posted"], "ledger_before": ledger_balance(company, row.liability_account, posting_date)}
	if not lines:
		_snapshot(company, row, as_of, posting_date, found, before, journal_entry=None, opening=start)
		return {**out, "status": "nothing"}
	remark = _("Loyalty points liability as of {0}: {1} points, {2}% expected to be used.").format(
		as_of, found["points"], found["share"]
	)
	if posting_date != as_of:
		remark += " " + _("The books are closed for {0}, so this is posted on {1}.").format(as_of, posting_date)
	journal = _create(company, row, as_of, posting_date, lines, remark)
	_snapshot(company, row, as_of, posting_date, found, before, journal_entry=journal, opening=start)
	return {**out, "status": "posted", "journal_entry": journal}


def run_due(day=None):
	"""Scheduler, daily: companies that post daily up to yesterday, monthly ones up to last month's end."""
	day = getdate(day or today())
	for row in registry.get_settings().get("company_accounting") or []:
		if row.method != accounting.LIABILITY or row.posting not in ("Daily", "Monthly"):
			continue
		as_of = getdate(add_days(day if row.posting == "Daily" else day.replace(day=1), -1))
		try:
			out = run(row.company, as_of)
			if out["status"] == "stopped":
				frappe.log_error(title="ury loyalty: points liability not posted", message=out["message"])
			frappe.db.commit()
		except Exception:
			frappe.db.rollback()
			frappe.log_error(title=f"ury loyalty: points liability of {row.company} not posted")
			frappe.db.commit()


# ---- the accounts role's actions -------------------------------------------------------------------------------


@frappe.whitelist()
def preview(company, as_of=None, opening_account=None):
	frappe.has_permission("URY Loyalty Settings", "read", throw=True)
	return run(company, as_of or today(), start=True, opening_account=_opening(company, opening_account), preview=True)


@frappe.whitelist(methods=["POST"])
def post_opening(company, as_of=None, opening_account=None):
	_may_post()
	return run(company, as_of or today(), start=True, opening_account=_opening(company, opening_account))


@frappe.whitelist(methods=["POST"])
def post_now(company, as_of=None):
	"""Run again what the job could not post."""
	_may_post()
	return run(company, as_of or add_days(today(), -1))


def _may_post():
	settings = frappe.get_doc("URY Loyalty Settings")
	if not settings.has_permlevel_access_to("company_accounting", permission_type="write"):
		frappe.throw(_("You may not change the accounting for points."), frappe.PermissionError)
	frappe.has_permission("Journal Entry", "submit", throw=True)


def _opening(company, account):
	"""The account an opening balance is charged to; the row's own when none is given."""
	if not account:
		return None
	found = frappe.db.get_value("Account", account, ["company", "is_group", "root_type"], as_dict=True)
	if not found or found.company != company or found.is_group or found.root_type not in ("Income", "Expense", "Equity"):
		frappe.throw(_("Choose an income, expense or equity account of {0}.").format(company))
	return account


# ---- the books -------------------------------------------------------------------------------------------------


def _started_with(company):
	return frappe.db.get_default(f"{MARK}:{company}")


def _start(company, system):
	frappe.db.set_default(f"{MARK}:{company}", system)


def ledger_balance(company, account, as_of):
	"""The account's balance in the books, whoever posted it."""
	return flt(frappe.db.sql(
		"""select sum(credit - debit) from `tabGL Entry`
		where company = %s and account = %s and is_cancelled = 0 and posting_date <= %s""",
		(company, account, as_of),
	)[0][0])


def _snapshot(company, row, as_of, posting_date, found, before, journal_entry, opening):
	"""What the run read and did, for an auditor. A repeated run that posts nothing adds no second copy."""
	values = {"company": company, "as_of": as_of, "target": found["target"]}
	if not journal_entry and frappe.db.exists(RUN, values):
		return
	frappe.get_doc({
		"doctype": RUN,
		**values,
		**before,
		"posting_date": posting_date,
		"loyalty_system": found["system"],
		"liability_account": row.liability_account,
		"points": found["points"],
		"members": found["members"],
		"value": found["value"],
		"currency": found.get("currency"),
		"share": found["share"],
		"posted": flt(found["target"] - before["posted_before"], _precision()) if journal_entry else 0,
		"journal_entry": journal_entry,
		"opening": int(bool(opening)),
		"programs": frappe.as_json(found.get("programs") or {}),
		"members_digest": found.get("members_digest"),
	}).insert(ignore_permissions=True)


def _precision():
	return frappe.get_precision("Journal Entry Account", "debit_in_account_currency") or 2


def _journal_dates(company):
	return [
		getdate(day)
		for day in frappe.get_all("Journal Entry", {"company": company, "docstatus": 1, MARK: ["is", "set"]}, pluck=MARK)
	]


def _posted(company):
	"""{liability account: what this job's submitted journals left on it}."""
	return dict(frappe.db.sql(
		f"""select line.account, sum(line.credit - line.debit) from `tabJournal Entry Account` line
		join `tabJournal Entry` entry on entry.name = line.parent join `tabAccount` account on account.name = line.account
		where entry.company = %s and entry.docstatus = 1 and entry.{MARK} is not null and account.root_type = 'Liability'
		group by line.account""",
		company,
	))


def _closed_until(company, day):
	"""The last closed day of whatever closes `day` for a Journal Entry, or None."""
	periods = frappe.db.sql(
		"""select period.end_date from `tabAccounting Period` period join `tabClosed Document` closed on closed.parent = period.name
		where period.company = %s and ifnull(period.disabled, 0) = 0 and closed.closed = 1
		and closed.document_type = 'Journal Entry' and %s between period.start_date and period.end_date""",
		(company, day),
	)
	ends = [getdate(row[0]) for row in periods]
	others = [frappe.db.get_value("Period Closing Voucher", {"company": company, "docstatus": 1}, [{"MAX": "period_end_date"}])]
	if frappe.db.has_column("Company", "accounts_frozen_till_date"):
		others.append(frappe.db.get_value("Company", company, "accounts_frozen_till_date"))
	ends += [getdate(end) for end in others if end and getdate(end) >= day]
	return max(ends) if ends else None


def _create(company, row, as_of, posting_date, lines, remark):
	cost_center = row.cost_center or frappe.get_cached_value("Company", company, "cost_center")
	accounts = []
	for line in lines:
		values = {"account": line["account"], "debit_in_account_currency": line["debit"],
			"credit_in_account_currency": line["credit"]}
		if frappe.get_cached_value("Account", line["account"], "report_type") == "Profit and Loss":
			values["cost_center"] = cost_center
		accounts.append(values)
	entry = frappe.get_doc({"doctype": "Journal Entry", "voucher_type": "Journal Entry", "company": company,
		"posting_date": posting_date, "user_remark": remark, MARK: as_of, "accounts": accounts})
	entry.insert()
	entry.submit()
	return entry.name
