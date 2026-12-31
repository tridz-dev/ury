"""Accounting for points, per company: which choice applies and what the settings refuse."""

import json
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import frappe

from ury.loyalty import accounting
from ury.loyalty.tests.utils import FakeDoc, row, settings

ACCOUNTS = {
	"Loyalty - A": ("A", "Expense", "Profit and Loss", ""),
	"Points Owed - A": ("A", "Liability", "Balance Sheet", ""),
	"Creditors - A": ("A", "Liability", "Balance Sheet", "Payable"),
	"Sales Returns - A": ("A", "Income", "Profit and Loss", ""),
	"Loyalty - B": ("B", "Expense", "Profit and Loss", ""),
}


def account(doctype, name, fields, as_dict=False):
	if name not in ACCOUNTS:
		return None
	company, root_type, report_type, account_type = ACCOUNTS[name]
	return frappe._dict(company=company, root_type=root_type, report_type=report_type, account_type=account_type,
		is_group=0, disabled=0, account_currency="INR")


def line(method=accounting.DISCOUNT, company="A", **values):
	return frappe._dict(idx=1, company=company, method=method, **values)


def own(**values):
	return line(accounting.OWN, **{"expense_account": "Loyalty - A", **values})


def owed(**values):
	return line(accounting.LIABILITY, **{"liability_account": "Points Owed - A", "earn_account": "Sales Returns - A",
		"expected_use_share": 100, **values})


def doc(*lines, **values):
	out = FakeDoc(settings(company_accounting=list(lines), **values))
	return out


class TestAccounting(unittest.TestCase):
	def check(self, settings_doc, tills=("A",), programs=()):
		with (
			patch.object(accounting.frappe, "db", MagicMock(get_value=MagicMock(side_effect=account))),
			patch.object(accounting.frappe, "get_cached_value", return_value="INR"),
			patch.object(accounting.frappe, "get_all", return_value=list(programs)),
			patch.object(accounting.frappe, "throw", side_effect=lambda m, *a, **k: (_ for _ in ()).throw(ValueError(m))),
			patch.object(accounting, "_", side_effect=str),
			patch.object(accounting.registry, "get_provider", return_value=MagicMock(earning_companies=lambda: set())),
			patch.object(accounting.status, "till_profiles", return_value=[frappe._dict(company=c) for c in tills]),
		):
			accounting.validate(settings_doc)

	def refused(self, text, settings_doc, **kw):
		with self.assertRaises(ValueError) as error:
			self.check(settings_doc, **kw)
		self.assertIn(text, str(error.exception))

	def test_a_company_without_a_row_takes_points_as_a_discount(self):
		s = settings(company_accounting=[own()])
		self.assertEqual(accounting.method_of(s, "A"), accounting.OWN)
		self.assertEqual(accounting.method_of(s, "B"), accounting.DISCOUNT)
		self.assertEqual(accounting.method_of(settings(), "A"), accounting.DISCOUNT)

	def test_own_account_needs_a_usable_account_of_that_company(self):
		self.check(doc(own()))
		self.check(doc(line()))
		self.refused("belongs to company", doc(own(expense_account="Loyalty - B")))
		self.refused("Loyalty Account", doc(own(expense_account=None)))
		self.refused("expense account", doc(own(expense_account="Points Owed - A")))

	def test_one_row_a_company(self):
		self.refused("one row", doc(own(), line()))

	def test_liability_accounts_and_share_are_checked(self):
		self.refused("liability account", doc(owed(liability_account="Loyalty - A")))
		self.refused("receivable or payable", doc(owed(liability_account="Creditors - A")))
		self.refused("sales or an expense", doc(owed(earn_account="Points Owed - A")))
		self.refused("between 0 and 100", doc(owed(expected_use_share=0)))

	def test_liability_is_refused_where_points_cross_companies(self):
		self.refused("inter-company", doc(owed(), program_companies=[row("A", "P", is_owner=1), row("B", "Q")]))
		self.refused("inter-company", doc(owed(), provider="engine"), tills=("A", "B"))

	def test_liability_is_saved_when_it_can_be_posted(self):
		self.check(doc(owed()))
		self.refused("another liability account", doc(owed()), programs=["LP"])

	def test_nature_is_noted_and_never_blocks(self):
		for nature in ("Purchase reward", "Default", "Goodwill gift"):
			with self.subTest(nature):
				self.check(doc(own(nature=nature)))

	def test_the_table_says_what_a_gift_may_still_be(self):
		path = Path(accounting.__file__).resolve().parents[1] / (
			"ury/doctype/ury_loyalty_company_accounting/ury_loyalty_company_accounting.json"
		)
		field = next(f for f in json.loads(path.read_text())["fields"] if f["fieldname"] == "nature")
		self.assertEqual(field["options"], "Purchase reward\nGoodwill gift")
		self.assertIn("earned by buying may still be a liability", field["description"])


if __name__ == "__main__":
	unittest.main()
