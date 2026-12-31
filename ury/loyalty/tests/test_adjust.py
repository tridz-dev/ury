"""Giving, taking back and undoing ERPNext points (no site needed)."""

import datetime as dt
import json
import unittest
from unittest.mock import patch

import frappe

from ury.loyalty import adjust

TODAY = dt.date(2026, 11, 3)
SOON, LATER, PAST = dt.date(2026, 12, 1), dt.date(2027, 6, 1), dt.date(2026, 10, 1)
CO, CO2 = "Brand Co", "Franchise Co"


def entry(name, points, expiry=LATER, against=None, invoice=None, company=CO, program="LP"):
	return frappe._dict(
		name=name,
		company=company,
		loyalty_program=program,
		points=points,
		expiry_date=expiry,
		redeem_against=against,
		invoice_type="POS Invoice",
		invoice=invoice,
	)


def balance(rows, on=TODAY, company=None):
	return sum(r.points for r in rows if r.expiry_date >= on and company in (None, r.company))


class TestPlan(unittest.TestCase):
	def test_soonest_expiring_first_and_never_more_than_is_there(self):
		rows = [entry("late", 100), entry("soon", 50, SOON), entry("used", -30, SOON, against="soon")]
		plan, short = adjust.plan_take(rows, 200, CO)
		self.assertEqual([(e.name, p) for e, p in plan], [("soon", 20), ("late", 100)])
		self.assertEqual(short, 80)

	def test_no_future_date_goes_negative_when_erpnext_overdrew_an_entry(self):
		# ERPNext's redemption can draw one entry below zero: 100 earned, 150 used against it
		rows = [entry("a", 100, SOON), entry("b", 100), entry("u", -150, SOON, against="a")]
		plan, short = adjust.plan_take(rows, 100, CO)
		self.assertEqual(sum(p for _e, p in plan), 50)
		self.assertEqual(short, 50)

	def test_points_without_a_bill_go_first_so_bills_stay_returnable(self):
		rows = [entry("bill", 40, SOON, invoice="INV-1"), entry("gift", 40)]
		plan, _short = adjust.plan_take(rows, 40, CO)
		self.assertEqual([e.name for e, _p in plan], ["gift"])


class Site:
	"""In-memory stand-in for the site."""

	def __init__(self, test, rows=(), mode_error=None, limit=500, day_limit=1000):
		self.rows = list(rows)
		self.records = {}
		self.roles = {"URY Admin"}
		self.user = "admin@x.test"
		self.locked = []
		self.mode_error = mode_error
		self.limit = limit
		self.day_limit = day_limit
		names = {
			"_today": lambda: TODAY,
			"_user": lambda: self.user,
			"_roles": lambda: self.roles,
			"_give_limit": lambda: self.limit,
			"_day_limit": lambda: self.day_limit,
			"_lock_user": lambda user: None,
			"_given_today": self._given_today,
			"_written": lambda doctype, name: (
				-sum(r.points for r in self.rows if r.invoice == name and r.redeem_against and r.points < 0)
			),
			"_require_erpnext": self._require,
			"_pairs": lambda customer, company: [(company, "LP")],
			"_lock_customer": lambda customer: self.locked.append(customer),
			"_live_rows": lambda customer, pairs, day=None, lock=True: [
				frappe._dict(r) for r in self.rows if r.expiry_date >= TODAY
			],
			"_insert_entry": self._insert,
			"_load": lambda name: self.records[name],
			"_save": lambda doc: None,
			"_undo_of": self._undo_of,
			"_give_terms": lambda customer, program: (dt.date(2027, 11, 3), "Gold"),
			"_open_bills": lambda customer: [],
			"_row": self._row,
			"_set_row": self._set_row,
			"_earn_row": self._earn_row,
			"_bill_records": lambda customer: [r for r in self.records.values() if r.status == "Posted"],
			"_used": lambda name: (
				-sum(r.points for r in self.rows if r.redeem_against == name and r.points < 0)
			),
			"_note_refund": lambda name, points, note: self.records[name].update(
				not_collected=points, refund_note=note
			),
		}
		for name, fn in names.items():
			p = patch.object(adjust, name, fn, create=True)
			p.start()
			test.addCleanup(p.stop)

	def _given_today(self, user):
		return sum(
			r.points_moved
			for r in self.records.values()
			if r.status == "Posted" and r.action == "Give" and r.posted_by == user
		)

	def _row(self, name):
		return next((r for r in self.rows if r.name == name), None)

	def _set_row(self, name, points, redeem_against):
		self._row(name).update(points=points, redeem_against=redeem_against)

	def _earn_row(self, doctype, bill):
		return next(
			(
				r
				for r in self.rows
				if r.invoice == bill and r.invoice_type == doctype and r.points >= 0 and not r.redeem_against
			),
			None,
		)

	def _require(self):
		if self.mode_error:
			raise frappe.ValidationError(self.mode_error)

	def _insert(self, values):
		name = f"LPE-{len(self.rows) + 1}"
		row = entry(
			name,
			values["loyalty_points"],
			values["expiry_date"],
			against=values.get("redeem_against"),
			company=values["company"],
		)
		row.update(invoice_type=values["invoice_type"], invoice=values.get("invoice"))
		self.rows.append(row)
		return name

	def _undo_of(self, name, excluding=None):
		for key, rec in self.records.items():
			if rec.get("undo_of") == name and rec.status != "Rejected" and key != excluding:
				return key
		return None

	def new(self, action="Give", points=100, user=None, roles=None, undo_of=None):
		if user:
			self.user, self.roles = user, set(roles)
		doc = frappe._dict(
			name=f"ADJ-{len(self.records) + 1}",
			action=action,
			customer="CUST",
			company=CO,
			points=points,
			reason="checked with owner",
			status="Requested",
			requested_by=self.user,
			undo_of=undo_of,
		)
		self.records[doc.name] = doc
		return doc.name


MANAGER = ("mgr@x.test", {"URY Manager"})


class TestRights(unittest.TestCase):
	def test_admin_gives_and_the_till_can_spend_it(self):
		site = Site(self)
		doc = adjust.approve(site.new())
		row = site.rows[-1]
		self.assertEqual(
			(row.points, row.invoice_type, doc.status, doc.points_moved), (100, "POS Invoice", "Posted", 100)
		)
		self.assertIsNone(doc.approved_by)  # nobody is recorded as approving their own request
		self.assertEqual(site.locked, ["CUST"])

	def test_manager_gives_up_to_the_limit_only(self):
		site = Site(self)
		adjust.approve(site.new(points=500, user=MANAGER[0], roles=MANAGER[1]))
		for name in (site.new(points=501), site.new("Take Back", points=1)):
			with self.assertRaises(frappe.PermissionError):
				adjust.approve(name)
		self.assertEqual(len(site.rows), 1)

	def test_cashier_and_captain_nothing(self):
		site = Site(self)
		name = site.new(user="c@x.test", roles={"URY Cashier", "URY Captain"})
		for call in (
			lambda: adjust.approve(name),
			lambda: adjust.reject(site.new(user="d@x.test", roles=set())),
		):
			with self.assertRaises(frappe.PermissionError):
				call()
		with self.assertRaises(frappe.PermissionError):
			adjust.check_new(site.records[name])

	def test_admin_approves_a_managers_request_once(self):
		site = Site(self, [entry("a", 100)])
		name = site.new("Take Back", 60, *MANAGER)
		site.user, site.roles = "admin@x.test", {"URY Admin"}
		self.assertEqual(adjust.approve(name).approved_by, "admin@x.test")
		with self.assertRaises(frappe.ValidationError):
			adjust.approve(name)
		self.assertEqual(balance(site.rows), 40)


class TestManagerAlone(unittest.TestCase):
	def test_a_days_gifts_are_limited_too(self):
		site = Site(self)
		for _n in range(2):
			adjust.approve(site.new(points=500, user=MANAGER[0], roles=MANAGER[1]))
		with self.assertRaises(frappe.PermissionError):
			adjust.approve(site.new(points=1))
		# an approver posting it is not held back, and it does not count against the manager
		site.user, site.roles = "admin@x.test", {"URY Admin"}
		adjust.approve("ADJ-3")
		self.assertEqual(balance(site.rows), 1001)

	def test_undoing_a_take_back_follows_the_rule_for_giving_that_amount(self):
		site = Site(self, [entry("a", 1000)], limit=100)
		small, large = site.new("Take Back", 60), site.new("Take Back", 200)
		for name in (small, large):
			adjust.approve(name)
		for name, taken in ((small, 60), (large, 200)):
			undo = site.new("Give", taken, *MANAGER, undo_of=name)
			if taken <= 100:
				self.assertEqual(adjust.approve(undo).status, "Posted")
			else:
				with self.assertRaises(frappe.PermissionError):
					adjust.approve(undo)


class TestRefusals(unittest.TestCase):
	def test_off_or_external_writes_nothing(self):
		site = Site(self, mode_error="This site uses Other for loyalty.")
		with self.assertRaises(frappe.ValidationError):
			adjust.approve(site.new())
		self.assertEqual(site.rows, [])

	def test_take_back_above_the_balance_is_refused(self):
		site = Site(self, [entry("a", 100), entry("old", 100, PAST)])
		with self.assertRaises(frappe.ValidationError):
			adjust.approve(site.new("Take Back", 101))
		self.assertEqual(len(site.rows), 2)


class TestUndo(unittest.TestCase):
	def test_undo_of_a_take_back_keeps_the_old_expiry_and_happens_once(self):
		site = Site(self, [entry("soon", 60, SOON), entry("late", 100)])
		name = site.new("Take Back", 80)
		adjust.approve(name)
		undo = adjust.new_undo(name, "taken by mistake")
		undo.name = "ADJ-U"
		site.records[undo.name] = undo
		with self.assertRaises(frappe.ValidationError):
			adjust.new_undo(name, "again")
		adjust.approve(undo.name)
		self.assertEqual(balance(site.rows), 160)
		self.assertEqual(balance(site.rows, SOON + dt.timedelta(days=1)), 100)

	def test_undo_of_a_gift_takes_only_what_is_left_of_it(self):
		site = Site(self, [entry("own", 100)])
		name = site.new("Give", 100)
		adjust.approve(name)
		gift = json.loads(site.records[name].entries)[0]["entry"]
		site.rows.append(entry("spent", -70, against=gift, invoice="INV-2"))
		undo = site.new("Take Back", 100, undo_of=name)
		self.assertEqual(adjust.approve(undo).points_moved, 30)
		self.assertEqual(balance(site.rows), 100)

	def test_a_manager_cannot_post_an_undo(self):
		site = Site(self)
		name = site.new()
		adjust.approve(name)
		undo = site.new("Take Back", 100, *MANAGER, undo_of=name)
		with self.assertRaises(frappe.PermissionError):
			adjust.approve(undo)
