"""Refunding a bill after a take back, and ERPNext's redemption over-draw (no site needed).

`Erp` behaves as ERPNext 15.119 / 16.51 SalesInvoice does for the three methods URY changes."""

import datetime as dt
import unittest
from unittest.mock import patch

import frappe

from ury.loyalty import adjust, bill_points, modes, registry
from ury.loyalty.tests.test_adjust import CO, LATER, MANAGER, SOON, TODAY, Site, balance, entry


class Erp:
	doctype = "POS Invoice"

	def __init__(self, site, name, earns=0, redeems=0):
		self.site, self.name, self.earns = site, name, earns
		self.customer, self.company, self.loyalty_program = "CUST", CO, "LP"
		self.loyalty_points, self.redeem_loyalty_points = redeems, int(bool(redeems))
		self.posting_date, self.grand_total = TODAY, 100

	def _add(self, points, expiry, against=None):
		row = entry(f"LPE-{len(self.site.rows) + 1}", points, expiry, against=against, invoice=self.name)
		self.site.rows.append(row)

	def make_loyalty_point_entry(self):
		self._add(self.earns, LATER)

	def delete_loyalty_point_entry(self):
		mine = [r for r in self.site.rows if r.invoice == self.name]
		if mine and any(r.redeem_against == mine[0].name for r in self.site.rows):
			raise frappe.ValidationError(
				"can't be cancelled since the Loyalty Points earned has been redeemed"
			)
		for row in mine:
			self.site.rows.remove(row)

	def apply_loyalty_points(self):
		points = self.loyalty_points
		used = {}
		for r in self.site.rows:
			if r.points < 0:
				used[r.redeem_against] = used.get(r.redeem_against, 0) + r.points
		for r in sorted(self.site.rows, key=lambda r: r.expiry_date):
			if r.points <= 0 or r.invoice_type != self.doctype or r.invoice == self.name:
				continue
			take = min(r.points - used.get(r.name, 0), points)  # ERPNext: subtracts a negative
			self._add(-take, r.expiry_date, against=r.name)
			points -= take
			if points < 1:
				break


class Bill(bill_points.ErpnextPoints, Erp):
	pass


def till(test, on=True, ury=True):
	"""A bill of URY's till with ERPNext loyalty on; `ury=False`: any other bill."""
	provider = frappe._dict(awards_through_erpnext=lambda: True)
	for module, name, value in (
		(modes, "ury_till", lambda doc: "Till" if ury else None),
		(modes, "profile_on", lambda profile: True),
		(registry, "get_settings", lambda: frappe._dict(enabled=int(on))),
		(registry, "get_provider", lambda *a: provider),
	):
		patcher = patch.object(module, name, value)
		patcher.start()
		test.addCleanup(patcher.stop)


def refund(site, name, keeps=None):
	"""What ERPNext does when a return (keeps = points still earned) or a cancel (None) is submitted."""
	bill = Bill(site, name, earns=keeps or 0)
	bill.delete_loyalty_point_entry()
	if keeps is not None:
		bill.make_loyalty_point_entry()
	return bill


def take_back(site, points):
	name = site.new("Take Back", points, "admin@x.test", {"URY Admin"})
	adjust.approve(name)
	return name


class TestRefundAfterTakeBack(unittest.TestCase):
	def setUp(self):
		self.site = Site(self)
		Bill(self.site, "INV-1", earns=100).make_loyalty_point_entry()

	def test_full_return_removes_what_is_left_and_records_the_rest(self):
		name = take_back(self.site, 60)
		refund(self.site, "INV-1", keeps=0)
		self.assertEqual(balance(self.site.rows), 0)
		self.assertEqual(self.site.records[name].not_collected, 60)
		self.assertIn("INV-1", self.site.records[name].refund_note)

	def test_cancel_and_partial_return_never_go_below_zero(self):
		name = take_back(self.site, 60)
		refund(self.site, "INV-1", keeps=40)
		self.assertEqual(balance(self.site.rows), 0)
		self.assertEqual(self.site.records[name].not_collected, 20)
		refund(self.site, "INV-1")
		self.assertEqual(balance(self.site.rows), 0)
		self.assertEqual(self.site.records[name].not_collected, 60)

	def test_cancelling_the_return_puts_the_take_back_back(self):
		name = take_back(self.site, 60)
		refund(self.site, "INV-1", keeps=0)
		refund(self.site, "INV-1", keeps=100)
		self.assertEqual(balance(self.site.rows), 40)
		self.assertEqual(self.site.records[name].not_collected, 0)

	def test_a_second_take_back_only_counts_what_the_bill_still_has(self):
		take_back(self.site, 60)
		second = take_back(self.site, 40)
		refund(self.site, "INV-1", keeps=70)
		self.assertEqual(balance(self.site.rows), 0)
		self.assertEqual(self.site.records[second].not_collected, 30)

	def _undo(self, name):
		undo = adjust.new_undo(name, "taken by mistake")
		undo.name = "ADJ-U"
		self.site.records[undo.name] = undo
		return adjust.approve(undo.name)

	def test_refund_after_an_undo_leaves_nothing_from_that_bill(self):
		name = take_back(self.site, 60)
		self._undo(name)
		refund(self.site, "INV-1", keeps=0)
		self.assertEqual(balance(self.site.rows), 0)
		self.assertEqual(self.site.records[name].not_collected, 60)

	def test_undo_after_a_refund_gives_nothing_back(self):
		name = take_back(self.site, 60)
		refund(self.site, "INV-1", keeps=0)
		with self.assertRaises(frappe.ValidationError):
			self._undo(name)
		self.assertEqual(balance(self.site.rows), 0)

	def test_a_refund_keeps_points_the_guest_already_used(self):
		name = take_back(self.site, 60)
		self._undo(name)
		gift = self.site.rows[-1].name
		self.site.rows.append(entry("used", -25, against=gift, invoice="INV-9"))
		refund(self.site, "INV-1", keeps=0)
		self.assertEqual(balance(self.site.rows), 0)
		self.assertEqual(self.site.records[name].not_collected, 60)

	def test_a_bill_without_a_take_back_is_as_before(self):
		refund(self.site, "INV-1", keeps=40)
		self.assertEqual(balance(self.site.rows), 40)


class TestOverDraw(unittest.TestCase):
	def setUp(self):
		till(self)
		self.site = Site(self)
		self.site.rows += [entry("a", 100, SOON), entry("b", 100, LATER)]

	def redeem(self, name, points):
		bill = Bill(self.site, name, redeems=points)
		bill.apply_loyalty_points()
		return bill

	def test_spent_points_do_not_return_when_an_entry_expires(self):
		self.redeem("INV-1", 100)
		self.redeem("INV-2", 50)
		self.assertEqual(balance(self.site.rows), 50)
		self.assertEqual(balance(self.site.rows, SOON + dt.timedelta(days=1)), 50)

	def test_more_than_the_real_balance_is_refused_on_save_and_submit(self):
		# what an earlier over-draw leaves: ERPNext shows 100 after "a" expires, 50 are real
		self.site.rows += [entry("u", -150, SOON, against="a", invoice="OLD")]
		bill = Bill(self.site, "INV-3", redeems=60)
		for call in (bill.check_real_balance, bill.apply_loyalty_points):
			with self.assertRaises(frappe.ValidationError):
				call()
		self.assertEqual(len(self.site.rows), 3)

	def test_points_moved_from_another_company_earlier_can_be_spent(self):
		# rows written by the transfer before it named the bill type
		self.site.rows.append(entry("moved", 40, SOON))
		self.site.rows[-1].invoice_type = None
		self.redeem("INV-1", 240)
		self.assertEqual(balance(self.site.rows), 0)

	def test_points_given_back_by_a_return_still_go_through_erpnext(self):
		self.redeem("INV-1", 30)
		with patch.object(Erp, "apply_loyalty_points") as upstream:
			self.redeem("RET-1", -30)
		upstream.assert_called_once()


class TestOutsideUry(unittest.TestCase):
	"""Bills that are not URY's till, and a till with URY loyalty off: ERPNext's own behaviour, but a discount given
	is always deducted."""

	def setUp(self):
		self.site = Site(self)
		self.site.rows += [entry("a", 100, SOON), entry("b", 100, LATER)]

	def bill(self, name, points, doctype="POS Invoice"):
		bill = Bill(self.site, name, redeems=points)
		bill.doctype = doctype
		return bill

	def test_erpnext_writes_the_rows_and_nothing_is_refused(self):
		for on, ury in ((True, False), (False, True)):
			with self.subTest(on=on, ury=ury):
				self.setUp()
				till(self, on=on, ury=ury)
				self.site.rows.append(entry("u", -150, SOON, against="a", invoice="OLD"))
				with patch.object(Erp, "apply_loyalty_points") as upstream:
					with patch.object(adjust, "_written", lambda *a: 60):
						self.bill("INV-3", 60).check_real_balance()
						self.bill("INV-3", 60).apply_loyalty_points()
				upstream.assert_called_once()
				self.assertEqual(len(self.site.rows), 3)

	def test_a_sales_invoice_deducts_what_erpnext_left_out(self):
		till(self, ury=False)
		self.bill("SINV-1", 150, "Sales Invoice").apply_loyalty_points()
		self.assertEqual(balance(self.site.rows), 50)

	def test_a_till_sales_invoice_can_spend_a_gift(self):
		till(self)
		self.bill("SINV-1", 150, "Sales Invoice").apply_loyalty_points()
		self.assertEqual(balance(self.site.rows), 50)


if __name__ == "__main__":
	unittest.main()
