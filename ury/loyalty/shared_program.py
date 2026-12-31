"""One loyalty program across several companies and branches, on top of ERPNext's per-company loyalty.

ERPNext keeps a Loyalty Program, its balance and its ledger (Loyalty Point Entry) per company, and refuses to
redeem a program of another company. URY Loyalty Settings maps the participating companies (and, optionally, only
some of their branches) to one ERPNext Loyalty Program each, with one owner company. Then:

- Membership: the Customer's `loyalty_program` is the owner company's program.
- Earn: every invoice earns in its own company's mapped program (the invoice's `loyalty_program` is set to it before
  validation), so ERPNext's own earn, cancel and GL run unchanged.
- Balance and tier: the sum over every mapped (company, program) pair; the tier uses the owner program's tiers and
  the summed spend.
- Redeem at company B with points earned at company A: before ERPNext checks the balance, URY moves just the missing
  points to B with a pair of Loyalty Point Entries (a negative one at A, redeemed against the earn entry it draws
  from, and a positive one at B with the same expiry). The pair nets to zero across the program and carries no
  purchase amount, so the shared balance and the tier do not change. ERPNext then redeems at B as usual.

Limits (see the PR): the redemption's GL is booked in the redeeming company (its Loyalty Program expense account),
and no inter-company journal is made between the earning and the redeeming company; the transfer entries are the
audit trail to settle that. Points redeemed by a later-cancelled bill go back to the redeeming company's program,
where they stay part of the shared balance.
"""

from dataclasses import dataclass, field

import frappe
from frappe.utils import flt, getdate, today

TRANSFER_TAG = "URY shared program"


@dataclass
class ProgramRow:
	company: str
	loyalty_program: str
	branch: str | None = None
	is_owner: bool = False
	brand: str | None = None
	channel: str | None = None
	category: str | None = None


@dataclass
class SharedProgram:
	"""The mapping from URY Loyalty Settings. Empty rows: no shared program (ERPNext's per-company behaviour)."""

	rows: list = field(default_factory=list)

	@classmethod
	def from_settings(cls, settings):
		rows = []
		for row in (settings.get("program_companies") if settings else None) or []:
			if row.get("company") and row.get("loyalty_program"):
				rows.append(
					ProgramRow(
						company=row.get("company"),
						loyalty_program=row.get("loyalty_program"),
						branch=row.get("branch") or None,
						is_owner=bool(row.get("is_owner")),
						brand=row.get("brand") or None,
						channel=row.get("channel") or None,
						category=row.get("category") or None,
					)
				)
		return cls(rows)

	@property
	def is_shared(self):
		return bool(self.rows)

	@property
	def owner(self):
		owners = [row for row in self.rows if row.is_owner]
		return owners[0] if owners else (self.rows[0] if self.rows else None)

	@property
	def owner_program(self):
		return self.owner.loyalty_program if self.owner else None

	def pairs(self):
		"""Unique (company, program) pairs, the owner first."""
		seen, out = set(), []
		ordered = sorted(self.rows, key=lambda row: not row.is_owner)
		for row in ordered:
			key = (row.company, row.loyalty_program)
			if key not in seen:
				seen.add(key)
				out.append(key)
		return out

	def companies(self):
		return [company for company, _program in self.pairs()]

	def programs(self):
		return {program for _company, program in self.pairs()}

	def program_for(self, company):
		for row_company, program in self.pairs():
			if row_company == company:
				return program
		return None

	def participates(self, company, branch=None):
		"""A company takes part when it is mapped. Rows naming branches limit it to those branches."""
		rows = [row for row in self.rows if row.company == company]
		if not rows:
			return False
		branches = {row.branch for row in rows if row.branch}
		return not branches or not branch or branch in branches

	def is_member_program(self, program):
		return bool(program) and program in self.programs()


def plan_transfers(needed, sources):
	"""Pick the earn entries to draw `needed` points from.

	`sources`: dicts {name, company, loyalty_program, available, expiry_date, loyalty_program_tier}, any order.
	Draws the soonest-expiring points first (the owner's entries first among equal dates, as given). Returns
	[(source, points)]; the total is less than `needed` when the sources do not hold enough.
	"""
	needed = int(needed or 0)
	if needed <= 0:
		return []
	order = sorted(enumerate(sources), key=lambda pair: (str(getdate(pair[1]["expiry_date"])), pair[0]))
	plan = []
	for _idx, source in order:
		if needed <= 0:
			break
		take = min(int(source.get("available") or 0), needed)
		if take > 0:
			plan.append((source, take))
			needed -= take
	return plan


def tier_for(total_spent, rules):
	"""ERPNext's tier rule (loyalty_program.get_loyalty_program_details_with_points) on a summed spend.

	`rules`: [{tier_name, min_spent, collection_factor}]. The lowest tier always applies."""
	tier = None
	for idx, rule in enumerate(sorted(rules or [], key=lambda r: flt(r.get("min_spent")))):
		if idx == 0 or flt(total_spent) >= flt(rule.get("min_spent")):
			tier = rule
		else:
			break
	return tier


# ---- database side -------------------------------------------------------------------------------------------------


def _totals(customer, program, company, on_date):
	from erpnext.accounts.doctype.loyalty_program.loyalty_program import get_loyalty_details

	return get_loyalty_details(customer, program, expiry_date=on_date, company=company)


def balance(shared, customer, company=None, program=None, on_date=None):
	"""{points, total_spent} of the customer: over the shared program when there is one, else one company."""
	on_date = on_date or today()
	pairs = shared.pairs() if shared.is_shared else [(company, program)]
	points = spent = 0
	for pair_company, pair_program in pairs:
		if not pair_program:
			continue
		row = _totals(customer, pair_program, pair_company, on_date)
		points += int(flt(row.get("loyalty_points")))
		spent += flt(row.get("total_spent"))
	return {"points": points, "total_spent": spent}


def tier_name(shared, customer, program, total_spent):
	"""Tier display name from the owner program's tiers (or `program`'s) and the given spend."""
	rules_program = shared.owner_program if shared.is_shared else program
	if not rules_program:
		return None
	rules = frappe.get_all(
		"Loyalty Program Collection",
		filters={"parent": rules_program, "parenttype": "Loyalty Program"},
		fields=["tier_name", "min_spent", "collection_factor"],
	)
	tier = tier_for(total_spent, rules)
	return tier.get("tier_name") if tier else None


def available_entries(customer, company, program, on_date):
	"""Earn entries of one pair with the points not yet redeemed against them."""
	from erpnext.accounts.doctype.loyalty_point_entry.loyalty_point_entry import (
		get_loyalty_point_entries,
		get_redemption_details,
	)

	redeemed = get_redemption_details(customer, program, company)
	out = []
	for entry in get_loyalty_point_entries(customer, program, company, on_date):
		available = int(flt(entry.loyalty_points) + flt(redeemed.get(entry.name)))
		if available > 0:
			out.append(
				{
					"name": entry.name,
					"company": company,
					"loyalty_program": program,
					"available": available,
					"expiry_date": entry.expiry_date,
					"loyalty_program_tier": entry.loyalty_program_tier,
				}
			)
	return out


def local_points(customer, company, program, on_date):
	return int(flt(_totals(customer, program, company, on_date).get("loyalty_points")))


def ensure_local_points(shared, invoice):
	"""Move the points this bill redeems from the other mapped companies to its own, when its company lacks them.

	Idempotent: only the shortfall is moved, so saving the draft again moves nothing. Locks the Customer row so two
	tills redeeming for one member at once cannot both draw the same entries. Returns the points moved.
	"""
	if not (shared.is_shared and invoice.get("redeem_loyalty_points") and invoice.get("loyalty_points")):
		return 0
	company = invoice.company
	program = shared.program_for(company)
	if not program:
		return 0
	on_date = invoice.get("posting_date") or today()
	frappe.db.sql("select name from `tabCustomer` where name=%s for update", invoice.customer)
	needed = int(invoice.loyalty_points) - local_points(invoice.customer, company, program, on_date)
	if needed <= 0:
		return 0
	sources = []
	for pair_company, pair_program in shared.pairs():
		if pair_company == company:
			continue
		sources.extend(available_entries(invoice.customer, pair_company, pair_program, on_date))
	moved = 0
	for source, points in plan_transfers(needed, sources):
		_transfer(invoice, source, points, company, program, on_date)
		moved += points
	return moved


def _transfer(invoice, source, points, company, program, on_date):
	ref = invoice.name if invoice.get("name") and not invoice.is_new() else "draft"
	credit = frappe.get_doc(
		{
			"doctype": "Loyalty Point Entry",
			"company": company,
			"loyalty_program": program,
			"loyalty_program_tier": source.get("loyalty_program_tier"),
			"customer": invoice.customer,
			"loyalty_points": points,
			"purchase_amount": 0,
			# a bill spends only rows of its own type, and ERPNext 16 requires one
			"invoice_type": invoice.doctype,
			"expiry_date": source["expiry_date"],
			"posting_date": on_date,
			"discretionary_reason": f"{TRANSFER_TAG}: from {source['company']} for {ref}"[:140],
		}
	)
	credit.flags.ignore_permissions = True
	credit.insert()
	debit = frappe.get_doc(
		{
			"doctype": "Loyalty Point Entry",
			"company": source["company"],
			"loyalty_program": source["loyalty_program"],
			"loyalty_program_tier": source.get("loyalty_program_tier"),
			"customer": invoice.customer,
			"loyalty_points": -points,
			"purchase_amount": 0,
			"redeem_against": source["name"],
			# Points the earning invoice can no longer take back on cancel name this entry (ERPNext lists them)
			"invoice_type": "Loyalty Point Entry",
			"invoice": credit.name,
			"expiry_date": source["expiry_date"],
			"posting_date": on_date,
			"discretionary_reason": f"{TRANSFER_TAG}: to {company} for {ref}"[:140],
		}
	)
	debit.flags.ignore_permissions = True
	debit.insert()
	return credit.name, debit.name


def refresh_tier(shared, customer, program=None):
	"""Write the shared tier on the Customer (ERPNext writes the tier of one company after each invoice)."""
	if not customer:
		return None
	totals = balance(shared, customer, program=program, company=None)
	name = tier_name(shared, customer, program, totals["total_spent"])
	if name is not None:
		frappe.db.set_value("Customer", customer, "loyalty_program_tier", name, update_modified=False)
	return name
