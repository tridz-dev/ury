"""Staff give, take back and undo ERPNext loyalty points (URY Loyalty Adjustment).

One record per change: who asked, who approved, why, and the Loyalty Point Entry rows it wrote. Rows are only ever
added. Rights, checked here and not on screen:

- System Manager, URY Admin: give, take back, undo, and approve requests.
- URY Manager: gives up to the limit in URY Loyalty Settings; anything else waits for an approver.
- Everyone else: nothing.

A gift is written as a "POS Invoice" row: ERPNext lets a bill spend only rows of its own type. A take back is written
against the rows it draws from (`redeem_against`), as ERPNext does for a redemption, so no balance can go below zero
now or after a row expires. It follows that ERPNext refuses to return or cancel a bill whose earned points were taken
back; rows without a bill are drawn first, and the record names any bill affected.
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
BILLS = ("POS Invoice", "Sales Invoice")


# ---- pure ---------------------------------------------------------------------------------------------------------


def plan_take(rows, points, company, only=None):
	"""Which entries a take back draws from: ([(entry, points)], points that are not there).

	`rows`: the customer's unexpired Loyalty Point Entries of the programme(s), with `points`. `only` limits the draw
	to those entry names. The draw from one entry is limited so that the balance, of its company and in total, stays
	zero or more today and after every earlier expiry."""
	rows = [frappe._dict(r) for r in rows]
	need = int(points)
	spent = {}
	for r in rows:
		if r.points < 0 and r.redeem_against:
			spent[r.redeem_against] = spent.get(r.redeem_against, 0) + r.points

	def bill(r):
		return bool(r.invoice) and r.invoice_type in BILLS

	sources = sorted(
		(r for r in rows if r.points > 0 and (only is None or r.name in only)),
		key=lambda r: (r.company != company, bill(r), getdate(r.expiry_date), r.name),
	)
	plan = []
	for source in sources:
		if need <= 0:
			break
		expiry = getdate(source.expiry_date)
		room = source.points + spent.get(source.name, 0)
		for day in {getdate(r.expiry_date) for r in rows if getdate(r.expiry_date) <= expiry}:
			live = [r for r in rows if getdate(r.expiry_date) >= day]
			room = min(
				room,
				sum(r.points for r in live),
				sum(r.points for r in live if r.company == source.company),
			)
		take = min(need, int(room))
		if take <= 0:
			continue
		plan.append((source, take))
		need -= take
		rows.append(
			frappe._dict(
				company=source.company,
				points=-take,
				expiry_date=source.expiry_date,
				redeem_against=source.name,
			)
		)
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


def _give_limit():
	value = frappe.db.get_singles_dict("URY Loyalty Settings").get("manager_give_limit")
	return DEFAULT_GIVE_LIMIT if value in (None, "") else cint(value)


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


def _live_rows(customer, pairs):
	"""Unexpired entries, read with a lock so that a change committed just before this one is seen."""
	out = []
	for company, program in pairs:
		out.extend(
			frappe.db.sql(
				"""select name, company, loyalty_program, loyalty_points as points, expiry_date, redeem_against,
					invoice_type, invoice, loyalty_program_tier
				from `tabLoyalty Point Entry`
				where customer=%s and loyalty_program=%s and company=%s and expiry_date>=%s and posting_date<=%s
				for update""",
				(customer, program, company, today(), today()),
				as_dict=True,
			)
		)
	return out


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
	return (
		MANAGER_ROLE in _roles()
		and doc.action == GIVE
		and not doc.undo_of
		and cint(doc.points) <= _give_limit()
	)


def approve(name):
	"""Write the points of a requested record. Once: the record and the customer are locked first."""
	doc = _load(name)
	if not _may_post(doc):
		frappe.throw(
			_(
				"A URY Admin or System Manager has to approve this. A URY Manager can give up to {0} points."
			).format(_give_limit()),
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
	"""New points, or the points an undone take back removed, each with the expiry it had."""
	if original:
		parts = [
			(e["company"], e["program"], e["points"], getdate(e["expiry_date"]), e.get("tier"))
			for e in json.loads(original.entries)
			if getdate(e["expiry_date"]) >= _today()
		]
		if not parts:
			frappe.throw(_("Those points have expired since they were taken back."))
	else:
		program = next(program for company, program in pairs if company == doc.company)
		expiry, tier = _give_terms(doc.customer, program)
		parts = [(doc.company, program, cint(doc.points), expiry, tier)]
	out = []
	for company, program, points, expiry, tier in parts:
		name = _insert_entry(_entry_values(doc, company, program, points, expiry, tier))
		out.append(_line(name, company, program, points, expiry, tier))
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
		out.append(
			_line(
				name,
				source.company,
				source.loyalty_program,
				points,
				source.expiry_date,
				source.loyalty_program_tier,
			)
		)
	doc.bills_locked = ", ".join(
		sorted({s.invoice for s, _p in plan if s.invoice and s.invoice_type in BILLS})
	)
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
