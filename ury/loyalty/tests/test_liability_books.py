"""The liability job against a database (SQLite running the job's own SQL): whose journals and points it counts, when the
books are closed, what lock it takes, who may post, and what a customised permission set does."""

import sqlite3
import unittest
from contextlib import ExitStack
from datetime import date
from unittest.mock import MagicMock, patch

import frappe

from ury.loyalty import accounting, liability
from ury.loyalty.providers.erpnext import ERPNextLoyaltyProvider
from ury.loyalty.tests.utils import settings

MARK = "ury_points_liability"
TABLES = {
	"Journal Entry": f"name, company, docstatus, {MARK}, reversal_of",
	"Journal Entry Account": "parent, account, debit, credit",
	"Account": "name, root_type",
	"GL Entry": "company, account, debit, credit, is_cancelled, posting_date, voucher_no",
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


class Base(unittest.TestCase):
	def setUp(self):
		self.db = DB()
		stack = ExitStack()
		self.addCleanup(stack.close)
		for target in (liability.frappe, __import__("ury.loyalty.providers.erpnext").loyalty.providers.erpnext.frappe):
			stack.enter_context(patch.object(target, "db", self.db))
		self.db.add("Account", "Owed - A", "Liability")
		self.db.add("Account", "Sales - A", "Income")

	def journal(self, name, company, amount, as_of="2026-01-05", docstatus=1, reversal_of=None, mark=True, posted=None):
		"""A journal that leaves `amount` on the liability (negative takes it off), with its ledger entries."""
		self.db.add("Journal Entry", name, company, docstatus, as_of if mark else None, reversal_of)
		for account, credit in (("Owed - A", amount), ("Sales - A", -amount)):
			self.db.add("Journal Entry Account", name, account, max(-credit, 0), max(credit, 0))
			self.db.add("GL Entry", company, account, max(-credit, 0), max(credit, 0), int(docstatus == 2),
				posted or as_of, name)


class Books(Base):
	def test_only_this_companys_submitted_journals_count(self):
		self.journal("J1", "A", 100)
		self.journal("J2", "B", 70, "2026-01-09")
		self.journal("J3", "A", 40, "2026-01-08", docstatus=2)
		self.journal("J4", "A", 30, "2026-01-07")
		self.journal("J5", "A", -30, "2026-01-07", reversal_of="J4", mark=False)
		self.assertEqual(liability._journalled("A"), {"Owed - A": 130})
		self.assertEqual(liability._posted("A"), {"Owed - A": 100})
		self.assertEqual(liability._journal_dates("A"), [date(2026, 1, 5)])

	def test_the_ledger_balance_is_the_companys_up_to_the_date(self):
		for company, credit, cancelled, day in (("A", 100, 0, "2026-01-05"), ("B", 7, 0, "2026-01-05"),
				("A", 8, 1, "2026-01-05"), ("A", 9, 0, "2026-02-01")):
			self.db.add("GL Entry", company, "Owed - A", 0, credit, cancelled, day, "X")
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


class TestCorrections(Base):
	"""The job brings the account's own balance to the value, whoever changed it."""

	def setUp(self):
		super().setUp()
		self.db.add("Company", "A", None)
		self.value, self.made = 100.0, 0
		row = frappe._dict(idx=1, company="A", method=accounting.LIABILITY, liability_account="Owed - A",
			earn_account="Sales - A", expected_use_share=100, cost_center=None)
		self.settings = settings(company_accounting=[row])
		provider = MagicMock(outstanding_points=lambda company, as_of: {"members": 1, "points": 1, "value": self.value,
			"currency": "INR"})

		def create(company, as_of, posting_date, lines, remark, cost_center=None):
			self.made += 1
			name = f"N{self.made}"
			amount = next(line["credit"] - line["debit"] for line in lines if line["account"] == "Owed - A")
			self.journal(name, company, amount, str(as_of), posted=str(posting_date))
			return name

		stack = ExitStack()
		self.addCleanup(stack.close)
		for target, name, value in (
			(liability, "_create", create), (liability, "_snapshot", lambda *a, **k: None),
			(liability, "_precision", lambda currency: 2), (liability, "_", str),
			(liability.registry, "get_settings", lambda: self.settings),
			(liability.registry, "get_provider", lambda *a, **k: provider),
			(liability.accounting, "sharing", lambda *a: None),
			(liability.frappe, "get_cached_value", lambda *a: "INR"),
		):
			stack.enter_context(patch.object(target, name, value))

	def owed(self):
		return liability._posted("A").get("Owed - A", 0)

	def run_job(self, day, **kw):
		return liability.run("A", date(2026, 1, day), **kw)["status"]

	def reverse(self, name, amount, day):
		self.journal(f"R{name}", "A", -amount, f"2026-01-{day:02d}", reversal_of=name, mark=False)

	def test_a_reversed_opening_is_reopened_for_exactly_the_difference_once(self):
		self.run_job(1, start=True)
		self.reverse("N1", 100, 1)
		self.assertEqual(self.run_job(2), "stopped")
		self.assertEqual((self.run_job(1, start=True), self.owed()), ("posted", 100))
		self.assertEqual((self.run_job(1, start=True), self.owed(), self.made), ("exists", 100, 2))

	def test_a_reversed_or_cancelled_later_journal_is_posted_again_once(self):
		self.run_job(1, start=True)
		self.value = 160
		self.run_job(2)
		self.reverse("N2", 60, 2)
		self.assertEqual((self.run_job(2), self.owed()), ("posted", 160))
		self.db.con.execute("update `tabJournal Entry` set docstatus = 2 where name = 'N3'")
		self.db.con.execute("update `tabGL Entry` set is_cancelled = 1 where voucher_no = 'N3'")
		self.assertEqual((self.run_job(3), self.owed()), ("posted", 160))
		self.assertEqual((self.run_job(4), self.made), ("nothing", 4))

	def test_a_hand_correction_is_seen(self):
		self.run_job(1, start=True)
		self.journal("H1", "A", 25, "2026-01-02", mark=False)
		self.assertEqual((self.run_job(2), self.owed()), ("posted", 100))

	def test_closing_after_a_reversal_takes_off_only_what_is_there(self):
		self.run_job(1, start=True)
		self.value = 160
		self.run_job(2)
		self.reverse("N2", 60, 2)
		self.settings.update(enabled=0)
		self.assertEqual(liability.close("A", date(2026, 1, 3))["status"], "posted")
		self.assertEqual(self.owed(), 0)
		self.assertEqual((liability.close("A", date(2026, 1, 3))["status"], liability.to_close()), ("nothing", []))
		self.reverse("N3", -100, 3)  # the closing entry itself reversed: open again
		self.assertEqual(liability.to_close(), ["A"])


class TestDecimals(unittest.TestCase):
	def precision(self, kept, number_format):
		db = MagicMock(get_value=MagicMock(return_value=number_format))
		with patch.object(liability.frappe, "db", db), patch.object(
			liability.frappe, "get_precision", return_value=kept
		) as asked, patch.object(liability, "_", str):
			found = liability._precision("KWD")
		self.assertEqual(asked.call_args.kwargs["currency"], "KWD")
		return found

	def test_three_decimals_are_kept(self):
		self.assertEqual(self.precision(3, "#,###.###"), 3)
		self.assertEqual(self.precision(9, "#,###.###"), 3)
		self.assertEqual(self.precision(2, "#,###.##"), 2)
		lines = liability.plan_lines(1.234, {"L": 0.001}, "L", "S", 3)
		self.assertEqual([(line["credit"], line["debit"]) for line in lines], [(1.233, 0), (0, 1.233)])

	def test_books_that_round_the_third_decimal_away_are_refused(self):
		with self.assertRaises(liability.Stop):
			self.precision(2, "#,###.###")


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
