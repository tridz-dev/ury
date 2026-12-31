"""Staff give, take back and undo ERPNext loyalty points (URY Loyalty Adjustment).

One record per change: who asked, who approved, why, and the Loyalty Point Entry rows it wrote. Rows are only ever
added. Rights, checked here and not on screen:

- System Manager, URY Admin: give, take back, undo, and approve requests.
- URY Manager: gives alone up to the limits in URY Loyalty Settings (per change and per day), which also covers
  undoing a take back; anything else waits for an approver.
- Everyone else: nothing.

A gift is written as a "POS Invoice" row: ERPNext lets a bill spend only rows of its own type. A take back is written
against the rows it draws from (`redeem_against`), as ERPNext does for a redemption, so no balance can go below zero
now or after a row expires.

A take back never blocks a refund. When the bill those points came from is returned or cancelled, the row is cut to
what the bill still earns (`settle_bill`) and the record says how much could no longer be taken; an undo of the take
back follows the same row. Redemption at URY's till (`redeem`) draws only what is really left in each row; on any
other bill ERPNext writes the rows and `deduct_missing` adds only what it left out.
"""

import json

import frappe
from frappe import _
from frappe.utils import add_days, cint, getdate, now_datetime, today

from ury.loyalty import registry
from ury.loyalty import shared_program as sp

DOCTYPE = "URY Loyalty Adjustment"
GIVE, TAKE = "Give", "Take Back"
REQUESTED, POSTED, REJECTED = "Requested", "Posted", "Rejected"
APPROVER_ROLES = {"System Manager", "URY Admin"}
MANAGER_ROLE = "URY Manager"
DEFAULT_GIVE_LIMIT = 500
DEFAULT_DAY_LIMIT = 1000
BILLS = ("POS Invoice", "Sales Invoice")


# ---- pure ---------------------------------------------------------------------------------------------------------


class _Room:
	"""Balances "from this expiry day on" with two operations, both over the first days: the lowest of them, and a
	draw from all of them. A tree, so that each costs the logarithm of the number of days."""

	def __init__(self, per_day):
		self.size = 1
		while self.size < len(per_day):
			self.size *= 2
		self.low = [float("inf")] * (2 * self.size)
		self.drawn = [0] * (2 * self.size)
		later = 0
		for i in range(len(per_day) - 1, -1, -1):
			later += per_day[i]
			self.low[self.size + i] = later
		for node in range(self.size - 1, 0, -1):
			self.low[node] = min(self.low[2 * node], self.low[2 * node + 1])

	def lowest(self, last):
		"""The lowest balance of days 0..last."""
		node = self.size + last
		lowest = self.low[node]
		while node > 1:
			if node & 1:
				lowest = min(lowest, self.low[node - 1])
			node >>= 1
			lowest -= self.drawn[node]
		return lowest

	def draw(self, last, points):
		"""Take points from days 0..last."""
		low, drawn = self.low, self.drawn
		node = self.size + last
		low[node] -= points
		while node > 1:
			if node & 1:
				low[node - 1] -= points
				drawn[node - 1] += points
			node >>= 1
			low[node] = min(low[2 * node], low[2 * node + 1]) - drawn[node]


def plan_take(rows, points, company, only=None, order=None):
	"""Which entries a take back or redemption draws from: ([(entry, points)], points that are not there).

	`rows`: the customer's unexpired Loyalty Point Entries of the programme(s), with `points`. `only` limits the draw
	to those entry names. The draw from one entry is limited so that the balance, of its company and in total, stays
	zero or more today and after every earlier expiry."""
	rows = [frappe._dict(r) for r in rows]
	need = int(points)
	expiry = [getdate(r.expiry_date) for r in rows]
	days = {day: i for i, day in enumerate(sorted(set(expiry)))}
	spent, total, per_company = {}, [0] * len(days), {}
	for r, day in zip(rows, expiry, strict=True):
		r.day = days[day]
		total[r.day] += r.points
		per_company.setdefault(r.company, [0] * len(days))[r.day] += r.points
		if r.points < 0 and r.redeem_against:
			spent[r.redeem_against] = spent.get(r.redeem_against, 0) + r.points
	total = _Room(total)
	per_company = {name: _Room(values) for name, values in per_company.items()}

	def bill(r):
		return bool(r.invoice) and r.invoice_type in BILLS

	sources = sorted(
		(r for r in rows if r.points > 0 and (only is None or r.name in only)),
		key=order or (lambda r: (r.company != company, bill(r), r.day, r.name)),
	)
	plan = []
	for source in sources:
		if need <= 0:
			break
		own = per_company[source.company]
		room = min(
			source.points + spent.get(source.name, 0), total.lowest(source.day), own.lowest(source.day)
		)
		take = min(need, int(room))
		if take <= 0:
			continue
		plan.append((source, take))
		need -= take
		total.draw(source.day, take)
		own.draw(source.day, take)
	return plan, need


# ---- site ---------------------------------------------------------------------------------------------------------


def _today():
	return getdate(today())


def _user():
	return frappe.session.user


def _roles():
	return set(frappe.get_roles())


def _is_approver():
	return _user() == "Administrator" or bool(_roles() & APPROVER_ROLES)


def _limit(field, default):
	value = frappe.db.get_singles_dict("URY Loyalty Settings").get(field)
	return default if value in (None, "") else cint(value)


def _give_limit():
	return _limit("manager_give_limit", DEFAULT_GIVE_LIMIT)


def _day_limit():
	return _limit("manager_daily_give_limit", DEFAULT_DAY_LIMIT)


def _lock_user(user):
	"""So that two gifts posted at once are both counted against the day."""
	frappe.db.sql("select name from `tabUser` where name=%s for update", user)


def _given_today(user):
	rows = frappe.db.sql(
		"""select coalesce(sum(points_moved), 0) from `tabURY Loyalty Adjustment`
		where action=%s and status=%s and posted_by=%s and posted_on>=%s for update""",
		(GIVE, POSTED, user, today()),
	)
	return cint(rows[0][0])


def _require_erpnext():
	"""Refuse when URY's loyalty is off or another system holds the points, saying where to do it."""
	settings = registry.get_settings()
	if not settings.get("enabled"):
		frappe.throw(
			_("Loyalty is off. Choose ERPNext loyalty in URY Loyalty Settings before changing points."),
			title=_("Loyalty"),
		)
	provider = registry.get_provider(settings)
	if not provider.awards_through_erpnext():
		frappe.throw(
			_("This site uses {0} for loyalty. Give or take back the member's points there.").format(
				provider.title or settings.get("provider")
			),
			title=_("Loyalty"),
		)


def _pairs(customer, company):
	"""The (company, programme) pairs whose points the customer can spend at `company`."""
	shared = sp.SharedProgram.from_settings(registry.get_settings())
	program = frappe.db.get_value("Customer", customer, "loyalty_program")
	if shared.is_shared:
		if shared.is_member_program(program) and shared.program_for(company):
			return shared.pairs()
	elif program and frappe.db.get_value("Loyalty Program", program, "company") == company:
		return [(company, program)]
	frappe.throw(_("This customer is not a loyalty member of {0}.").format(company), title=_("Loyalty"))


def _lock_customer(customer):
	frappe.db.sql("select name from `tabCustomer` where name=%s for update", customer)


def _live_rows(customer, pairs, day=None, lock=True):
	"""Unexpired entries as a bill of `day` sees them. `lock`: read what was committed just before, holding the
	customer's rows until this change is done."""
	day = getdate(day or today())
	out = []
	for company, program in pairs:
		out.extend(
			frappe.db.sql(
				"""select name, company, loyalty_program, loyalty_points as points, expiry_date, redeem_against,
					invoice_type, invoice, loyalty_program_tier, posting_date
				from `tabLoyalty Point Entry`
				where customer=%s and loyalty_program=%s and company=%s and expiry_date>=%s"""
				+ (" for update" if lock else ""),
				(customer, program, company, day),
				as_dict=True,
			)
		)
	# points earned after a back-dated bill are not its to spend, but everything spent since counts against it
	later = {r.name for r in out if r.points > 0 and r.posting_date and getdate(r.posting_date) > day}
	return [r for r in out if r.name not in later and r.redeem_against not in later]


def _give_terms(customer, program):
	"""(expiry date, tier) of points given today, as ERPNext would set them for points earned today."""
	terms = frappe.db.get_value(
		"Loyalty Program", program, ["from_date", "to_date", "expiry_duration"], as_dict=True
	)
	day = _today()
	if (terms.from_date and getdate(terms.from_date) > day) or (
		terms.to_date and getdate(terms.to_date) < day
	):
		frappe.throw(_("Loyalty Program {0} is not running today.").format(program), title=_("Loyalty"))
	tier = frappe.db.get_value("Customer", customer, "loyalty_program_tier")
	return add_days(day, cint(terms.expiry_duration)), tier


def _insert_entry(values):
	doc = frappe.get_doc(dict(values, doctype="Loyalty Point Entry"))
	# no role may create these: the rights are those checked in approve()
	doc.flags.ignore_permissions = True
	doc.insert()
	return doc.name


def _row(name):
	return frappe.db.get_value(
		"Loyalty Point Entry", name, ["name", "loyalty_points as points"], as_dict=True, for_update=True
	)


def _set_row(name, points, redeem_against):
	frappe.db.set_value(
		"Loyalty Point Entry", name, {"loyalty_points": points, "redeem_against": redeem_against}
	)


def _used(name):
	"""Points already drawn from a row."""
	rows = frappe.db.sql(
		"""select coalesce(sum(-loyalty_points), 0) from `tabLoyalty Point Entry`
		where redeem_against=%s and loyalty_points<0 for update""",
		name,
	)
	return cint(rows[0][0])


def _earn_row(doctype, bill):
	"""The row holding what the bill earns now."""
	rows = frappe.db.sql(
		"""select name, loyalty_points as points from `tabLoyalty Point Entry`
		where invoice_type=%s and invoice=%s and loyalty_points>=0 and ifnull(redeem_against, '')=''
		for update""",
		(doctype, bill),
		as_dict=True,
	)
	return rows[0] if rows else None


def _bill_records(customer):
	return frappe.get_all(
		DOCTYPE,
		filters={"customer": customer, "status": POSTED},
		fields=["name", "undo_of", "entries"],
		order_by="creation, name",
	)


def _note_refund(name, points, note):
	frappe.db.set_value(DOCTYPE, name, {"not_collected": points, "refund_note": note})


def _load(name):
	return frappe.get_doc(DOCTYPE, name, for_update=True)


def _save(doc):
	doc.flags.ignore_permissions = True
	frappe.flags.ury_adjust_write = doc.name
	try:
		doc.save()
	finally:
		frappe.flags.ury_adjust_write = None


def _undo_of(name, excluding=None):
	rows = frappe.db.sql(
		"select name from `tabURY Loyalty Adjustment` where undo_of=%s and status!=%s and name!=%s for update",
		(name, REJECTED, excluding or ""),
	)
	return rows[0][0] if rows else None


def _open_bills(customer):
	"""Draft bills with points on them: ERPNext checks the balance again when they are saved."""
	rows = frappe.get_all(
		"POS Invoice",
		filters={"customer": customer, "docstatus": 0, "redeem_loyalty_points": 1},
		fields=["name", "loyalty_points"],
	)
	return [f"{r.name}: {cint(r.loyalty_points)}" for r in rows]


# ---- the change ---------------------------------------------------------------------------------------------------


def check_new(doc):
	"""A record someone is about to make: their right to ask, the mode, the member and the figures."""
	if not (_is_approver() or MANAGER_ROLE in _roles()):
		frappe.throw(_("You cannot give or take back loyalty points."), frappe.PermissionError)
	if doc.action not in (GIVE, TAKE):
		frappe.throw(_("Choose Give or Take Back."))
	if cint(doc.points) <= 0:
		frappe.throw(_("Points must be a positive whole number."))
	if len((doc.reason or "").strip()) < 5:
		frappe.throw(_("Give a reason of at least 5 characters."))
	_require_erpnext()
	_pairs(doc.customer, doc.company)
	if doc.undo_of:
		original = _load(doc.undo_of)
		if (
			original.status != POSTED
			or original.undo_of
			or original.customer != doc.customer
			or original.company != doc.company
			or original.action == doc.action
			or cint(doc.points) != cint(original.points_moved)
		):
			frappe.throw(_("This is not an undo of {0}.").format(doc.undo_of))
		if _undo_of(doc.undo_of, excluding=doc.name):
			frappe.throw(_("{0} already has an undo.").format(doc.undo_of))


def new_undo(name, reason):
	"""The record that undoes a posted one. It still has to be approved."""
	original = _load(name)
	doc = frappe._dict(
		name=None,
		action=TAKE if original.action == GIVE else GIVE,
		customer=original.customer,
		company=original.company,
		points=original.points_moved,
		reason=reason,
		status=REQUESTED,
		requested_by=_user(),
		undo_of=name,
	)
	check_new(doc)
	return doc


def _may_post(doc):
	if _is_approver():
		return True
	# undoing a take back is giving that amount, and needs a second person just when giving it would
	if not (MANAGER_ROLE in _roles() and doc.action == GIVE and cint(doc.points) <= _give_limit()):
		return False
	user = _user()
	_lock_user(user)
	return _given_today(user) + cint(doc.points) <= _day_limit()


def approve(name):
	"""Write the points of a requested record. Once: the record and the customer are locked first."""
	doc = _load(name)
	if not _may_post(doc):
		frappe.throw(
			_(
				"A URY Admin or System Manager has to approve this. A URY Manager can give up to {0} points at a "
				"time and {1} a day."
			).format(_give_limit(), _day_limit()),
			frappe.PermissionError,
		)
	if doc.status != REQUESTED:
		frappe.throw(_("{0} is already {1}.").format(name, doc.status))
	_require_erpnext()
	pairs = _pairs(doc.customer, doc.company)
	_lock_customer(doc.customer)
	original = None
	if doc.undo_of:
		original = _load(doc.undo_of)
		if original.status != POSTED or _undo_of(doc.undo_of, excluding=doc.name):
			frappe.throw(_("{0} cannot be undone, or already has an undo.").format(doc.undo_of))
	if doc.action == GIVE:
		entries = _give(doc, pairs, original)
	else:
		entries = _take(doc, pairs, original)
	user = _user()
	doc.status = POSTED
	doc.entries = json.dumps(entries)
	doc.points_moved = sum(e["points"] for e in entries)
	doc.approved_by = user if user != doc.requested_by else None
	doc.posted_by = user
	doc.posted_on = now_datetime()
	_save(doc)
	return doc


def _entry_values(doc, company, program, points, expiry, tier, against=None):
	return {
		"company": company,
		"loyalty_program": program,
		"loyalty_program_tier": tier,
		"customer": doc.customer,
		"loyalty_points": points,
		"purchase_amount": 0,
		"redeem_against": against,
		"invoice_type": DOCTYPE if points < 0 else "POS Invoice",
		"invoice": doc.name if points < 0 else None,
		"expiry_date": expiry,
		"posting_date": _today(),
		"discretionary_reason": f"{doc.name}: {doc.reason}"[:140],
	}


def _give(doc, pairs, original):
	"""New points, or what an undone take back still holds, each part with the expiry it had."""
	if original:
		parts = []
		for e in json.loads(original.entries):
			held = -cint(_row(e["entry"]).points)  # less than was taken when a refund removed some
			if held > 0 and getdate(e["expiry_date"]) >= _today():
				source = {"restores": e["entry"], "bill": e.get("bill"), "doctype": e.get("doctype")}
				expiry = getdate(e["expiry_date"])
				parts.append((e["company"], e["program"], held, expiry, e.get("tier"), source))
		if not parts:
			frappe.throw(_("Nothing to give back: those points have expired, or a refund has removed them."))
	else:
		program = next(program for company, program in pairs if company == doc.company)
		expiry, tier = _give_terms(doc.customer, program)
		parts = [(doc.company, program, cint(doc.points), expiry, tier, {})]
	out = []
	for company, program, points, expiry, tier, source in parts:
		name = _insert_entry(_entry_values(doc, company, program, points, expiry, tier))
		out.append({**_line(name, company, program, points, expiry, tier), **source})
	return out


def _take(doc, pairs, original):
	only = {e["entry"] for e in json.loads(original.entries)} if original else None
	plan, short = plan_take(_live_rows(doc.customer, pairs), doc.points, doc.company, only)
	there = cint(doc.points) - short
	if original and not there:
		frappe.throw(_("Nothing is left of that gift: it has been used or has expired."))
	if short and not original:
		frappe.throw(
			_("Only {0} points can be taken back from this member now.").format(there), title=_("Loyalty")
		)
	out = []
	for source, points in plan:
		name = _insert_entry(
			_entry_values(
				doc,
				source.company,
				source.loyalty_program,
				-points,
				source.expiry_date,
				source.loyalty_program_tier,
				against=source.name,
			)
		)
		line = _line(
			name,
			source.company,
			source.loyalty_program,
			points,
			source.expiry_date,
			source.loyalty_program_tier,
		)
		if source.invoice and source.invoice_type in BILLS:
			line.update(bill=source.invoice, doctype=source.invoice_type)
		out.append(line)
	doc.open_bills = ", ".join(_open_bills(doc.customer))
	return out


def _line(entry, company, program, points, expiry, tier):
	return {
		"entry": entry,
		"company": company,
		"program": program,
		"points": int(points),
		"expiry_date": str(expiry),
		"tier": tier,
	}


def reject(name):
	"""Turn down a request, or withdraw one's own. Nothing is written to the points."""
	doc = _load(name)
	if not (_is_approver() or (MANAGER_ROLE in _roles() and doc.requested_by == _user())):
		frappe.throw(_("You cannot reject this request."), frappe.PermissionError)
	if doc.status != REQUESTED:
		frappe.throw(_("{0} is already {1}.").format(name, doc.status))
	doc.status = REJECTED
	_save(doc)
	return doc


# ---- bills --------------------------------------------------------------------------------------------------------


def settle_bill(doctype, bill, customer, gone=False):
	"""Cut the take backs of this bill's points to what the bill still earns, and their undo rows with them.

	Called before ERPNext removes the bill's earn row (`gone`) and again after it writes a new one. The figures start
	from what each record first wrote, so cancelling a return puts them back."""

	def of_this_bill(e):
		return (e.get("bill"), e.get("doctype")) == (bill, doctype)

	records = [(r, json.loads(r.entries or "[]")) for r in _bill_records(customer)]
	records = [(r, lines) for r, lines in records if any(map(of_this_bill, lines))]
	if not records:
		return
	_lock_customer(customer)
	earn = None if gone else _earn_row(doctype, bill)
	left = cint(earn.points) if earn else 0
	held = {}
	takes = [(r, lines) for r, lines in records if not r.undo_of]
	for _record, lines in takes:
		for e in filter(of_this_bill, lines):
			held[e["entry"]] = amount = min(cint(e["points"]), left)
			left -= amount
			_set_row(e["entry"], -amount, earn.name if earn else None)
	for record, lines in records:
		if record.undo_of:
			for e in lines:
				if e.get("restores") in held:
					# never below what the guest has already used of it
					_set_row(e["entry"], max(held[e["restores"]], _used(e["entry"])), None)
	for record, lines in takes:
		_record_difference(record.name, lines)


def _record_difference(name, lines):
	gone = {}
	for e in lines:
		if e.get("bill"):
			short = cint(e["points"]) + cint(_row(e["entry"]).points)
			gone[e["bill"]] = gone.get(e["bill"], 0) + short
	note = "\n".join(
		_("Bill {0} was returned or cancelled: {1} of the points taken back had gone with it.").format(
			bill, points
		)
		for bill, points in gone.items()
		if points
	)
	_note_refund(name, sum(gone.values()), note)


def redeem(bill):
	"""Write the redemption rows of a bill of URY's till, drawing only what is left in each row.

	ERPNext adds the points already used back onto a row instead of subtracting them, so a second redemption can draw
	a spent row again and the points return when it expires."""
	_lock_customer(bill.customer)
	plan, short = _redemption_plan(bill, bill.loyalty_points)
	if short:
		_refuse_short(bill, short)
	_write_redemption(bill, plan)


def check_redemption(bill):
	short = _redemption_plan(bill, bill.loyalty_points, lock=False)[1]
	if short:
		_refuse_short(bill, short)


def deduct_missing(bill):
	"""After ERPNext wrote a bill's redemption rows: deduct what the discount used and no row covers (ERPNext 15 and
	early 16 only draw rows of the bill's own type, and say nothing). Never refuses."""
	missing = cint(bill.loyalty_points) - _written(bill.doctype, bill.name)
	if missing <= 0:
		return
	_lock_customer(bill.customer)
	_write_redemption(bill, _redemption_plan(bill, missing)[0])


def _written(doctype, bill):
	rows = frappe.db.sql(
		"""select coalesce(sum(-loyalty_points), 0) from `tabLoyalty Point Entry`
		where invoice_type=%s and invoice=%s and loyalty_points<0 for update""",
		(doctype, bill),
	)
	return cint(rows[0][0])


def _refuse_short(bill, short):
	frappe.throw(
		_("Only {0} points are available to redeem.").format(cint(bill.loyalty_points) - short),
		title=_("Loyalty"),
	)


def _redemption_plan(bill, points, lock=True):
	rows = _live_rows(bill.customer, [(bill.company, bill.loyalty_program)], bill.posting_date, lock)
	return plan_take(
		rows,
		points,
		bill.company,
		only={r.name for r in rows if r.invoice != bill.name},
		order=lambda r: (r.day, r.name),
	)


def _write_redemption(bill, plan):
	for source, points in plan:
		_insert_entry(
			{
				"company": bill.company,
				"loyalty_program": bill.loyalty_program,
				"loyalty_program_tier": source.loyalty_program_tier,
				"customer": bill.customer,
				"invoice_type": bill.doctype,
				"invoice": bill.name,
				"redeem_against": source.name,
				"loyalty_points": -points,
				"purchase_amount": bill.grand_total,
				"expiry_date": source.expiry_date,
				"posting_date": bill.posting_date,
			}
		)
