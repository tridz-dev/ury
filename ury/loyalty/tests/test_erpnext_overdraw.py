"""ERPNext's redemption over-draw, shown with ERPNext's own functions on an in-memory table.

The first test passes while the installed ERPNext has the bug (seen in 15.119.2 and 16.51.2). Once it fails, ERPNext has
been fixed and URY's `redeem` can be reconsidered. Without a bench, set ERPNEXT_PATH to the `erpnext` package folder."""

import ast
import datetime as dt
import importlib.util
import os
import sqlite3
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import patch

import frappe

from ury.loyalty import adjust

TODAY, SOON, LATER = "2026-11-03", "2026-12-01", "2027-06-01"
COLUMNS = (
	"name",
	"company",
	"loyalty_program",
	"loyalty_program_tier",
	"customer",
	"invoice_type",
	"invoice",
	"redeem_against",
	"loyalty_points",
	"expiry_date",
)


def erpnext_path():
	if os.environ.get("ERPNEXT_PATH"):
		return Path(os.environ["ERPNEXT_PATH"])
	spec = importlib.util.find_spec("erpnext")
	return Path(spec.origin).parent if spec and spec.origin else None


def functions(path, names, namespace):
	"""The named functions and methods of an ERPNext file, compiled as they are written."""
	tree = ast.parse(path.read_text())
	found = [n for n in ast.walk(tree) if isinstance(n, ast.FunctionDef) and n.name in names]
	exec(compile(ast.Module(body=found, type_ignores=[]), str(path), "exec"), namespace)
	return [namespace[name] for name in names]


class Table:
	def __init__(self):
		self.db = sqlite3.connect(":memory:")
		self.db.execute(f"create table `tabLoyalty Point Entry` ({', '.join(COLUMNS)})")

	def add(self, **row):
		row.setdefault("name", f"LPE-{self.db.total_changes + 1}")
		values = [row.get(c) for c in COLUMNS]
		values[COLUMNS.index("expiry_date")] = str(values[COLUMNS.index("expiry_date")])
		marks = ",".join("?" * len(COLUMNS))
		self.db.execute(f"insert into `tabLoyalty Point Entry` values ({marks})", values)

	def sql(self, query, values=(), as_dict=False):
		cursor = self.db.execute(query.replace("%s", "?"), values)
		names = [c[0] for c in cursor.description]
		rows = cursor.fetchall()
		return [frappe._dict(zip(names, r, strict=True)) for r in rows] if as_dict else rows

	def balance(self, on):
		return self.sql(
			"select coalesce(sum(loyalty_points),0) from `tabLoyalty Point Entry` where expiry_date>=%s",
			(on,),
		)[0][0]


@unittest.skipUnless(erpnext_path(), "ERPNext is not installed (set ERPNEXT_PATH)")
class TestOverDraw(unittest.TestCase):
	def setUp(self):
		self.table = Table()
		for name, expiry in (("a", SOON), ("b", LATER)):
			self.table.add(
				name=name,
				company="C",
				loyalty_program="LP",
				customer="CUST",
				invoice_type="POS Invoice",
				invoice="EARN-" + name,
				loyalty_points=100,
				expiry_date=expiry,
			)

	def bill(self, name, points):
		return types.SimpleNamespace(
			doctype="POS Invoice",
			name=name,
			customer="CUST",
			company="C",
			loyalty_program="LP",
			loyalty_points=points,
			posting_date=TODAY,
			grand_total=100,
		)

	def redeem_with_erpnext(self, bill):
		base = erpnext_path() / "accounts" / "doctype"
		site = types.SimpleNamespace(
			_dict=frappe._dict,
			db=self.table,
			get_doc=lambda values: types.SimpleNamespace(
				flags=types.SimpleNamespace(), save=lambda: self.table.add(**values)
			),
		)
		names = ["get_loyalty_point_entries", "get_redemption_details"]
		scope = {"frappe": site, "today": lambda: TODAY}
		reads = functions(base / "loyalty_point_entry" / "loyalty_point_entry.py", names, scope)
		module = types.ModuleType("loyalty_point_entry")
		module.get_loyalty_point_entries, module.get_redemption_details = reads
		scope = {"frappe": site, "flt": lambda v: float(v or 0)}
		(apply,) = functions(base / "sales_invoice" / "sales_invoice.py", ["apply_loyalty_points"], scope)
		path = "erpnext.accounts.doctype.loyalty_point_entry.loyalty_point_entry"
		parts = path.split(".")
		modules = {".".join(parts[: i + 1]): types.ModuleType(parts[i]) for i in range(len(parts) - 1)}
		with patch.dict(sys.modules, {**modules, path: module}):
			apply(bill)

	def redeem_with_ury(self, bill):
		def live_rows(customer, pairs, day=None):
			return self.table.sql(
				"select *, loyalty_points as points from `tabLoyalty Point Entry` where expiry_date>=%s",
				(day,),
				as_dict=True,
			)

		def insert(values):
			self.table.add(**{k: v for k, v in values.items() if k in COLUMNS})

		with patch.object(adjust, "_live_rows", live_rows), patch.object(adjust, "_insert_entry", insert):
			with patch.object(adjust, "_lock_customer", lambda customer: None):
				adjust.redeem(bill)

	def balances_after(self, redeem):
		redeem(self.bill("INV-1", 100))
		redeem(self.bill("INV-2", 50))
		after_a_expired = str(dt.date.fromisoformat(SOON) + dt.timedelta(days=1))
		return self.table.balance(TODAY), self.table.balance(after_a_expired)

	def test_erpnext_brings_spent_points_back(self):
		self.assertEqual(self.balances_after(self.redeem_with_erpnext), (50, 100))

	def test_ury_does_not(self):
		self.assertEqual(self.balances_after(self.redeem_with_ury), (50, 50))


if __name__ == "__main__":
	unittest.main()
