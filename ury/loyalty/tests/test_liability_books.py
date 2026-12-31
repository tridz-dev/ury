"""The liability job against a database (SQLite running the job's own SQL): whose journals and points it counts, when the
books are closed, what lock it takes, who may post, and what a customised permission set does."""

import sqlite3
import unittest
from contextlib import ExitStack
from datetime import date
from unittest.mock import MagicMock, patch

import frappe

from ury.loyalty import liability
from ury.loyalty.providers.erpnext import ERPNextLoyaltyProvider
from ury.loyalty.tests.utils import settings

MARK = "ury_points_liability"
TABLES = {
	"Journal Entry": f"name, company, docstatus, {MARK}, reversal_of",
	"Journal Entry Account": "parent, account, debit, credit",
	"Account": "name, root_type",
	"GL Entry": "company, account, debit, credit, is_cancelled, posting_date",
	"Accounting Period": "name, company, disabled, start_date, end_date",
	"Closed Document": "parent, closed, document_type",
	"Period Closing Voucher": "company, docstatus, period_end_date",
	"Loyalty Point Entry": "company, customer, loyalty_program, loyalty_points, posting_date, expiry_date",
	"Company": "name, accounts_frozen_till_date",
}


class DB:
	def __init__(self):
		self.con = sqlite3.connect(":memory:")
		self.defaults, self.log = {}, []
		for name, columns in TABLES.items():
			self.con.execute(f"create table `tab{name}` ({columns})")

	def add(self, doctype, *values):
		self.con.execute(f"insert into `tab{doctype}` values ({','.join('?' * len(values))})", values)

	def sql(self, query, values=(), as_dict=False):
		self.log.append("read")
		values = values if isinstance(values, (tuple, list)) else (values,)
		cursor = self.con.execute(query.replace("%s", "?"), [str(v) for v in values])
		rows = cursor.fetchall()
		if as_dict:
			return [frappe._dict(zip([c[0] for c in cursor.description], row)) for row in rows]
		return rows

	def get_value(self, doctype, name, field, for_update=False, as_dict=False):
		if for_update:
			self.log.append(f"lock {doctype} {name}")
			return name
		found = self.con.execute(f"select {field} from `tab{doctype}` where name = ?", (name,)).fetchone()
		return found[0] if found else None

	def exists(self, doctype, filters):
		where = " and ".join(f"{key} = ?" for key in filters)
		return self.con.execute(f"select 1 from `tab{doctype}` where {where}", list(filters.values())).fetchone()

	def has_column(self, doctype, column):
		return True

	def commit(self):
		self.log.append("commit")

	def get_default(self, key):
		return self.defaults.get(key)

	def set_default(self, key, value):
		self.defaults[key] = value


class Books(unittest.TestCase):
	def setUp(self):
		self.db = DB()
		stack = ExitStack()
		self.addCleanup(stack.close)
		for target in (liability.frappe, __import__("ury.loyalty.providers.erpnext").loyalty.providers.erpnext.frappe):
			stack.enter_context(patch.object(target, "db", self.db))
		self.db.add("Account", "Owed - A", "Liability")
		self.db.add("Account", "Sales - A", "Income")

	def journal(self, name, company, amount, as_of="2026-01-05", docstatus=1):
		self.db.add("Journal Entry", name, company, docstatus, as_of, None)
		self.db.add("Journal Entry Account", name, "Owed - A", 0, amount)
		self.db.add("Journal Entry Account", name, "Sales - A", amount, 0)

	def test_only_this_companys_submitted_journals_count(self):
		self.journal("J1", "A", 100)
		self.journal("J2", "B", 70, "2026-01-09")
		self.journal("J3", "A", 40, "2026-01-08", docstatus=2)
		self.assertEqual(liability._posted("A"), {"Owed - A": 100})
		self.assertEqual(liability._journal_dates("A"), [date(2026, 1, 5)])

	def test_the_ledger_balance_is_the_companys_up_to_the_date(self):
		for company, credit, cancelled, day in (("A", 100, 0, "2026-01-05"), ("B", 7, 0, "2026-01-05"),
				("A", 8, 1, "2026-01-05"), ("A", 9, 0, "2026-02-01")):
			self.db.add("GL Entry", company, "Owed - A", 0, credit, cancelled, day)
		self.assertEqual(liability.ledger_balance("A", "Owed - A", date(2026, 1, 31)), 100)

	def test_closed_days(self):
		day = date(2026, 1, 10)
		self.db.add("Company", "A", None)
		self.assertEqual(liability.open_day("A", day), day)
		self.db.add("Accounting Period", "P", "A", 0, "2026-01-01", "2026-01-31")
		self.db.add("Closed Document", "P", 1, "Journal Entry")
		self.assertEqual(liability.open_day("A", day), date(2026, 2, 1))
		self.db.add("Period Closing Voucher", "A", 1, "2026-02-15")
		self.assertEqual(liability.open_day("A", day), date(2026, 2, 16))
		self.db.con.execute("update `tabCompany` set accounts_frozen_till_date = '2026-03-31'")
		self.assertEqual(liability.open_day("A", day), date(2026, 4, 1))

	def test_erpnext_counts_the_companys_unexpired_points(self):
		for company, customer, points, posted, expiry in (("A", "C1", 100, "2026-01-01", "2026-12-31"),
				("B", "C2", 70, "2026-01-01", "2026-12-31"), ("A", "C3", 40, "2025-01-01", "2026-01-30"),
				("A", "C4", 9, "2026-03-01", "2026-12-31")):
			self.db.add("Loyalty Point Entry", company, customer, "P", points, posted, expiry)
		provider = ERPNextLoyaltyProvider(settings())
		with patch.object(provider, "conversion_factor", return_value=1.0) as factor, patch(
			"ury.loyalty.providers.erpnext.frappe.get_cached_value", return_value="INR"
		):
			out = provider.outstanding_points("A", date(2026, 1, 31))
		self.assertEqual((out["points"], out["members"], out["value"]), (100, 1, 100))
		factor.assert_called_once_with("P")

	def test_the_opening_is_undone_when_its_journal_is_cancelled_or_reversed(self):
		self.journal("J1", "A", 100)
		liability._start("A", "erpnext", "J1")
		self.assertEqual(liability._started_with("A"), "erpnext")
		self.db.con.execute("update `tabJournal Entry` set docstatus = 2")
		self.assertIsNone(liability._started_with("A"))
		self.db.con.execute("update `tabJournal Entry` set docstatus = 1")
		self.db.add("Journal Entry", "J9", "A", 1, None, "J1")
		self.assertIsNone(liability._started_with("A"))

	def test_the_journal_says_when_it_could_not_be_posted_on_its_date(self):
		made = []
		entry = MagicMock()
		with patch.object(liability.frappe, "get_doc", lambda values: made.append(values) or entry), patch.object(
			liability.frappe, "get_cached_value", return_value="Balance Sheet"
		), patch.object(liability, "_", str):
			liability._create("A", date(2026, 1, 1), date(2026, 2, 1), [], "R.", "CC")
		self.assertIn("closed", made[0]["user_remark"])
		self.assertEqual(made[0][MARK], date(2026, 1, 1))

	def test_the_company_is_locked_before_anything_is_read(self):
		with patch.object(liability, "figures", side_effect=lambda *a: self.db.log.append("figures") or
				(_ for _ in ()).throw(liability.Stop("x"))):
			liability.run("A", date(2026, 1, 1))
		self.assertEqual(self.db.log, ["commit", "lock Company A", "figures"])


class TestWhoPosts(unittest.TestCase):
	def post(self, level, submit):
		doc = MagicMock(has_permlevel_access_to=MagicMock(return_value=level))

		def has_permission(doctype, ptype="read", throw=False):
			if not submit:
				raise frappe.PermissionError

		with patch.object(liability.frappe, "get_doc", return_value=doc), patch.object(
			liability.frappe, "has_permission", has_permission
		), patch.object(liability.frappe, "throw", side_effect=frappe.PermissionError), patch.object(
			liability, "_", str
		), patch.object(liability, "run", return_value={}), patch.object(liability, "close", return_value={}):
			return [liability.post_opening("A", "2026-01-01"), liability.post_now("A", "2026-01-01"),
				liability.post_closing("A", "2026-01-01")]

	def test_only_who_may_change_the_accounting_and_submit_a_journal(self):
		self.assertEqual(self.post(True, True), [{}, {}, {}])
		for level, submit in ((False, True), (True, False)):
			with self.assertRaises(frappe.PermissionError):
				self.post(level, submit)


if __name__ == "__main__":
	unittest.main()
