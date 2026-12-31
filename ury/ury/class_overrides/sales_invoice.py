import frappe
from erpnext.accounts.doctype.sales_invoice.sales_invoice import SalesInvoice
from erpnext.accounts.utils import get_account_currency
from frappe import _
from frappe.utils import flt

from ury.loyalty import accounting, booking
from ury.loyalty.bill_points import ErpnextPoints


class CustomSalesInvoice(ErpnextPoints, SalesInvoice):
	def before_submit(self):
		parent_before_submit = getattr(super(), "before_submit", None)
		if parent_before_submit:
			parent_before_submit()

		if self.get("is_consolidated") and not self.get("ury_pos_discount_account"):
			self.set_ury_pos_discount_account()
		if self.get("is_consolidated") and not self.get("ury_loyalty_discount_account"):
			self.set_ury_loyalty_discount_account()

	def set_ury_loyalty_discount_account(self):
		"""Store where this invoice books points taken as a discount, when URY Loyalty Settings asks for their own
		account. Fixed at submit like the POS discount account; never throws, so POS closing does not fail."""
		try:
			settings = frappe.get_cached_doc("URY Loyalty Settings")
			row = accounting.row_for(settings, self.get("company"))
			if not row or row.get("method") != accounting.OWN:
				return
			if not booking.points_ratios({i.get("pos_invoice") for i in self.get("items") if i.get("pos_invoice")}):
				return
			account = row.get("expense_account")
			valid, reason = is_valid_pos_discount_account(account, self.get("company"))
			if not valid:
				frappe.log_error(
					title="Loyalty account not used",
					message=f"Loyalty account {account} for company {self.get('company')}: {reason}",
				)
				return
			self.ury_loyalty_discount_account = account
			cost_center = row.get("cost_center")
			if cost_center and frappe.db.get_value("Cost Center", cost_center, "company") == self.get("company"):
				self.ury_loyalty_discount_cost_center = cost_center
		except Exception:
			frappe.log_error(title="Loyalty account not used", message=frappe.get_traceback())

	def set_ury_pos_discount_account(self):
		"""Store the POS Profile Cash Discount Account on the consolidated invoice.

		Never throws: a missing or invalid account is logged and left unset, so
		POS closing does not fail. The account is fixed at submit so that GL
		reposts do not pick up later changes to the POS Profile.
		"""
		try:
			accounts = get_pos_discount_accounts(self.get("items"))
			if not accounts:
				return
			if len(accounts) > 1:
				frappe.log_error(
					title="POS discount account not set",
					message=f"{len(accounts)} distinct POS Discount Accounts found for {self.get('company')}: "
					+ ", ".join(sorted(accounts)),
				)
				return

			account = accounts.pop()
			valid, reason = is_valid_pos_discount_account(account, self.get("company"))
			if not valid:
				frappe.log_error(
					title="POS discount account not set",
					message=f"POS Discount Account {account} is invalid for company {self.get('company')}: {reason}",
				)
				return

			self.ury_pos_discount_account = account
		except Exception:
			frappe.log_error(title="POS discount account not set", message=frappe.get_traceback())

	def make_discount_gl_entries(self, gl_entries, *args):
		# Newer ERPNext 16 releases also pass deferred_return_items; 16.54 and
		# older neither pass nor accept it. Hand on exactly what we were given.
		super().make_discount_gl_entries(gl_entries, *args)
		self.make_pos_discount_gl_entries(gl_entries, *args)

	def make_pos_discount_gl_entries(self, gl_entries, deferred_return_items=None):
		"""Book POS invoice discounts on a consolidated Sales Invoice.

		ERPNext consolidates POS invoices at their discounted net amounts and
		drops the invoice discount, so income is booked net. For each item
		carried from a discounted POS invoice, debit the invoice's POS Discount
		Account and credit the item's income account by the item's share of the
		discount. The part of it that loyalty points paid goes to the loyalty
		account instead, when the invoice has one. Totals, taxes and outstanding
		are unchanged; each pair of lines balances.
		"""
		discount_account = self.get("ury_pos_discount_account")
		loyalty_account = self.get("ury_loyalty_discount_account")
		if not self.get("is_consolidated") or not (discount_account or loyalty_account):
			return

		shares = get_pos_discount_shares(self.get("items"))
		if not shares:
			return

		ratios = (
			booking.points_ratios({i.get("pos_invoice") for i in self.get("items") if i.get("pos_invoice")})
			if loyalty_account
			else {}
		)
		for item in self.get("items"):
			amount = shares.get(item.get("pos_invoice_item"))
			if not amount:
				continue
			precision = item.precision("net_amount")
			points = flt(amount * ratios.get(item.get("pos_invoice"), 0), precision) if loyalty_account else 0
			if points:
				cost_center = self.get("ury_loyalty_discount_cost_center") or item.cost_center
				self.append_discount_lines(gl_entries, item, loyalty_account, cost_center, points, deferred_return_items)
			rest = flt(amount - points, precision)
			if discount_account and rest:
				self.append_discount_lines(
					gl_entries, item, discount_account, item.cost_center, rest, deferred_return_items
				)

	def append_discount_lines(self, gl_entries, item, account, cost_center, amount, deferred_return_items=None):
		income_account = self.get_pos_discount_income_account(item, deferred_return_items)
		for side, line_account, line_cost_center in (
			("debit", account, cost_center),
			("credit", income_account, item.cost_center),
		):
			gl_entries.append(
				self.get_gl_dict(
					{
						"account": line_account,
						"against": self.customer,
						side: flt(amount * self.get("conversion_rate"), item.precision("net_amount")),
						f"{side}_in_transaction_currency": flt(amount, item.precision("net_amount")),
						"cost_center": line_cost_center,
						"project": item.project or self.project,
					},
					get_account_currency(line_account),
					item=item,
				)
			)

	def get_pos_discount_income_account(self, item, deferred_return_items=None):
		if hasattr(self, "get_item_income_account"):
			return self.get_item_income_account(item, deferred_return_items)
		# ERPNext 16.54 and older apply this rule inline when they book the income line.
		if not item.get("enable_deferred_revenue") or self.get("is_return"):
			return item.income_account
		return item.deferred_revenue_account


def get_pos_discount_shares(items):
	"""Map POS Invoice Item name -> distributed discount amount for the given
	Sales Invoice items, keeping only rows with a non-zero discount share."""
	pos_item_names = [i.get("pos_invoice_item") for i in items or [] if i.get("pos_invoice_item")]
	if not pos_item_names:
		return {}

	pii = frappe.qb.DocType("POS Invoice Item")
	rows = (
		frappe.qb.from_(pii)
		.select(pii.name, pii.distributed_discount_amount)
		.where(pii.name.isin(pos_item_names))
		.where(pii.distributed_discount_amount != 0)
	).run(as_dict=True)

	return {r.name: flt(r.distributed_discount_amount) for r in rows}


def get_pos_discount_accounts(items):
	"""Return the distinct non-empty Cash Discount Accounts of the POS Profiles
	behind the POS invoices referenced by the Sales Invoice items."""
	pos_invoice_names = list({i.get("pos_invoice") for i in items or [] if i.get("pos_invoice")})
	if not pos_invoice_names:
		return set()

	pi = frappe.qb.DocType("POS Invoice")
	pp = frappe.qb.DocType("POS Profile")
	rows = (
		frappe.qb.from_(pi)
		.join(pp).on(pp.name == pi.pos_profile)
		.select(pp.cash_discount_account)
		.distinct()
		.where(pi.name.isin(pos_invoice_names))
		.where(pp.cash_discount_account.isnotnull())
		.where(pp.cash_discount_account != "")
	).run(as_dict=True)

	return {r.cash_discount_account for r in rows}


def is_valid_pos_discount_account(account, company):
	"""Return (True, "") if the account can receive POS discount postings for
	the company, otherwise (False, reason)."""
	acc = frappe.db.get_value(
		"Account",
		account,
		["company", "is_group", "disabled", "account_currency"],
		as_dict=True,
	)
	if not acc:
		return False, _("does not exist")
	if acc.company != company:
		return False, _("belongs to company {0}").format(acc.company)
	if acc.is_group:
		return False, _("is a group account")
	if acc.disabled:
		return False, _("is disabled")

	company_currency = frappe.get_cached_value("Company", company, "default_currency")
	if acc.account_currency != company_currency:
		return False, _("currency {0} is not the company currency {1}").format(
			acc.account_currency, company_currency
		)
	return True, ""
