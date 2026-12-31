"""A return lowers the cash of the shift that is open when it is made, whoever makes it (DECISIONS_PLAN R1)."""

import unittest
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import frappe
from erpnext.accounts.doctype.pos_closing_entry import pos_closing_entry as erpnext_closing

from ury.loyalty.tests.utils import FakeDoc
from ury.ury.class_overrides.pos_invoice_merge_log import CustomPOSInvoiceMergeLog
from ury.ury.doctype.sub_pos_closing import sub_pos_closing
from ury.ury.doctype.ury_order import ury_order
from ury.ury.hooks import ury_pos_invoice as hooks

ASHA, NUR, OMAR = "asha@x", "nur@x", "omar@x"  # main cashier, second cashier, manager
MORNING, EVENING = datetime(2026, 12, 31, 9), datetime(2026, 12, 31, 17)
BESIDES = ("pos_invoice_naming", "order_type_update", "calculate_and_set_times", "ro_reload_submit",
	"set_commission_attribution", "check_final_total", "release_merged_tables", "check_refund_access")


class Case(unittest.TestCase):
	def start(self, *patchers):
		for patcher in patchers:
			patcher.start()
			self.addCleanup(patcher.stop)


class TestReturnInClosing(Case):
	"""The real document events and ERPNext's own sum of the payments; the database is a list of bills and shifts."""

	def setUp(self):
		self.bills, self.now, self.multi = [], MORNING, 0
		self.shifts = [frappe._dict(user=ASHA, start=MORNING, status="Open")]
		self.db = MagicMock()
		self.db.exists.side_effect = lambda dt, f: dt == "POS Opening Entry" and any(
			s.user == f["user"] and s.status == f["status"] for s in self.shifts)
		self.db.get_value.return_value = 0
		self.db.set_value.side_effect = lambda dt, name, field, value, **kw: self.owners.update({name: value})
		self.owners = {}
		profile = lambda dt, name: frappe._dict(  # noqa: E731
			name=name, custom_enable_multiple_cashier=self.multi, applicable_for_users=[
				frappe._dict(user=NUR, custom_main_cashier=0), frappe._dict(user=ASHA, custom_main_cashier=1)])
		self.start(
			*(patch.object(hooks, name) for name in BESIDES),
			patch.object(frappe, "db", self.db),
			patch.object(frappe, "session", frappe._dict(user=OMAR)),
			patch.object(frappe, "get_cached_doc", side_effect=profile),
			patch.object(frappe, "get_all", side_effect=self.open_shift_users),
			patch.object(ury_order, "_check_billing_access"),
			patch.object(erpnext_closing, "get_payment_rows_by_invoice", side_effect=lambda bills: {
				(b.doctype, b.name): [frappe._dict(row) for row in b.payments] for b in bills}),
		)

	def open_shift_users(self, doctype, **kwargs):
		if doctype != "POS Opening Entry":
			raise AssertionError(doctype)
		return [s.user for s in sorted(self.shifts, key=lambda s: s.start, reverse=True) if s.status == "Open"]

	def add(self, name, payments, **values):
		doc = FakeDoc(dict(doctype="POS Invoice", name=name, docstatus=1, pos_profile="Till 1", payments=[
			frappe._dict(mode_of_payment=mode, amount=amount, account=mode, type="Cash" if mode == "Cash" else "Bank")
			for mode, amount in payments], account_for_change_amount="Cash", change_amount=0, items=[]) | values)
		self.bills.append(doc)
		return doc

	def sale(self, payments, cashier=ASHA, **values):
		return self.add(f"S{len(self.bills)}", payments, owner=ASHA, cashier=cashier, posted=self.now, **values)

	def give_back(self, sale, payments, by=OMAR, **values):
		"""The copy ERPNext makes of the bill, submitted by `by`."""
		doc = self.add(f"R{len(self.bills)}", payments, is_return=1, return_against=sale.name, owner=by,
			cashier=sale.cashier, posted=sale.posted, set_posting_time=1, invoice_printed=1, restaurant_table="T1",
			custom_merged_tables="T2", custom_merged_pos_invoice="S9", **values)
		try:
			with patch.object(frappe, "session", frappe._dict(user=by)):
				hooks.before_insert(doc, None)
				hooks.before_validate(doc, None)
				if not doc.set_posting_time:  # as TransactionBase.validate_posting_time
					doc.posted = self.now
				hooks.before_submit(doc, None)
				hooks.on_submit(doc, None)
		except frappe.ValidationError:
			self.bills.remove(doc)
			raise
		return doc

	def expected(self, user, field="owner"):
		"""{method: amount} for the open shift of `user`; the second cashier's shift is counted by `cashier`."""
		start = next(s.start for s in self.shifts if s.user == user and s.status == "Open")
		mine = [b for b in self.bills if (self.owners.get(b.name) or b.owner if field == "owner" else b.cashier) == user
			and b.posted >= start and not b.get("consolidated_invoice")]
		return {row.mode_of_payment: row.amount for row in erpnext_closing.get_payments(mine)}

	def close(self, user):
		for shift in self.shifts:
			if shift.user == user:
				shift.status = "Closed"
		if user == ASHA:
			for bill in self.bills:
				bill.consolidated_invoice = "SI-1"

	def test_cash_and_card_on_the_same_shift(self):
		sale = self.sale([("Cash", 100), ("Card", 50)], change_amount=40)
		self.assertEqual(self.expected(ASHA), {"Cash": 60, "Card": 50})
		doc = self.give_back(sale, [("Cash", -60), ("Card", -50)])
		self.assertEqual(self.expected(ASHA), {"Cash": 0, "Card": 0})
		self.assertEqual((doc.owner, doc.custom_till_handled_by), (ASHA, OMAR))

	def test_part_of_the_bill(self):
		sale = self.sale([("Cash", 60)])
		self.give_back(sale, [("Cash", -20)])
		self.assertEqual(self.expected(ASHA), {"Cash": 40})

	def test_the_cashiers_own_return_counts_as_before(self):
		sale = self.sale([("Cash", 60)])
		self.give_back(sale, [("Cash", -60)], by=ASHA)
		self.assertEqual(self.expected(ASHA), {"Cash": 0})
		self.db.set_value.assert_not_called()

	def test_a_bill_of_a_closed_shift_counts_in_the_one_open_now(self):
		sale = self.sale([("Cash", 60), ("Card", 30)])
		self.close(ASHA)
		self.now = EVENING
		self.shifts.append(frappe._dict(user=NUR, start=EVENING, status="Open"))
		self.now += timedelta(hours=1)
		doc = self.give_back(sale, [("Cash", -60), ("Card", -30)])
		self.assertEqual((doc.owner, doc.posted), (NUR, self.now))
		self.assertEqual(self.expected(NUR), {"Cash": -60, "Card": -30})

	def test_a_return_kept_as_draft_counts_in_the_shift_that_submits_it(self):
		sale = self.sale([("Cash", 60)])
		doc = FakeDoc(dict(sale, is_return=1, docstatus=0, set_posting_time=1))
		hooks.before_validate(doc, None)
		self.assertEqual(doc.set_posting_time, 1)
		doc.docstatus = 1
		hooks.before_validate(doc, None)
		self.assertEqual(doc.set_posting_time, 0)

	def test_no_open_shift(self):
		sale = self.sale([("Cash", 60)])
		self.close(ASHA)
		self.assertRaisesRegex(frappe.ValidationError, "Open a shift on Till 1 first", self.give_back, sale, [("Cash", -60)])

	def test_several_cashiers(self):
		self.multi = 1
		self.shifts.append(frappe._dict(user=NUR, start=MORNING, status="Open"))
		main, second = self.sale([("Cash", 100)]), self.sale([("Cash", 70), ("Card", 10)], cashier=NUR)
		self.give_back(main, [("Cash", -100)])
		self.assertEqual(self.expected(NUR, "cashier"), {"Cash": 70, "Card": 10})
		self.give_back(second, [("Cash", -70), ("Card", -10)])
		self.assertEqual(self.expected(NUR, "cashier"), {"Cash": 0, "Card": 0})
		# The main closing covers both drawers.
		self.assertEqual(self.expected(ASHA), {"Cash": 0, "Card": 0})

	def test_a_part_paid_bill_counts_with_the_money_taken_and_once(self):
		self.multi = 1
		self.shifts.append(frappe._dict(user=NUR, start=MORNING, status="Open"))
		self.sale([("Cash", 30)], cashier=NUR, grand_total=100, outstanding_amount=70, status="Partly Paid")
		self.sale([("Cash", 50)])
		self.assertEqual(self.expected(NUR, "cashier"), {"Cash": 30})
		self.assertEqual(self.expected(ASHA), {"Cash": 80})  # both drawers; the second one's count is added to the main one's

	def test_the_second_cashier_has_closed_and_the_main_one_not(self):
		self.multi = 1
		self.shifts.append(frappe._dict(user=NUR, start=MORNING, status="Open"))
		sale = self.sale([("Cash", 70)], cashier=NUR)
		self.close(NUR)
		self.now = EVENING
		self.give_back(sale, [("Cash", -70)])
		self.assertEqual(self.expected(ASHA), {"Cash": 0})
		# Not in a later shift of the second cashier either: that drawer did not pay it.
		self.shifts.append(frappe._dict(user=NUR, start=EVENING + timedelta(hours=1), status="Open"))
		self.assertEqual(self.expected(NUR, "cashier"), {})

	def test_the_main_cashier_has_no_open_shift(self):
		self.multi = 1
		self.shifts = [frappe._dict(user=NUR, start=MORNING, status="Open")]
		sale = self.sale([("Cash", 70)], cashier=NUR)
		self.assertRaisesRegex(frappe.ValidationError, "Open a shift", self.give_back, sale, [("Cash", -70)])

	def test_the_table_and_the_merged_bill_are_left_alone(self):
		doc = self.give_back(self.sale([("Cash", 60)]), [("Cash", -60)])
		for field in ("restaurant_table", "custom_merged_tables", "custom_merged_pos_invoice"):
			self.assertIsNone(doc[field])
		self.assertEqual(doc.invoice_printed, 0)

	def test_a_sale_keeps_its_table_and_time(self):
		doc = FakeDoc(dict(restaurant_table=None, invoice_printed=1, set_posting_time=1, docstatus=1))
		hooks.before_insert(doc, None)
		with patch.object(hooks, "check_answered"), patch.object(hooks, "take_off_refunds"):
			hooks.before_validate(doc, None)
		self.assertEqual((doc.invoice_printed, doc.set_posting_time), (1, 1))

	def test_no_packaging_is_added_and_the_price_list_stays(self):
		doc = FakeDoc(dict(is_return=1, items=[frappe._dict(item_code="TEA", qty=-1)], selling_price_list="Room"))
		hooks.apply_disposable_items(doc)
		with patch.object(hooks, "get_branch_settings", return_value=frappe._dict(custom_invoice_series_prefix="B-")):
			hooks.validate_price_list(doc, None)
		self.assertEqual((len(doc["items"]), doc.selling_price_list), (1, "Room"))

	def test_a_printed_bill_still_cannot_lose_dishes(self):
		line = lambda qty: SimpleNamespace(item_code="TEA", item_name="Tea", qty=qty)  # noqa: E731
		doc = SimpleNamespace(name="S1", waiter="w", invoice_printed=1, pos_profile="Till 1", items=[line(1)])
		with patch.object(frappe, "get_doc", return_value=SimpleNamespace(items=[line(2)])):
			self.assertRaisesRegex(frappe.ValidationError, "after invoice is printed", hooks.validate_invoice, doc, None)


class TestSubClosing(Case):
	def test_the_saved_list_has_every_bill_of_the_shift(self):
		"""Part-paid bills too (R22-4), and the return and the bill it was made for; no bill of an earlier shift of the day."""
		def bill(name, hour, total, owed=0):
			return frappe._dict(name=name, posting_date=MORNING.date(), grand_total=total, outstanding_amount=owed,
				timestamp=datetime(2026, 12, 31, hour))

		db = MagicMock(get_value=MagicMock(return_value=0))
		db.sql.return_value = [bill("EARLIER", 8, 10), bill("PAID", 10, 60), bill("PART", 11, 100, owed=70),
			bill("RETURN", 12, -60), bill("LATER", 19, 10)]
		self.start(patch.object(frappe, "get_all", return_value=[]), patch.object(frappe, "db", db),
			patch.object(sub_pos_closing, "check_closing_access"), patch.object(sub_pos_closing, "now", return_value="2026-12-31 18:00:00"))
		doc = FakeDoc(user=NUR, pos_profile="Till 1", period_start_date=MORNING)
		sub_pos_closing.SubPOSClosing.validate(doc)
		self.assertEqual([(row.pos_invoice, row.outstanding_amount) for row in doc.pos_transactions],
			[("PAID", 0), ("PART", 70), ("RETURN", 0)])
		self.assertEqual(doc.outstanding_amount, 70)
		query, values = db.sql.call_args.args
		self.assertEqual(values, (NUR, "Till 1"))
		# The status says nothing about the drawer: only bills that a main closing has taken are left out.
		self.assertIn('status != "Consolidated"', query)
		self.assertEqual(query.count("status"), 2)  # docstatus and that one


class TestMerge(Case):
	def test_each_return_is_linked_to_its_own_credit_note(self):
		notes = iter(["CN-1", "CN-2"])
		note = lambda: frappe._dict(name=next(notes), flags=frappe._dict(), save=lambda: None, submit=lambda: None)  # noqa: E731
		log = SimpleNamespace(get_new_sales_invoice=note, merge_pos_invoice_into=lambda doc, bills: doc,
			get_posting_date_and_time=lambda doc: (None, None))
		returns = [frappe._dict(name=name, is_return=1) for name in ("R1", "R2", "R3")]
		result = CustomPOSInvoiceMergeLog.process_merging_into_credit_notes(
			log, {"SI-1": returns[:2], "SI-2": returns[2:], None: []})
		self.assertEqual(result, {"CN-1": ["R1", "R2"], "CN-2": ["R3"]})
		self.assertEqual(log.consolidated_credit_note, "CN-2")

		# ERPNext's own step after it: also empties the link when the closing is cancelled.
		for bill in returns:
			bill.update(load_from_db=lambda: None, set_status=lambda **kw: None, save=lambda: None)
		log.docstatus = 1
		CustomPOSInvoiceMergeLog.update_pos_invoices(log, returns, "SI-9", result)
		self.assertEqual([bill.consolidated_invoice for bill in returns], ["CN-1", "CN-1", "CN-2"])
		log.docstatus = 2
		CustomPOSInvoiceMergeLog.update_pos_invoices(log, returns)
		self.assertEqual([bill.consolidated_invoice for bill in returns], [None] * 3)


if __name__ == "__main__":
	unittest.main()
