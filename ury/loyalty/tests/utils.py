"""Helpers for the loyalty unit tests (no site needed)."""

import frappe


class FakeDoc(frappe._dict):
	"""A dict with attribute access and the few Document methods the code under test calls."""

	doctype = "POS Invoice"

	def __init__(self, *a, **k):
		super().__init__(*a, **k)
		if self.get("flags") is None:
			self["flags"] = frappe._dict()

	def precision(self, _field):
		return 2

	def is_new(self):
		return not self.get("name")

	def append(self, table, row):
		self.setdefault(table, []).append(frappe._dict(row))

	def set(self, key, value):
		self[key] = value

	def save(self, *a, **k):
		self.saved = self.get("saved", 0) + 1

	def calculate_taxes_and_totals(self):
		pass

	def set_paid_amount(self):
		paid = sum(float(p.amount) for p in self.get("payments") or [])
		if self.get("redeem_loyalty_points"):
			paid += float(self.get("loyalty_amount") or 0)
		self.paid_amount = paid


def settings(**values):
	base = {
		"enabled": 1,
		"provider": "erpnext",
		"earn_mode": "On Submit",
		"fail_mode": "Block payment",
		"redeem_step": 1,
		"program_companies": [],
	}
	base.update(values)
	return frappe._dict(base)


def row(company, program, branch=None, is_owner=0):
	return frappe._dict(company=company, loyalty_program=program, branch=branch, is_owner=is_owner)


# The brand's two branches share one company; each franchise is a company of its own.
BRAND = "Brand Co"
FRANCHISE_1 = "Franchise One LLC"
FRANCHISE_2 = "Franchise Two LLC"
SHARED_ROWS = [
	row(BRAND, "LP Brand", branch="Branch 1", is_owner=1),
	row(BRAND, "LP Brand", branch="Branch 2"),
	row(FRANCHISE_1, "LP F1"),
	row(FRANCHISE_2, "LP F2"),
]
