"""The points liability in the ledger: the journal brings it to the outstanding value, and stops when it cannot."""

import unittest
from contextlib import ExitStack, contextmanager
from datetime import date
from unittest.mock import MagicMock, patch

import frappe

from ury.loyalty import accounting, liability
from ury.loyalty.provider import PROVIDER_DOWN, LoyaltyError
from ury.loyalty.providers.erpnext import ERPNextLoyaltyProvider
from ury.loyalty.tests.utils import row, settings

OWED, OLD, SALES, EQUITY = "Points Owed - A", "Old Owed - A", "Sales Returns - A", "Equity - A"


class Ledger:
	"""The journals the job posted, in memory."""

	def __init__(self):
		self.journals, self.started, self.runs = [], None, []

	def posted(self, company, account=None):
		out = {}
		for journal in self.journals:
			for line in journal["lines"]:
				if line["account"] in (OWED, OLD):
					out[line["account"]] = out.get(line["account"], 0) + line["credit"] - line["debit"]
		return out

	def dates(self, company):
		return [j["as_of"] for j in self.journals]

	def create(self, company, as_of, posting_date, lines, remark, cost_center=None):
		self.journals.append(dict(as_of=as_of, posting_date=posting_date, lines=lines, remark=remark))
		return f"JV-{len(self.journals)}"

	def balance(self, account):
		return sum(l["debit"] - l["credit"] for j in self.journals for l in j["lines"] if l["account"] == account)


class Provider:
	def __init__(self):
		self.points, self.value, self.down = 100, 100.0, False

	def outstanding_points(self, company, as_of):
		if self.down:
			raise LoyaltyError(PROVIDER_DOWN, "The provider did not answer.")
		return {"members": 1, "points": self.points, "value": self.value, "currency": "INR"}


class Case(unittest.TestCase):
	def setUp(self):
		self.ledger, self.provider, self.closed = Ledger(), Provider(), {}
		self.row = frappe._dict(idx=1, company="A", method=accounting.LIABILITY, liability_account=OWED,
			earn_account=SALES, expected_use_share=100, posting="Daily", cost_center=None)
		self.settings = settings(company_accounting=[self.row])
		stack = ExitStack()
		self.addCleanup(stack.close)
		db = MagicMock()
		db.exists.side_effect = lambda doctype, values: any(all(run.get(k) == v for k, v in values.items()) for run in self.ledger.runs)
		for target, name, value in (
			(liability, "_posted", self.ledger.posted),
			(liability, "_journal_dates", self.ledger.dates),
			(liability, "_create", self.ledger.create),
			(liability, "_closed_until", lambda company, day: self.closed.get(day)),
			(liability, "_started_with", lambda company: self.ledger.started),
			(liability, "_start", lambda company, system, journal=None: setattr(self.ledger, "started", system)),
			(liability, "_companies_posted", lambda: sorted({"A"} if self.ledger.journals else set())),
			(liability, "_precision", lambda currency: 2),
			(liability, "_journalled", self.ledger.posted),
			(liability, "ledger_balance", lambda company, account, as_of: -self.ledger.balance(account)),
			(liability.frappe, "get_doc", lambda values: MagicMock(insert=lambda **k: self.ledger.runs.append(values))),
			(liability.frappe, "as_json", str),
			(liability, "_", str),
			(liability.registry, "get_settings", lambda: self.settings),
			(liability.registry, "get_provider", lambda *a, **k: self.provider),
			(liability.accounting, "sharing", lambda s, row: None),
			(liability.frappe, "get_cached_value", lambda *a: "INR"),
			(liability.frappe, "db", db),
		):
			stack.enter_context(patch.object(target, name, value))

	def run_job(self, day, **kw):
		return liability.run("A", date(2026, 1, day), **kw)


class TestLiability(Case):
	def test_nothing_is_posted_before_the_opening_balance(self):
		self.assertEqual(self.run_job(1)["status"], "stopped")
		self.assertEqual(self.ledger.journals, [])

	def test_the_preview_posts_and_starts_nothing(self):
		out = self.run_job(1, start=True, preview=True)
		self.assertEqual((out["status"], out["target"]), ("preview", 100))
		self.assertEqual((self.ledger.journals, self.ledger.started), ([], None))

	def test_opening_then_earn_use_return_and_expiry(self):
		self.run_job(1, start=True, opening_account=EQUITY)
		self.assertEqual(self.ledger.balance(EQUITY), 100)
		for day, value, expected in ((2, 261, 161), (3, 178.1, 78.1), (4, 261, 161), (5, 140, 40)):
			self.provider.value = value
			self.assertEqual(self.run_job(day)["status"], "posted")
			self.assertEqual(round(-self.ledger.balance(OWED), 2), value)
			self.assertEqual(round(self.ledger.balance(SALES), 2), expected)
		for journal in self.ledger.journals:
			self.assertEqual(round(sum(l["debit"] - l["credit"] for l in journal["lines"]), 2), 0)

	def test_each_run_keeps_what_it_read_and_did(self):
		self.run_job(1, start=True)
		self.provider.value, self.provider.points = 161, 161
		self.run_job(2)
		self.run_job(3)
		self.run_job(3)  # nothing changed, nothing kept twice
		opening, second, third = self.ledger.runs
		self.assertEqual((opening["opening"], opening["posted"], opening["journal_entry"]), (1, 100, "JV-1"))
		self.assertEqual(
			(second["points"], second["value"], second["share"], second["ledger_before"], second["posted"], second["journal_entry"]),
			(161, 161, 100, 100, 61, "JV-2"),
		)
		self.assertEqual((third["posted"], third["journal_entry"]), (0, None))

	def test_the_expected_use_share_applies(self):
		self.row.expected_use_share = 60
		self.run_job(1, start=True)
		self.assertEqual(-self.ledger.balance(OWED), 60)

	def test_a_day_is_posted_once_and_never_behind_a_later_one(self):
		self.run_job(2, start=True)
		self.provider.value = 150
		self.assertEqual(self.run_job(2)["status"], "exists")
		self.assertEqual(self.run_job(1)["status"], "stopped")
		self.assertEqual(len(self.ledger.journals), 1)

	def test_an_unchanged_balance_posts_nothing(self):
		self.run_job(1, start=True)
		self.assertEqual(self.run_job(2)["status"], "nothing")

	def test_a_changed_account_moves_what_was_posted(self):
		self.row.liability_account = OLD
		self.run_job(1, start=True)
		self.row.liability_account = OWED
		self.run_job(2)
		self.assertEqual((self.ledger.balance(OLD), self.ledger.balance(OWED), self.ledger.balance(SALES)), (0, -100, 100))

	def test_a_closed_period_posts_on_the_first_open_day_and_says_so(self):
		self.closed = {date(2026, 1, 1): date(2026, 1, 31)}
		out = self.run_job(1, start=True)
		self.assertEqual(out["posting_date"], date(2026, 2, 1))
		self.assertEqual(self.ledger.journals[0]["as_of"], date(2026, 1, 1))

	def test_it_stops_and_posts_nothing(self):
		self.run_job(1, start=True)
		self.provider.value = 500
		for name, change in (
			("provider down", lambda: setattr(self.provider, "down", True)),
			("loyalty off", lambda: self.settings.update(enabled=0)),
			("another system", lambda: self.settings.update(provider="engine")),
			("another method", lambda: self.row.update(method=accounting.DISCOUNT)),
			("points cross companies", lambda: setattr(liability.accounting, "sharing", lambda s, row: "shared")),
		):
			with self.subTest(name):
				self.provider.down = False
				self.settings.update(enabled=1, provider="erpnext")
				self.row.update(method=accounting.LIABILITY)
				sharing = liability.accounting.sharing
				change()
				out = self.run_job(2)
				liability.accounting.sharing = sharing
				self.assertEqual((out["status"], len(self.ledger.journals)), ("stopped", 1))
				self.assertTrue(out["message"])

	def test_the_job_takes_yesterday_or_last_month_end_and_one_failure_does_not_stop_it(self):
		calls = []

		def run(company, as_of, **kw):
			calls.append((company, as_of))
			if company == "A":
				raise ValueError("no account")
			return {"status": "posted"}

		self.settings.company_accounting = [self.row, frappe._dict(self.row, company="B", posting="Monthly"),
			frappe._dict(self.row, company="C", posting="Off"), frappe._dict(self.row, company="D", method=accounting.OWN)]
		with patch.object(liability, "run", run), patch.object(liability.frappe, "log_error") as log:
			liability.run_due(date(2026, 3, 15))
		self.assertEqual(calls, [("A", date(2026, 3, 14)), ("B", date(2026, 2, 28))])
		log.assert_called_once()


class TestOpeningAndDates(Case):
	def test_the_job_says_the_opening_is_missing(self):
		out = self.run_job(1)
		self.assertEqual(out["status"], "stopped")
		self.assertIn("opening balance", out["message"])

	def test_no_opening_is_posted_while_loyalty_is_off(self):
		self.settings.update(enabled=0)
		for preview in (True, False):
			out = self.run_job(1, start=True, preview=preview)
			self.assertEqual(out["status"], "stopped")
			self.assertIn("Loyalty is off", out["message"])
		self.assertEqual((self.ledger.journals, self.ledger.started), ([], None))

	def test_a_future_date_is_refused(self):
		for call in (lambda: liability.run("A", date(2999, 1, 1), start=True), lambda: liability.close("A", date(2999, 1, 1))):
			out = call()
			self.assertEqual(out["status"], "stopped")
			self.assertIn("future", out["message"])
		self.assertEqual(self.ledger.journals, [])


class TestFall(Case):
	def setUp(self):
		super().setUp()
		self.run_job(1, start=True)

	def test_zero_or_a_sharp_fall_waits_for_an_accounts_role(self):
		for value in (0, 49.99):
			self.provider.value = value
			out = self.run_job(2)
			self.assertEqual((out["status"], out.get("falls"), len(self.ledger.journals)), ("stopped", True, 1))
		self.assertTrue(self.run_job(2, preview=True)["falls"])
		self.assertEqual(self.run_job(2, confirmed=49.99)["status"], "posted")
		self.assertEqual(-self.ledger.balance(OWED), 49.99)

	def test_a_confirmation_is_for_the_figure_that_was_shown(self):
		self.provider.value = 0
		self.assertEqual(self.run_job(2, confirmed=10)["status"], "stopped")

	def test_the_share_that_waits_is_a_setting_and_zero_always_waits(self):
		self.row.confirm_fall_percent = 100
		self.provider.value = 1
		self.assertEqual(self.run_job(2)["status"], "posted")
		self.provider.value = 0
		self.assertEqual(self.run_job(3)["status"], "stopped")

	def test_posting_again_after_the_opening_is_not_a_second_opening(self):
		self.provider.value = 150
		self.run_job(2, start=True, opening_account=EQUITY)
		self.assertEqual((self.ledger.balance(EQUITY), self.ledger.balance(SALES)), (0, 150))


class TestClosing(Case):
	def setUp(self):
		super().setUp()
		self.run_job(1, start=True)

	def close(self, **kw):
		return liability.close("A", date(2026, 1, 2), **kw)

	def test_nothing_to_close_while_the_liability_is_kept(self):
		self.assertEqual(self.close()["status"], "stopped")
		self.assertEqual(liability.to_close(), [])

	def test_off_or_another_method_offers_the_closing_entry(self):
		for name, change in (("off", lambda: self.settings.update(enabled=0)),
				("method", lambda: self.row.update(method=accounting.DISCOUNT)),
				("row removed", lambda: self.settings.update(company_accounting=[]))):
			with self.subTest(name):
				self.settings.update(enabled=1, company_accounting=[self.row])
				self.row.update(method=accounting.LIABILITY)
				change()
				self.assertEqual(liability.to_close(), ["A"])
				out = self.close(preview=True, account=SALES)
				self.assertEqual(out["lines"], [{"account": OWED, "debit": 100, "credit": 0},
					{"account": SALES, "debit": 0, "credit": 100}])
		self.assertEqual(len(self.ledger.journals), 1)
		self.assertEqual(self.close(account=SALES)["status"], "posted")
		self.assertEqual((self.ledger.balance(OWED), self.ledger.balance(SALES), self.ledger.started), (0, 0, None))
		self.assertEqual((self.close(account=SALES)["status"], liability.to_close()), ("nothing", []))

	def test_the_account_is_asked_for_when_no_row_names_one(self):
		self.settings.company_accounting = []
		self.assertEqual(self.close()["status"], "stopped")


class TestReport(Case):
	def rows(self):
		from ury.ury.report.loyalty_points_liability import loyalty_points_liability as report

		with patch.object(report.frappe, "get_list", return_value=["A"]), patch.object(
			report.frappe, "get_cached_value", return_value="INR"
		):
			return report.rows(frappe._dict(as_of="2026-01-02"))

	def test_target_against_ledger(self):
		self.run_job(1, start=True)
		self.provider.value = 161
		(line,) = self.rows()
		self.assertEqual((line["target"], line["ledger"], line["difference"], line["other"]), (161, 100, 61, 0))

	def test_a_balance_that_is_no_longer_kept_is_shown(self):
		self.run_job(1, start=True)
		self.settings.company_accounting = []
		(line,) = self.rows()
		self.assertEqual((line["company"], line["account"], line["ledger"]), ("A", OWED, 100))
		self.assertIn("closing", line["note"])

	def test_the_points_must_be_in_the_companys_currency(self):
		self.run_job(1, start=True)
		with patch.object(liability.frappe, "get_cached_value", lambda *a: "AED"):
			self.assertEqual(self.run_job(2)["status"], "stopped")

	def test_a_company_that_cannot_be_read_says_so(self):
		self.provider.down = True
		(line,) = self.rows()
		self.assertNotIn("target", line)
		self.assertTrue(line["note"])


class TestERPNextOutstanding(unittest.TestCase):
	def test_points_are_valued_at_their_programs_factor(self):
		rows = [frappe._dict(customer="C1", loyalty_program="P", points=100),
			frappe._dict(customer="C1", loyalty_program="Q", points=10),
			frappe._dict(customer="C2", loyalty_program="P", points=-5)]
		db = MagicMock(sql=MagicMock(return_value=rows), get_value=lambda dt, name, field: {"P": 0.5, "Q": 1}[name])
		with patch("ury.loyalty.providers.erpnext.frappe.db", db), patch(
			"ury.loyalty.providers.erpnext.frappe.get_cached_value", return_value="INR"
		):
			out = ERPNextLoyaltyProvider(settings()).outstanding_points("A", date(2026, 1, 1))
		self.assertEqual({k: out[k] for k in ("members", "points", "value", "currency")},
			{"members": 1, "points": 110, "value": 60.0, "currency": "INR"})
		self.assertEqual(out["programs"], {"P": {"points": 100, "point_value": 0.5}, "Q": {"points": 10, "point_value": 1}})
		self.assertEqual(len(out["members_digest"]), 64)


if __name__ == "__main__":
	unittest.main()
