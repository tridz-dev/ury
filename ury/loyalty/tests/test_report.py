"""Loyalty Points by Bill: one row per bill and system, with the system's own figures."""

import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.loyalty.providers.erpnext import ERPNextLoyaltyProvider
from ury.loyalty.tests.utils import settings
from ury.ury.report.loyalty_points_by_bill import loyalty_points_by_bill as report


def provider(title, points):
	prov = MagicMock()
	prov.title = title
	prov.bill_points.side_effect = lambda names: {n: v for n, v in points.items() if n in names}
	return prov


def bill(name, docstatus=1, currency="INR", grand_total=100.0):
	return frappe._dict(name=name, posting_date="2026-12-30", branch="B1", customer="C", docstatus=docstatus,
		company="Co", currency=currency, grand_total=grand_total)


class TestReport(unittest.TestCase):
	def run_report(self, bills, providers, returned=(), filters=None, scope=None):
		def get_list(doctype, filters=None, **kw):
			self.conditions = filters
			return [b for b in bills if filters.get("docstatus") != ["<", 2] or b.docstatus < 2]

		# a plain name is a return of the whole bill
		notes = [frappe._dict(return_against=r, grand_total=-100.0) if isinstance(r, str) else r for r in returned]
		with (
			patch.object(report.frappe, "get_list", side_effect=get_list),
			patch.object(report.frappe, "get_all", return_value=notes),
			patch.object(report, "get_branch_scope", return_value=scope),
			patch.object(report.status, "installed", return_value=providers),
			patch.object(report, "_", side_effect=str),
		):
			self.result = report.execute(filters or {"from_date": "2026-12-01", "to_date": "2026-12-31"})
		return self.result[1]

	def test_a_row_per_bill_and_system_and_none_without_points(self):
		rows = self.run_report(
			[bill("A"), bill("B", 0), bill("C"), bill("D")],
			{
				"erpnext": provider("ERPNext loyalty", {"A": {"used": 0, "value": 0, "earned": 16}}),
				"engine": provider("External", {"A": {"used": 0, "value": 0, "earned": 16},
					"B": {"used": 1658, "value": 82.9, "earned": 0}, "C": {"used": 10, "value": 5, "earned": 3}}),
			},
			returned=["C"],
		)
		self.assertEqual(
			[(r["bill"], r["system"], r["used"], r["value"], r["earned"], r["state"]) for r in rows],
			[
				("A", "ERPNext loyalty", 0, 0, 16, "Closed"),
				("A", "External", 0, 0, 16, "Closed"),
				("B", "External", 1658, 82.9, 0, "Open"),
				("C", "External", 0, 0, 0, "Returned"),
			],
		)

	def test_system_filter_and_the_providers_own_state(self):
		rows = self.run_report(
			[bill("A")],
			{"erpnext": provider("ERPNext loyalty", {"A": {"used": 1, "value": 1, "earned": 0}}),
				"engine": provider("External", {"A": {"used": 2, "value": 1, "earned": 0, "state": "Not confirmed"}})},
			filters={"from_date": "2026-12-01", "to_date": "2026-12-31", "system": "engine"},
		)
		self.assertEqual([(r["system"], r["state"]) for r in rows], [("External", "Not confirmed")])


	def one(self, used=10, earned=3):
		return {"erpnext": provider("ERPNext loyalty", {n: {"used": used, "value": 5, "earned": earned} for n in "ABC"})}

	def test_only_the_users_branches_and_no_cancelled_bills(self):
		rows = self.run_report([bill("A"), bill("B", 2)], self.one(), scope=["B1", "B2"])
		self.assertEqual([r["bill"] for r in rows], ["A"])
		self.assertEqual(self.conditions["branch"], ["in", ["B1", "B2"]])

	def test_a_part_return_keeps_the_points_used_and_says_so(self):
		rows = self.run_report([bill("A")], self.one(), returned=[frappe._dict(return_against="A", grand_total=-40.0)])
		self.assertEqual((rows[0]["used"], rows[0]["state"]), (10, "Part returned"))

	def test_two_currencies_are_not_added_together(self):
		self.run_report([bill("A"), bill("B", currency="AED")], self.one())
		self.assertEqual((self.result[5], [r["currency"] for r in self.result[1]]), (True, ["INR", "AED"]))
		self.run_report([bill("A")], self.one())
		self.assertFalse(self.result[5])


class TestERPNextBillPoints(unittest.TestCase):
	def test_used_from_the_bill_and_earned_from_the_entries(self):
		def get_all(doctype, **kw):
			if doctype == "POS Invoice":
				return [frappe._dict(name="A", loyalty_points=20, loyalty_amount=1.0)]
			return [frappe._dict(invoice="A", loyalty_points=-20), frappe._dict(invoice="A", loyalty_points=7),
				frappe._dict(invoice="B", loyalty_points=4)]

		with patch.object(frappe, "get_all", side_effect=get_all):
			got = ERPNextLoyaltyProvider(settings()).bill_points(["A", "B", "C"])
		self.assertEqual(got, {"A": {"used": 20, "value": 1.0, "earned": 7}, "B": {"used": 0, "value": 0.0, "earned": 4}})


if __name__ == "__main__":
	unittest.main()
