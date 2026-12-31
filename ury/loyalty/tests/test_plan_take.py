"""`plan_take` answers as the row-by-row version it replaced, and fast enough for a till."""

import datetime as dt
import random
import time
import unittest
from unittest.mock import patch

import frappe
from frappe.utils import getdate

from ury.loyalty import adjust

DAY = dt.date(2026, 11, 3)


def slow(rows, points, company, only=None, order=None):
	"""The first version: plain to read, and cubic."""
	rows = [frappe._dict(r) for r in rows]
	need = int(points)
	spent = {}
	for r in rows:
		if r.points < 0 and r.redeem_against:
			spent[r.redeem_against] = spent.get(r.redeem_against, 0) + r.points

	def bill(r):
		return bool(r.invoice) and r.invoice_type in adjust.BILLS

	sources = sorted(
		(r for r in rows if r.points > 0 and (only is None or r.name in only)),
		key=order or (lambda r: (r.company != company, bill(r), getdate(r.expiry_date), r.name)),
	)
	plan = []
	for source in sources:
		if need <= 0:
			break
		expiry = getdate(source.expiry_date)
		room = source.points + spent.get(source.name, 0)
		for day in {getdate(r.expiry_date) for r in rows if getdate(r.expiry_date) <= expiry}:
			live = [r for r in rows if getdate(r.expiry_date) >= day]
			room = min(
				room, sum(r.points for r in live), sum(r.points for r in live if r.company == source.company)
			)
		take = min(need, int(room))
		if take <= 0:
			continue
		plan.append((source, take))
		need -= take
		rows.append(
			frappe._dict(
				company=source.company,
				points=-take,
				expiry_date=source.expiry_date,
				redeem_against=source.name,
			)
		)
	return plan, need


def ledger(rng, size, days, companies=("A", "B"), healthy=False):
	"""Random rows: earns, draws against them and rows drawing from nothing listed. Unless `healthy`, some rows are
	over-drawn."""
	rows, sources, left = [], [], {}
	for i in range(size):
		if sources and rng.random() < 0.45:
			source = rng.choice(sources)
			loose, points = rng.random() < 0.05, rng.randint(1, 150)
			if healthy:
				loose, points = False, min(points, left[source["name"]])
				left[source["name"]] -= points
			row = dict(source, points=-points, redeem_against=None if loose else source["name"])
		else:
			row = dict(
				company=rng.choice(companies),
				points=rng.randint(0, 120),
				expiry_date=DAY + dt.timedelta(days=rng.randrange(days)),
				redeem_against=None,
			)
		row.update(name=f"R{i:05d}", invoice_type="POS Invoice", invoice=rng.choice([None, f"INV-{i}"]))
		if not row["redeem_against"] and row["points"] > 0:
			sources.append(row)
			left[row["name"]] = row["points"]
		rows.append(frappe._dict(row))
	return rows


def answer(result):
	plan, short = result
	return [(e.name, points) for e, points in plan], short


class TestSameAnswers(unittest.TestCase):
	def test_random_ledgers(self):
		for seed in range(600):
			rng = random.Random(seed)
			rows = ledger(
				rng,
				rng.randint(0, 40),
				rng.choice([1, 3, 30]),
				rng.choice([("A",), ("A", "B", "C")]),
				healthy=rng.random() < 0.5,
			)
			names = [r.name for r in rows]
			only = None if rng.random() < 0.6 else set(rng.sample(names, len(names) // 2))
			order = None if rng.random() < 0.6 else (lambda r: (r.expiry_date, r.name))
			points = rng.randint(1, 1500)
			with self.subTest(seed=seed):
				self.assertEqual(
					answer(adjust.plan_take(rows, points, "A", only, order)),
					answer(slow(rows, points, "A", only, order)),
				)


class TestSpeed(unittest.TestCase):
	"""The worst case for a till: a long history, many expiry days, and a redemption that reads all of it."""

	def measure(self, size, limit):
		rows = ledger(random.Random(1), size, size, healthy=True)
		bill = frappe._dict(
			customer="C",
			company="A",
			loyalty_program="LP",
			posting_date=DAY + dt.timedelta(days=1),
			doctype="POS Invoice",
			name="NEW",
			loyalty_points=1,
		)
		best = 9e9
		with patch.object(adjust, "_live_rows", lambda *a, **k: rows):
			for _run in range(3):
				start = time.perf_counter()
				adjust.plan_take(rows, 10**9, "A")
				full = time.perf_counter() - start
				best = min(best, full)
			start = time.perf_counter()
			adjust.check_redemption(bill)
			print(f"{size} rows, save check: {(time.perf_counter() - start) * 1000:.0f} ms")
		print(f"{size} rows: {best * 1000:.0f} ms")
		self.assertLess(best, limit)

	def test_2000_rows(self):
		self.measure(2000, 0.1)

	def test_10000_rows(self):
		self.measure(10000, 0.3)
