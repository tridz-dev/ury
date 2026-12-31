"""The points liability in the ledger, for a company that chose "Liability when earned" (ury.loyalty.accounting).

No bill is touched. One Journal Entry brings the liability account to the value of the points outstanding, times the
expected use share: up charges the chosen sales or expense account, down (use, expiry, return, take back) gives it
back. What is posted is read as the balance of the account itself, so a cancelled or reversed journal and a correction
made by hand are all seen: the account is for loyalty points only. A change of account moves the balance. A journal is
never deleted or changed here: a correction is the next journal. Nothing is posted before an accounts role posts the opening
balance (again, if that journal is cancelled or reversed), nothing when the figure cannot be trusted, and a figure of
zero or far below what was posted waits for an accounts role. Leaving the method or switching loyalty off moves nothing
by itself: an accounts role posts the closing entry. Every run keeps its figures in URY Points Liability Run:
ERPNext deletes point entries on a cancel or return, so a past balance cannot be worked out again.
"""

import frappe
from frappe import _
from frappe.utils import add_days, flt, getdate, today
from frappe.utils.number_format import NumberFormat

from ury.loyalty import accounting, registry, status
from ury.loyalty.provider import LoyaltyError

MARK = "ury_points_liability"  # Journal Entry: the date the figure is as of
RUN = "URY Points Liability Run"
FALL = 50  # percent: a fall beyond this waits, unless the company row says otherwise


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
	shared = accounting.sharing(settings, row)
	if shared:
		raise Stop(shared)
	try:
		out = registry.get_provider(settings).outstanding_points(company, as_of)
	except LoyaltyError as error:
		raise Stop(_("The points outstanding of {0} could not be read: {1}").format(company, error.message)) from error
	currency = frappe.get_cached_value("Company", company, "default_currency")
	if out["value"] and out.get("currency") != currency:
		raise Stop(_("The points are valued in {0}, the books of {1} are in {2}.").format(out.get("currency"), company, currency))
	share = flt(row.expected_use_share)
	return {**out, "row": row, "system": system, "share": share,
		"target": flt(flt(out["value"]) * share / 100, _precision(currency))}


def _future(as_of):
	if as_of > getdate(today()):
		return {"status": "stopped", "message": _("{0} is in the future. Post as of today or an earlier day.").format(as_of)}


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


def _lock(company):
	"""One run a company at a time: taken before anything is read, and held until the commit."""
	frappe.db.commit()
	frappe.db.get_value("Company", company, "name", for_update=True)


def run(company, as_of, start=False, opening_account=None, preview=False, confirmed=None):
	"""Bring the ledger of `company` to the outstanding value as of `as_of`. `start` is the explicit opening (or
	re-opening after a change of loyalty system); `preview` posts nothing. `confirmed` is the figure an accounts role
	saw and accepts although it is zero or a sharp fall."""
	as_of = getdate(as_of)
	if _future(as_of):
		return _future(as_of)
	if not preview:
		_lock(company)
	try:
		found = figures(company, as_of)
		row, system = found.pop("row"), found["system"]
		began = _started_with(company)
		if start and began == system:
			start, opening_account = False, None  # open already: an ordinary posting, charged to the row's account
		elif not start:
			if not began:
				raise Stop(_("The opening balance of {0} has not been posted.").format(company))
			if began != system:
				raise Stop(_(
					"The liability of {0} was opened with another loyalty system. An accounts role has to check the "
					"balance and post it again; nothing is moved by itself."
				).format(company))
		dates = _journal_dates(company)
		if as_of in dates and not start:
			return {**found, "status": "exists", "message": _("A journal for {0} exists already.").format(as_of)}
		if any(other > as_of for other in dates):
			raise Stop(_("A journal for a later date than {0} exists.").format(as_of))
	except Stop as stop:
		return {"status": "stopped", "message": str(stop)}
	precision = _company_precision(company)
	posted = _posted(company, row.liability_account)
	lines = plan_lines(found["target"], posted, row.liability_account, opening_account or row.earn_account, precision)
	posting_date = open_day(company, as_of)
	total = flt(sum(posted.values()), precision)
	out = {**found, "posted": total, "lines": lines, "posting_date": posting_date, "opening": start,
		"falls": _falls(row, total, found["target"]),
		# part of the balance this job did not post: a reversal, a correction by hand, or other use of the account
		"other": flt(total - sum(_journalled(company).values()), precision)}
	if preview:
		return {**out, "status": "preview"}
	if out["falls"] and (confirmed is None or flt(confirmed, precision) != found["target"]):
		return {"status": "stopped", "falls": True, "message": _(
			"The points of {0} are worth {1} now, {2} is posted. So large a fall is posted only after an accounts role has "
			"seen it and confirmed."
		).format(company, found["target"], total)}
	before = {"posted_before": total, "ledger_before": ledger_balance(company, row.liability_account, posting_date)}
	journal = None
	if lines:
		remark = _("Loyalty points liability as of {0}: {1} points, {2}% expected to be used.").format(
			as_of, found["points"], found["share"]
		)
		journal = _create(company, as_of, posting_date, lines, remark, row.cost_center)
	if start:
		_start(company, system, journal)
	_snapshot(company, row.liability_account, as_of, posting_date, found, before, journal_entry=journal, opening=start)
	if not journal:
		return {**out, "status": "nothing"}
	return {**out, "status": "posted", "journal_entry": journal}


def _falls(row, posted, target):
	share = flt(row.get("confirm_fall_percent")) or FALL
	return posted > 0 and (target <= 0 or target < posted * (1 - share / 100))


def kept(company):
	"""Whether the company's liability is being kept now: loyalty on and the company on this method."""
	settings = registry.get_settings()
	row = accounting.row_for(settings, company)
	return bool(row and row.method == accounting.LIABILITY and status.mode_of(settings) != status.OFF)


def to_close():
	"""Companies with a balance these journals left that is no longer kept."""
	return [company for company in _companies_posted()
		if not kept(company) and any(flt(v, 6) for v in _posted(company).values())]


def close(company, as_of, account=None, preview=False):
	"""The closing entry: what these journals left on the liability goes back to `account` (the row's charged account
	when none is given). Only for a liability that is no longer kept."""
	as_of = getdate(as_of)
	if _future(as_of):
		return _future(as_of)
	if not preview:
		_lock(company)
	try:
		precision = _company_precision(company)
	except Stop as stop:
		return {"status": "stopped", "message": str(stop)}
	row = accounting.row_for(registry.get_settings(), company)
	account = account or (row.get("earn_account") if row else None)
	posted = {name: value for name, value in _posted(company).items() if flt(value, precision)}
	if kept(company):
		return {"status": "stopped", "message": _(
			"{0} still keeps the liability. Switch loyalty off or change its accounting method first."
		).format(company)}
	if not posted:
		return {"status": "nothing", "message": _("Nothing is left on the liability of {0}.").format(company)}
	if not account:
		return {"status": "stopped", "message": _("Choose the account the balance goes back to.")}
	if any(other > as_of for other in _journal_dates(company)):
		return {"status": "stopped", "message": _("A journal for a later date than {0} exists.").format(as_of)}
	liability = max(posted, key=lambda name: abs(posted[name]))
	lines = plan_lines(0, posted, liability, account, precision)
	posting_date = open_day(company, as_of)
	out = {"lines": lines, "posting_date": posting_date, "posted": flt(sum(posted.values()), precision), "target": 0}
	if preview:
		return {**out, "status": "preview"}
	before = {"posted_before": out["posted"], "ledger_before": ledger_balance(company, liability, posting_date)}
	remark = _("Loyalty points liability closed as of {0}.").format(as_of)
	journal = _create(company, as_of, posting_date, lines, remark, row.cost_center if row else None)
	_start(company, None)
	found = {"system": status.mode_of(registry.get_settings()), "target": 0, "points": 0, "members": 0, "value": 0, "share": 0}
	_snapshot(company, liability, as_of, posting_date, found, before, journal_entry=journal, opening=False)
	return {**out, "status": "posted", "journal_entry": journal}


def run_due(day=None):
	"""Scheduler, daily: companies that post daily up to yesterday, monthly ones up to last month's end."""
	day = getdate(day or today())
	for row in registry.get_settings().get("company_accounting") or []:
		if row.method != accounting.LIABILITY or row.posting not in ("Daily", "Monthly"):
			continue
		as_of = getdate(add_days(day if row.posting == "Daily" else day.replace(day=1), -1))
		try:
			# opened part-way through this period: the journal of a later date already holds it
			if any(other > as_of for other in _journal_dates(row.company)):
				continue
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
	return run(company, as_of or today(), start=True, opening_account=_account_of(company, opening_account), preview=True)


@frappe.whitelist(methods=["POST"])
def post_opening(company, as_of=None, opening_account=None, confirmed=None):
	_may_post()
	return run(company, as_of or today(), start=True, opening_account=_account_of(company, opening_account),
		confirmed=confirmed)


@frappe.whitelist(methods=["POST"])
def post_now(company, as_of=None, confirmed=None):
	"""Run again what the job could not post."""
	_may_post()
	return run(company, as_of or add_days(today(), -1), confirmed=confirmed)


@frappe.whitelist()
def closable():
	frappe.has_permission("URY Loyalty Settings", "read", throw=True)
	return to_close()


@frappe.whitelist()
def preview_closing(company, as_of=None, account=None):
	frappe.has_permission("URY Loyalty Settings", "read", throw=True)
	return close(company, as_of or today(), account=_account_of(company, account), preview=True)


@frappe.whitelist(methods=["POST"])
def post_closing(company, as_of=None, account=None):
	_may_post()
	return close(company, as_of or today(), account=_account_of(company, account))


def _may_post():
	settings = frappe.get_doc("URY Loyalty Settings")
	if not settings.has_permlevel_access_to("company_accounting", permission_type="write"):
		frappe.throw(_("You may not change the accounting for points."), frappe.PermissionError)
	frappe.has_permission("Journal Entry", "submit", throw=True)


def _account_of(company, account):
	"""The account chosen for an opening or closing balance; the row's own when none is given."""
	if not account:
		return None
	found = frappe.db.get_value("Account", account, ["company", "is_group", "root_type"], as_dict=True)
	if not found or found.company != company or found.is_group or found.root_type not in ("Income", "Expense", "Equity"):
		frappe.throw(_("Choose an income, expense or equity account of {0}.").format(company))
	return account


# ---- the books -------------------------------------------------------------------------------------------------


def _started_with(company):
	"""The loyalty system the liability was opened with, or None: not opened, or the opening journal was cancelled or
	reversed, so it has to be confirmed again."""
	system, _sep, journal = (frappe.db.get_default(f"{MARK}:{company}") or "").partition("|")
	if journal and (
		frappe.db.get_value("Journal Entry", journal, "docstatus") != 1
		or frappe.db.exists("Journal Entry", {"reversal_of": journal, "docstatus": 1})
	):
		return None
	return system or None


def _start(company, system, journal=None):
	frappe.db.set_default(f"{MARK}:{company}", f"{system}|{journal or ''}" if system else "")


def ledger_balance(company, account, as_of=None):
	"""The account's balance in the books, whoever posted it; up to `as_of` when given."""
	query = "select sum(credit - debit) from `tabGL Entry` where company = %s and account = %s and is_cancelled = 0"
	values = (company, account)
	if as_of:
		query, values = query + " and posting_date <= %s", (*values, as_of)
	return flt(frappe.db.sql(query, values)[0][0])


def _snapshot(company, liability_account, as_of, posting_date, found, before, journal_entry, opening):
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
		"liability_account": liability_account,
		"points": found["points"],
		"members": found["members"],
		"value": found["value"],
		"currency": found.get("currency"),
		"share": found["share"],
		"posted": flt(found["target"] - before["posted_before"], _company_precision(company)) if journal_entry else 0,
		"journal_entry": journal_entry,
		"opening": int(bool(opening)),
		"programs": frappe.as_json(found.get("programs") or {}),
		"members_digest": found.get("members_digest"),
	}).insert(ignore_permissions=True)


def _precision(currency):
	"""The decimals of the currency, when the journal keeps them: ERPNext rounds a journal by the site's settings."""
	kept = frappe.get_precision("Journal Entry Account", "debit_in_account_currency", currency=currency)
	number_format = frappe.db.get_value("Currency", currency, "number_format")
	needed = NumberFormat.from_string(number_format).precision if number_format else kept
	if kept < needed:
		raise Stop(_(
			"{0} has {1} decimals, but journals on this site are rounded to {2}. Set the currency precision in System "
			"Settings first."
		).format(currency, needed, kept))
	return needed


def _company_precision(company):
	return _precision(frappe.get_cached_value("Company", company, "default_currency"))


def _journal_dates(company):
	"""The dates of this job's journals that still stand: submitted and not reversed."""
	return [getdate(row[0]) for row in frappe.db.sql(
		f"""select {MARK} from `tabJournal Entry` where company = %s and docstatus = 1 and {MARK} is not null
		and name not in (select reversal_of from `tabJournal Entry` where docstatus = 1 and reversal_of is not null)""",
		(company,),
	)]


def _companies_posted():
	return sorted(row[0] for row in frappe.db.sql(
		f"select distinct company from `tabJournal Entry` where {MARK} is not null and docstatus > 0"
	))


def _posted(company, account=None):
	"""{liability account: its balance in the books} for every account this job has used, and `account`."""
	used = {row[0] for row in frappe.db.sql(
		f"""select distinct line.account from `tabJournal Entry Account` line
		join `tabJournal Entry` entry on entry.name = line.parent join `tabAccount` account on account.name = line.account
		where entry.company = %s and entry.docstatus > 0 and entry.{MARK} is not null and account.root_type = 'Liability'""",
		(company,),
	)}
	if account:
		used.add(account)
	return {name: ledger_balance(company, name) for name in sorted(used)}


def _journalled(company):
	"""{liability account: what this job's submitted journals put on it}, to show what else is on the account."""
	return dict(frappe.db.sql(
		f"""select line.account, sum(line.credit - line.debit) from `tabJournal Entry Account` line
		join `tabJournal Entry` entry on entry.name = line.parent join `tabAccount` account on account.name = line.account
		where entry.company = %s and entry.docstatus = 1 and entry.{MARK} is not null and account.root_type = 'Liability'
		group by line.account""",
		(company,),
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
	others = [frappe.db.sql(
		"select max(period_end_date) from `tabPeriod Closing Voucher` where company = %s and docstatus = 1", (company,)
	)[0][0]]
	if frappe.db.has_column("Company", "accounts_frozen_till_date"):
		others.append(frappe.db.get_value("Company", company, "accounts_frozen_till_date"))
	ends += [getdate(end) for end in others if end and getdate(end) >= day]
	return max(ends) if ends else None


def _create(company, as_of, posting_date, lines, remark, cost_center=None):
	if posting_date != as_of:
		remark += " " + _("The books are closed for {0}, so this is posted on {1}.").format(as_of, posting_date)
	cost_center = cost_center or frappe.get_cached_value("Company", company, "cost_center")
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
