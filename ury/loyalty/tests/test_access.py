"""Who may change which loyalty setting. Read from the DocType's permissions, which a company can change in Role
Permission Manager; the server drops a change to a field the user's roles may not write."""

import json
import unittest
from pathlib import Path

APP = Path(__file__).resolve().parents[2]
DOCTYPE = APP / "ury/doctype/ury_loyalty_settings/ury_loyalty_settings.json"
MODE = ("mode", "enabled", "provider")
ACCOUNTING = ("company_accounting", "redemption_account", "redemption_cost_center")
LAYOUT = ("Section Break", "Column Break", "HTML")
ALL = {"System Manager", "URY Admin", "Accounts Manager", "URY Manager", "Accounts User", "Auditor"}


class TestAccess(unittest.TestCase):
	def setUp(self):
		self.meta = json.loads(DOCTYPE.read_text())

	def level(self, fieldname):
		return next(f for f in self.meta["fields"] if f["fieldname"] == fieldname).get("permlevel", 0)

	def roles(self, level, kind):
		return {p["role"] for p in self.meta["permissions"] if p.get("permlevel", 0) == level and p.get(kind)}

	def test_mode(self):
		for fieldname in MODE:
			with self.subTest(fieldname):
				self.assertEqual(self.roles(self.level(fieldname), "write"), {"System Manager", "URY Admin"})

	def test_accounting(self):
		for fieldname in ACCOUNTING:
			with self.subTest(fieldname):
				self.assertEqual(self.roles(self.level(fieldname), "write"), {"System Manager", "Accounts Manager"})

	def test_everyone_listed_reads_both(self):
		for level in (0, self.level("mode"), self.level("company_accounting")):
			with self.subTest(level):
				self.assertEqual(self.roles(level, "read"), ALL)

	def test_no_data_field_is_open_to_every_writer(self):
		data = [f["fieldname"] for f in self.meta["fields"] if f["fieldtype"] not in LAYOUT]
		self.assertEqual([name for name in data if not self.level(name)], [])

	def test_report(self):
		report = APP / "ury/report/loyalty_points_by_bill/loyalty_points_by_bill.json"
		roles = {r["role"] for r in json.loads(report.read_text())["roles"]}
		self.assertLessEqual({"Accounts User", "Auditor"}, roles)


if __name__ == "__main__":
	unittest.main()
