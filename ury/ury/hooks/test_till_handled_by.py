"""The sale stays the cashier's; who took the money, cancelled a bill or counted the shift is kept by name (UB-220)."""

import unittest
from datetime import date, datetime
from unittest.mock import MagicMock, patch

import frappe

from ury.ury.doctype.sub_pos_closing.sub_pos_closing import SubPOSClosing
from ury.ury.hooks import ury_pos_closing_entry as closing
from ury.ury.hooks import ury_pos_invoice as hooks
from ury.ury.utils import branch_access

ASHA, OMAR, NOOR = "asha@example.com", "omar@example.com", "noor@example.com"
OTHER_STEPS = ("calculate_and_set_times", "validate_invoice_print", "check_payment", "ro_reload_submit",
	"set_commission_attribution", "apply_disposable_items")


class Case(unittest.TestCase):
	def start(self, *patchers):
		for patcher in patchers:
			patcher.start()
			self.addCleanup(patcher.stop)


class TestNames(Case):
	def setUp(self):
		self.start(*(patch.object(hooks, name) for name in (*OTHER_STEPS, "_open_shift_user", "check_refund_access")))

	def submit(self, user, payments=(("Cash", 60, None),), **values):
		doc = frappe._dict(
			{"flags": frappe._dict(), "payments": [frappe._dict(mode_of_payment=m, amount=a, reference_no=r) for m, a, r in payments]}
			| values
		)
		with patch.object(frappe, "session", frappe._dict(user=user)):
			hooks.before_submit(doc, "before_submit")
		return doc.custom_till_handled_by

	def test_it_is_the_one_who_closes_the_bill_whatever_was_sent(self):
		self.assertEqual(self.submit(OMAR), OMAR)
		self.assertEqual(self.submit(ASHA, custom_till_handled_by=OMAR), ASHA)

	def test_a_return_names_who_made_it(self):
		self.assertEqual(self.submit(OMAR, [("Cash", -60, None)], is_return=1, custom_till_handled_by=ASHA), OMAR)

	def test_a_bill_paid_online_that_closes_by_itself_names_nobody(self):
		online = ("Card", 60, "urysquare:PAY-1")
		self.assertIsNone(self.submit("Administrator", [online], custom_till_handled_by=OMAR))
		self.assertEqual(self.submit(ASHA, [online]), ASHA)
		self.assertEqual(self.submit("Administrator", [online, ("Cash", 5, None)]), "Administrator")

	def test_an_open_bill_submitted_only_to_cancel_it_names_nobody(self):
		self.assertIsNone(self.submit(OMAR, flags=frappe._dict(ury_cancel_order=True)))

	def cancel(self, **flags):
		doc = frappe._dict(flags=frappe._dict(flags), custom_cancelled_by=ASHA)
		with (
			patch.object(frappe, "session", frappe._dict(user=OMAR)),
			patch.object(hooks, "now_datetime", return_value=datetime(2026, 12, 31, 20)),
		):
			hooks.before_cancel(doc, "before_cancel")
		return doc.custom_cancelled_by, doc.custom_cancelled_on, doc.custom_cancelled_after_payment

	def test_a_cancelled_bill_names_who_when_and_whether_it_was_paid(self):
		self.assertEqual(self.cancel(ury_cancel_order=True), (OMAR, datetime(2026, 12, 31, 20), 1))
		self.assertEqual(self.cancel(ury_cancel_order=True, ury_cancel_unpaid=True), (OMAR, datetime(2026, 12, 31, 20), 0))

	def test_the_closing_names_who_counted(self):
		main, sub = frappe._dict(user=ASHA, custom_counted_by=ASHA), frappe._dict(user=ASHA)
		with patch.object(frappe, "session", frappe._dict(user=OMAR)):
			closing.before_submit(main, "before_submit")
			SubPOSClosing.before_submit(sub)
		self.assertEqual((main.custom_counted_by, sub.counted_by, main.user), (OMAR, OMAR, ASHA))


def bill(name, by=OMAR, hour=12, **values):
	return frappe._dict(
		dict(name=name, is_return=0, posting_date=date(2026, 12, 31), posting_time=f"{hour}:00:00", change_amount=0,
			account_for_change_amount="Cash - Co", custom_till_handled_by=by, consolidated_invoice=None) | values)


def paid(parent, mode, amount, reference=None):
	return frappe._dict(parent=parent, mode_of_payment=mode, amount=amount, reference_no=reference,
		type="Cash" if mode == "Cash" else "Bank", account=f"{mode} - Co")


class TestShiftPeople(Case):
	def read(self, bills=(), rows=(), cancelled=(), user=ASHA, roles=("URY Cashier",), branches=("Creek",), shift_user=ASHA, multi=0):
		self.filters = {}

		def get_all(doctype, filters=None, **kwargs):
			if doctype == "URY User":
				return list(branches)
			if doctype == "Sales Invoice Payment":
				return [frappe._dict(row) for row in rows if row.parent in filters["parent"][1]]
			self.filters[filters["docstatus"]] = filters
			return [frappe._dict(row) for row in (cancelled if filters["docstatus"] == 2 else bills)]

		shift = frappe._dict(user=shift_user, pos_profile="Till 1", period_start_date=datetime(2026, 12, 31, 9))
		profile = frappe._dict(branch="Creek", custom_enable_multiple_cashier=multi, applicable_for_users=[
			frappe._dict(user=ASHA, custom_main_cashier=1), frappe._dict(user=NOOR, custom_main_cashier=0)])
		with (
			patch.object(frappe, "session", frappe._dict(user=user)),
			patch.object(frappe, "get_roles", return_value=list(roles)),
			patch.object(frappe, "has_permission", return_value=True),
			patch.object(frappe, "db", MagicMock(get_value=MagicMock(return_value=shift))),
			patch.object(frappe, "get_cached_doc", return_value=profile),
			patch.object(frappe, "get_cached_value", side_effect=lambda dt, name, field: name.split("@")[0].title()),
			patch.object(frappe, "get_all", side_effect=get_all),
			patch.object(branch_access, "get_permitted_documents", return_value=[]),
		):
			return closing.get_shift_people("POE-1")

	def test_cash_kept_and_not_cash_handed_over(self):
		people = self.read(
			[bill("A", change_amount=40), bill("B")],
			[paid("A", "Cash", 100), paid("B", "Card", 30), paid("B", "Cash", 10), paid("B", "Card", 5, "urysquare:PAY-1")],
		)
		self.assertEqual(people["taken"], [{"full_name": "Omar", "payments": [
			{"mode_of_payment": "Cash", "amount": 70}, {"mode_of_payment": "Card", "amount": 30}]}])
		self.assertEqual(people["given_back"], [])

	def test_returns_are_on_their_own_line(self):
		people = self.read([bill("A"), bill("R", is_return=1)], [paid("A", "Cash", 60), paid("R", "Cash", -20)])
		self.assertEqual(people["taken"][0]["payments"], [{"mode_of_payment": "Cash", "amount": 60}])
		self.assertEqual(people["given_back"], [{"full_name": "Omar", "payments": [{"mode_of_payment": "Cash", "amount": 20}]}])

	def test_bills_before_the_shift_or_already_closed_do_not_count(self):
		rows = [paid("A", "Cash", 60), paid("B", "Cash", 60)]
		self.assertEqual(self.read([bill("A", hour=8), bill("B", consolidated_invoice="S-1")], rows)["taken"], [])

	def test_what_customers_still_owe_in_this_shift(self):
		self.assertEqual(self.read([
			bill("A", outstanding_amount=30, by=ASHA),  # the cashier's own bill
			bill("B", outstanding_amount=12.5),
			bill("C"),
			bill("D", hour=8, outstanding_amount=99),
			bill("E", consolidated_invoice="S-1", outstanding_amount=99),
		])["owed"], 42.5)

	def test_the_cashiers_own_bills_are_not_named(self):
		rows = [paid("A", "Cash", 60), paid("B", "Cash", 60)]
		self.assertEqual(self.read([bill("A", by=ASHA), bill("B", by=None)], rows)["taken"], [])

	def test_cancelled_bills_are_named(self):
		row = dict(rounded_total=0, custom_cancelled_by=OMAR)
		self.assertEqual(
			self.read(cancelled=[
				row | dict(name="A", grand_total=60, custom_cancelled_after_payment=1),
				row | dict(name="B", grand_total=20.4, rounded_total=20, custom_cancelled_after_payment=0),
			], rows=[paid("A", "Card", 60), paid("B", "Cash", 20)])["cancelled"],
			[
				{"name": "A", "amount": 60, "full_name": "Omar", "after_payment": 1, "methods": ["Card"]},
				{"name": "B", "amount": 20, "full_name": "Omar", "after_payment": 0, "methods": []},
			],
		)

	def test_the_drawer_of_a_sub_cashier_follows_the_cashier_of_each_bill(self):
		self.read(user=NOOR, shift_user=NOOR, multi=1)
		self.assertEqual((self.filters[1]["cashier"], self.filters[2]["cashier"]), (NOOR, NOOR))
		self.assertNotIn("owner", self.filters[1])
		self.read(multi=1)  # the main shift
		self.assertEqual(self.filters[1]["owner"], ASHA)
		self.assertNotIn("cashier", self.filters[2])

	def test_only_the_cashier_or_a_manager_of_the_branch_reads_it(self):
		self.read(user=OMAR, roles=("URY Manager",))
		for refused in (dict(user=NOOR), dict(user=OMAR, roles=("URY Manager",), branches=("Marina",)), dict(branches=())):
			with self.subTest(refused), self.assertRaises(frappe.PermissionError):
				self.read(**refused)


if __name__ == "__main__":
	unittest.main()
