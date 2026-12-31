"""ERPNext loyalty (Loyalty Program, Loyalty Point Entry) as a URY loyalty provider.

- Member: a Customer with this phone whose `loyalty_program` is the shared program's owner program (or, with no
  shared program, any program of the till's company).
- Balance and tier: summed over the shared program (see ury.loyalty.shared_program); the tier name is the server's.
- Redeem: points are a payment line. apply sets `redeem_loyalty_points`, `loyalty_points` and `loyalty_program` on
  the draft POS Invoice and saves it; ERPNext computes `loyalty_amount`, validates the balance and the bill, posts the
  redemption on submit and reverses it on cancel. make_invoice re-checks the till's claim through the
  `ury_make_invoice_extension` path. There is no code step and no hold: a second till cannot spend the same points
  because the balance is checked again, under a row lock on the Customer, when the bill is saved and submitted.
- Earn: ERPNext's own earn on submit, in the invoice company's mapped program.
- Enrol: sets the Customer's `loyalty_program` (creating the Customer when the phone is new).
"""

import hashlib

import frappe
from frappe import _
from frappe.utils import cint, flt, today

from ury.loyalty import phone as phones
from ury.loyalty import shared_program as sp
from ury.loyalty.provider import (
	BELOW_MINIMUM,
	CONSENT_REQUIRED,
	INSUFFICIENT_POINTS,
	INVALID_POINTS,
	NOT_FOUND,
	REDEEM_CAP_EXCEEDED,
	Capabilities,
	Enrolment,
	LoyaltyError,
	LoyaltyProvider,
	Member,
	Quote,
	Redemption,
	Status,
	Summary,
)


class ERPNextLoyaltyProvider(LoyaltyProvider):
	label = "Loyalty"
	title = "ERPNext loyalty"

	# ---- configuration ---------------------------------------------------------------------------------------------

	@property
	def shared(self):
		if not hasattr(self, "_shared"):
			self._shared = sp.SharedProgram.from_settings(self.settings)
		return self._shared

	def _setting(self, key, default=0):
		return (self.settings.get(key) if self.settings else None) or default

	def program_for(self, company, customer=None):
		"""The Loyalty Program a bill of `company` earns and redeems in."""
		if self.shared.is_shared:
			return self.shared.program_for(company)
		program = frappe.db.get_value("Customer", customer, "loyalty_program") if customer else None
		if program and frappe.db.get_value("Loyalty Program", program, "company") == company:
			return program
		return None

	def enrol_program(self, company):
		"""The program a new member joins: the shared owner's, else the till company's current program."""
		if self.shared.is_shared:
			return self.shared.owner_program
		programs = frappe.get_all(
			"Loyalty Program",
			filters={"company": company, "from_date": ["<=", today()]},
			or_filters=[["to_date", "is", "not set"], ["to_date", ">=", today()]],
			pluck="name",
			order_by="from_date desc",
			limit=1,
		)
		return programs[0] if programs else None

	def bill_points(self, bills):
		out = {}
		redeemed = frappe.get_all(
			"POS Invoice",
			filters={"name": ["in", bills], "redeem_loyalty_points": 1, "loyalty_program": ["is", "set"]},
			fields=["name", "loyalty_points", "loyalty_amount"],
		)
		for bill in redeemed:
			out[bill.name] = {"used": cint(bill.loyalty_points), "value": flt(bill.loyalty_amount), "earned": 0}
		# transfers between the companies of a shared program are not earns: they name a Loyalty Point Entry
		entries = frappe.get_all(
			"Loyalty Point Entry",
			filters={"invoice_type": "POS Invoice", "invoice": ["in", bills], "loyalty_points": [">", 0]},
			fields=["invoice", "loyalty_points"],
		)
		for entry in entries:
			if entry.loyalty_points > 0:
				row = out.setdefault(entry.invoice, {"used": 0, "value": 0.0, "earned": 0})
				row["earned"] += cint(entry.loyalty_points)
		return out

	def outstanding_points(self, company, as_of):
		# ERPNext's own balance: a redemption carries the expiry date of the points it used
		rows = frappe.db.sql(
			"""select customer, loyalty_program, sum(loyalty_points) as points from `tabLoyalty Point Entry`
			where company = %s and posting_date <= %s and expiry_date >= %s group by customer, loyalty_program""",
			(company, as_of, as_of),
			as_dict=True,
		)
		held = [row for row in rows if flt(row.points) > 0]
		factors = {program: self.conversion_factor(program) for program in {row.loyalty_program for row in held}}
		programs = {}
		for row in held:
			program = programs.setdefault(row.loyalty_program, {"points": 0, "point_value": factors[row.loyalty_program]})
			program["points"] += cint(row.points)
		lines = sorted(f"{row.customer}|{row.loyalty_program}|{cint(row.points)}" for row in held)
		return {
			"programs": programs,
			# proves the member balances behind the total without keeping them
			"members_digest": hashlib.sha256("\n".join(lines).encode()).hexdigest(),
			"members": len({row.customer for row in held}),
			"points": sum(cint(row.points) for row in held),
			"value": flt(sum(flt(row.points) * factors[row.loyalty_program] for row in held), 6),
			"currency": frappe.get_cached_value("Company", company, "default_currency"),
		}

	def open_bills(self):
		return frappe.get_all(
			"POS Invoice",
			filters={"docstatus": 0, "redeem_loyalty_points": 1, "loyalty_program": ["is", "set"]},
			pluck="name",
		)

	def missing(self, ctx):
		program = self.enrol_program(ctx.company)
		ready = program and (not self.shared.is_shared or self.shared.program_for(ctx.company))
		if ready:
			return None
		return _(
			"Loyalty is on, but {0} has no active Loyalty Program. Create one in ERPNext, or choose Off in URY "
			"Loyalty Settings."
		).format(ctx.company)

	def is_member(self, customer, company=None):
		program = frappe.db.get_value("Customer", customer, "loyalty_program") if customer else None
		if not program:
			return False
		if self.shared.is_shared:
			return self.shared.is_member_program(program)
		return not company or frappe.db.get_value("Loyalty Program", program, "company") == company

	def conversion_factor(self, program):
		return flt(frappe.db.get_value("Loyalty Program", program, "conversion_factor")) if program else 0.0

	def awards_through_erpnext(self):
		return True

	# ---- contract --------------------------------------------------------------------------------------------------

	def capabilities(self, ctx):
		program = self.program_for(ctx.company) if self.shared.is_shared else self.enrol_program(ctx.company)
		return Capabilities(
			provider_label=self._setting("provider_label", self.label),
			currency_value_per_point=self.conversion_factor(program),
			redeem_mode="tender",
			redeem_requires_code=False,
			code_channels=[],
			holds=False,
			min_points=cint(self._setting("min_redeem_points")),
			max_points=cint(self._setting("max_redeem_points")),
			step=max(cint(self._setting("redeem_step", 1)), 1),
			per_bill_cap=0.0,
			tiers=self._has_tiers(program),
			enrol=bool(cint(self._setting("allow_enrol"))),
			consent_required=bool(cint(self._setting("consent_required"))),
			history=False,
		)

	def _has_tiers(self, program):
		rules_program = self.shared.owner_program if self.shared.is_shared else program
		if not rules_program:
			return False
		return (
			frappe.db.get_value("Loyalty Program", rules_program, "loyalty_program_type")
			== "Multiple Tier Program"
		)

	def lookup(self, phone, ctx):
		customer = phones.find_customer(phone)
		if not customer or not self.is_member(customer, ctx.company):
			return Member(found=False, customer=customer)
		info = self._member_info(customer, ctx)
		return Member(
			found=True,
			customer=customer,
			member_id=customer,
			name=info["name"],
			tier_name=info["tier_name"],
			has_points=info["balance"] > 0,
		)

	def _member_info(self, customer, ctx):
		program = frappe.db.get_value("Customer", customer, "loyalty_program")
		totals = sp.balance(self.shared, customer, company=ctx.company, program=program)
		return {
			"name": frappe.db.get_value("Customer", customer, "customer_name"),
			"balance": max(int(totals["points"]), 0),
			"tier_name": sp.tier_name(self.shared, customer, program, totals["total_spent"]),
			"program": program,
		}

	def summary(self, customer, ctx):
		if not self.is_member(customer, ctx.company):
			raise LoyaltyError(NOT_FOUND, _("This customer is not a loyalty member."))
		info = self._member_info(customer, ctx)
		local = self.program_for(ctx.company, customer)
		return Summary(
			customer=customer,
			member_id=customer,
			balance=info["balance"],
			point_value=self.conversion_factor(local or info["program"]),
			currency=ctx.currency,
			tier_name=info["tier_name"],
		)

	def quote(self, invoice, phone, customer, code, ctx):
		customer = customer or (phones.find_customer(phone) if phone else None) or invoice.get("customer")
		if not customer or not self.is_member(customer, invoice.company):
			raise LoyaltyError(NOT_FOUND, _("This number is not a loyalty member."))
		program = self.program_for(invoice.company, customer)
		if not program or (
			self.shared.is_shared and not self.shared.participates(invoice.company, invoice.get("branch"))
		):
			raise LoyaltyError(NOT_FOUND, _("This till is not part of the loyalty program."))
		info = self._member_info(customer, ctx)
		point_value = self.conversion_factor(program)
		step = max(cint(self._setting("redeem_step", 1)), 1)
		min_points = max(cint(self._setting("min_redeem_points")), 0)
		bill_points = int(self._bill_due(invoice) / point_value + 1e-9) if point_value > 0 else 0
		limits = [info["balance"], bill_points]
		if cint(self._setting("max_redeem_points")):
			limits.append(cint(self._setting("max_redeem_points")))
		most = max(min(limits), 0)
		return Quote(
			balance=info["balance"],
			point_value=point_value,
			min_points=min_points,
			max_points=most - (most % step),
			step=step,
			currency=ctx.currency or invoice.get("currency"),
			redeem_token=None,
			customer=customer,
			member_id=customer,
			name=info["name"],
			tier_name=info["tier_name"],
		)

	@staticmethod
	def _bill_due(invoice):
		"""What the points may pay: the bill's payable total (its own redemption not deducted)."""
		from ury.ury.utils.totals import payable_total

		return payable_total(invoice)

	def check_points(self, quote, points):
		"""Raise the contract error for points this quote does not allow."""
		if points <= 0:
			raise LoyaltyError(INVALID_POINTS, _("Enter the points to use."))
		if points > quote.balance:
			raise LoyaltyError(INSUFFICIENT_POINTS, _("The member does not have that many points."))
		if quote.min_points and points < quote.min_points:
			raise LoyaltyError(
				BELOW_MINIMUM,
				_("That is fewer points than the smallest redemption."),
				min_points=quote.min_points,
			)
		if points > quote.max_points:
			raise LoyaltyError(
				REDEEM_CAP_EXCEEDED,
				_("That is more points than this bill can take."),
				max_points=quote.max_points,
			)
		if quote.step > 1 and points % quote.step:
			raise LoyaltyError(INVALID_POINTS, _("Use the points in steps of {0}.").format(quote.step))

	def apply(self, invoice, points, redeem_token, customer, ctx):
		customer = customer or invoice.get("customer")
		invoice.customer = customer
		self._clear(invoice)  # the bill's own earlier redemption does not count against the new one
		invoice.calculate_taxes_and_totals()
		quote = self.quote(invoice, None, customer, None, ctx)
		self.check_points(quote, int(points))
		self._set(invoice, int(points), quote)
		invoice.flags.ignore_permissions = True
		invoice.save()
		return Redemption(
			points=int(invoice.loyalty_points), amount=flt(invoice.loyalty_amount), redeem_mode="tender"
		)

	def _set(self, invoice, points, quote=None):
		program = self.program_for(invoice.company, invoice.customer)
		invoice.redeem_loyalty_points = 1
		invoice.loyalty_points = points
		invoice.loyalty_program = program
		point_value = quote.point_value if quote else self.conversion_factor(program)
		invoice.loyalty_amount = flt(points * point_value, invoice.precision("loyalty_amount"))

	@staticmethod
	def _clear(invoice):
		invoice.redeem_loyalty_points = 0
		invoice.loyalty_points = 0
		invoice.loyalty_amount = 0

	def remove(self, invoice, ctx):
		if not invoice.get("redeem_loyalty_points") and not invoice.get("loyalty_points"):
			return
		self._clear(invoice)
		invoice.flags.ignore_permissions = True
		invoice.save()

	def status(self, invoice, ctx):
		if not (invoice.get("redeem_loyalty_points") and cint(invoice.get("loyalty_points"))):
			member_phone = None
			if invoice.get("customer") and self.is_member(invoice.customer, invoice.company):
				member_phone = frappe.db.get_value("Customer", invoice.customer, "mobile_no") or None
			return Status(applied=False, phone=member_phone)
		info = self._member_info(invoice.customer, ctx)
		return Status(
			applied=True,
			points=cint(invoice.loyalty_points),
			amount=flt(invoice.loyalty_amount),
			redeem_mode="tender",
			member_id=invoice.customer,
			name=info["name"],
			tier_name=info["tier_name"],
			customer=invoice.customer,
		)

	def enrol(self, phone, name, consent, ctx):
		if cint(self._setting("consent_required")) and not consent:
			raise LoyaltyError(CONSENT_REQUIRED, _("Ask the customer to agree to join first."))
		program = self.enrol_program(ctx.company)
		if not program:
			raise LoyaltyError(NOT_FOUND, _("There is no loyalty program for this company."))
		customer = phones.find_customer(phone)
		already = bool(customer) and self.is_member(customer, ctx.company)
		if not customer:
			customer = self._create_customer(phone, name)
		if not already:
			frappe.db.set_value("Customer", customer, "loyalty_program", program)
		info = self._member_info(customer, ctx)
		return Enrolment(
			ok=True,
			customer=customer,
			member_id=customer,
			pending=False,
			already_member=already,
			tier_name=info["tier_name"],
		)

	@staticmethod
	def _create_customer(phone, name):
		doc = frappe.new_doc("Customer")
		doc.customer_name = (str(name or "").strip() or phones.normalise(phone))[:140]
		doc.customer_type = "Individual"
		doc.mobile_no = phones.normalise(phone)
		doc.flags.ignore_permissions = True
		doc.insert()
		return doc.name

	# ---- invoice hooks ---------------------------------------------------------------------------------------------

	def on_make_invoice(self, invoice, claim, has_claim):
		if not has_claim:
			return  # a reopened dialog: what is on the bill stays and is validated by ERPNext
		points = cint((claim or {}).get("points")) if isinstance(claim, dict) else 0
		if points <= 0:
			self._clear(invoice)
			return
		if cint(invoice.get("loyalty_points")) != points or not invoice.get("redeem_loyalty_points"):
			frappe.throw(_("The points on this bill changed. Apply the points again."), title=_("Loyalty"))
		self._set(invoice, points)

	def on_invoice_validate(self, invoice):
		"""Point the bill at its company's program (earn and redeem), and move shared points it redeems."""
		if invoice.get("is_return") or invoice.get("is_consolidated"):
			return
		customer = invoice.get("customer")
		if not customer:
			return
		if self.shared.is_shared:
			if not self.is_member(customer):
				if invoice.get("loyalty_program") and self.shared.is_member_program(invoice.loyalty_program):
					invoice.loyalty_program = None
				return
			program = self.shared.program_for(invoice.company)
			if not program or not self.shared.participates(invoice.company, invoice.get("branch")):
				# not a participating company or branch: no earn, no redeem here
				invoice.loyalty_program = None
				if invoice.get("redeem_loyalty_points"):
					frappe.throw(_("Loyalty points cannot be used at this branch."), title=_("Loyalty"))
				return
			invoice.loyalty_program = program
			if self._setting("earn_mode", "On Submit") == "Off" and not invoice.get("redeem_loyalty_points"):
				invoice.loyalty_program = None
			sp.ensure_local_points(self.shared, invoice)
		elif not invoice.get("loyalty_program") and self.is_member(customer, invoice.company):
			if self._setting("earn_mode", "On Submit") != "Off" or invoice.get("redeem_loyalty_points"):
				invoice.loyalty_program = frappe.db.get_value("Customer", customer, "loyalty_program")

	def on_invoice_submit(self, invoice):
		if invoice.get("loyalty_program") or invoice.get("redeem_loyalty_points"):
			sp.refresh_tier(self.shared, invoice.customer, invoice.get("loyalty_program"))

	def on_invoice_cancel(self, invoice):
		self.on_invoice_submit(invoice)
