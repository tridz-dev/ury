"""A table with a bill that is printed but not paid is not a free table.

Printing a bill clears URY Table.occupied, so the move, merge, unmerge and
cancel paths have to look at the bills themselves. Real records: each bill is
placed through self ordering.
"""

from unittest.mock import patch

import frappe

from ury.ury.api import fire_gate
from ury.ury.api.self_ordering import close_invoice_sessions, get_order_status
from ury.ury.api.test_self_ordering_session_endpoints import SelfOrderPlacingFixtures, resolve_hooks
from ury.ury.doctype.ury_order.ury_order import (
	_fill_full_payment,
	_free_tables_if_no_open_invoices,
	cancel_order,
	merge_tables_batch,
	table_transfer,
	unmerge_tables,
)

REPORTED = "ury.ury.utils.online_payments._reported"
REFERENCE = "test-app:1"
TASK_APP = "ury.ury.doctype.ury_order.ury_order.can_make_refund_task"
# Runs inside cancel_order's transaction, where an app's on_cancel hook would add its task.
DURING_CANCEL = "ury.ury.doctype.ury_order.ury_order.release_order_reservations"


class TestOpenBill(SelfOrderPlacingFixtures):
	def setUp(self):
		super().setUp()
		for patcher in (resolve_hooks("noop_resolver"), patch("ury.ury.doctype.ury_order.ury_order.cancel_kot")):
			patcher.start()
			self.addCleanup(patcher.stop)

		self.table = self.a["table"]
		room = frappe.db.get_value("URY Table", self.table, "restaurant_room")
		self.other, self.third = "OpenBill Table 2", "OpenBill Table 3"
		for name in (self.other, self.third):
			if not frappe.db.exists("URY Table", name):
				frappe.get_doc({
					"doctype": "URY Table", "name": name, "restaurant_room": room,
					"branch": self.a["branch"], "no_of_seats": 4,
				}).insert(ignore_permissions=True, ignore_mandatory=True)
		self.clear_tables()
		self.addCleanup(self.clear_tables)

		profile = frappe.get_doc("POS Profile", self.a["pos_profile"])
		if not profile.get("role_allowed_for_table_transfer"):
			profile.append("role_allowed_for_table_transfer", {"role": "System Manager"})
			profile.flags.ignore_validate = True
			profile.flags.ignore_mandatory = True
			profile.save(ignore_permissions=True)

	def clear_tables(self):
		"""Drop the draft bills and links a test left on its tables."""
		tables = [self.table, self.other, self.third]
		frappe.db.delete("POS Invoice", {"restaurant_table": ["in", tables], "docstatus": 0})
		for name in tables:
			frappe.db.set_value("URY Table", name, {"occupied": 0, "merged_with": None, "latest_invoice_time": None})
		frappe.db.commit()

	def bill(self, table=None, printed=False):
		"""A draft bill on `table`, as it looks after ordering and, with `printed`, after printing."""
		raw = self.open_real_session(table=True)[0]
		invoice = self.place(raw)["invoice"]
		table = table or self.table
		frappe.db.set_value("POS Invoice", invoice, {"restaurant_table": table, "invoice_printed": int(printed)})
		for name in (self.table, self.other, self.third):
			frappe.db.set_value("URY Table", name, "occupied", 0)
		if not printed:
			frappe.db.set_value("URY Table", table, "occupied", 1)
		frappe.db.commit()
		return invoice

	def on_table(self, invoice):
		return frappe.db.get_value("POS Invoice", invoice, "restaurant_table")

	def assert_move_refused(self, printed):
		staying = self.bill(self.other, printed=printed)
		moving = self.bill()
		# occupied is what the old check read; the bill alone must be enough
		frappe.db.set_value("URY Table", self.other, "occupied", 0)

		with self.assertRaisesRegex(frappe.ValidationError, "open bill"):
			table_transfer(self.table, self.other, moving)

		self.assertEqual(self.on_table(moving), self.table)
		self.assertEqual(self.on_table(staying), self.other)

	def test_no_move_onto_a_printed_bill(self):
		self.assert_move_refused(printed=True)

	def test_no_move_onto_an_unprinted_bill_of_a_table_marked_free(self):
		self.assert_move_refused(printed=False)

	def test_a_printed_bill_can_be_moved(self):
		invoice = self.bill(printed=True)

		table_transfer(self.table, self.other, invoice)

		self.assertEqual(self.on_table(invoice), self.other)

	def test_no_merge_with_a_table_that_has_a_printed_bill(self):
		self.bill(self.other, printed=True)

		with self.assertRaisesRegex(frappe.ValidationError, "open bill"):
			merge_tables_batch(self.table, [self.other])

		self.assertFalse(frappe.db.get_value("URY Table", self.table, "merged_with"))

	def test_a_table_with_a_printed_bill_can_still_take_in_a_free_one(self):
		self.bill(printed=True)

		merge_tables_batch(self.table, [self.other])

		self.assertEqual(frappe.db.get_value("URY Table", self.table, "merged_with"), self.other)

	def merged_bill(self, printed):
		merge_tables_batch(self.table, [self.other])
		invoice = self.bill(printed=printed)
		frappe.db.set_value("POS Invoice", invoice, "custom_merged_tables", self.other)
		frappe.db.commit()
		return invoice

	def test_a_printed_bill_on_merged_tables_can_be_separated_and_moved(self):
		invoice = self.merged_bill(printed=True)

		with self.assertRaisesRegex(frappe.ValidationError, "Unmerge first"):
			table_transfer(self.table, self.third, invoice)
		unmerge_tables(self.other)
		table_transfer(self.table, self.third, invoice)

		self.assertFalse(frappe.db.get_value("URY Table", self.table, "merged_with"))
		self.assertFalse(frappe.db.get_value("URY Table", self.other, "merged_with"))
		self.assertFalse(frappe.db.get_value("POS Invoice", invoice, "custom_merged_tables"))
		self.assertEqual(self.on_table(invoice), self.third)

	def test_merged_tables_with_an_open_order_say_what_to_do(self):
		invoice = self.merged_bill(printed=False)

		for action in (lambda: unmerge_tables(self.other), lambda: table_transfer(self.table, self.third, invoice)):
			with self.assertRaisesRegex(frappe.ValidationError, f"{invoice}.*Print or settle it"):
				action()

		self.assertEqual(frappe.db.get_value("URY Table", self.table, "merged_with"), self.other)

	def test_no_move_onto_merged_tables(self):
		merge_tables_batch(self.other, [self.third])
		invoice = self.bill()

		with self.assertRaisesRegex(frappe.ValidationError, "merged tables"):
			table_transfer(self.table, self.other, invoice)

		self.assertEqual(self.on_table(invoice), self.table)

	def test_unmerge_without_a_bill(self):
		merge_tables_batch(self.table, [self.other])

		unmerge_tables(self.table)

		self.assertFalse(frappe.db.get_value("URY Table", self.table, "merged_with"))

	def paid_online_bill(self):
		invoice = self.bill()
		doc = frappe.get_doc("POS Invoice", invoice)
		doc.set("payments", [{"mode_of_payment": self.mode_of_payment, "amount": 50, "reference_no": REFERENCE}])
		doc.flags.ignore_validate = True
		doc.flags.ignore_mandatory = True
		doc.save(ignore_permissions=True)
		frappe.db.commit()
		return invoice

	def assert_cancel_refused(self, invoice, message):
		with self.assertRaisesRegex(frappe.ValidationError, message):
			cancel_order(invoice, "guest left")
		frappe.db.rollback()
		self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "docstatus"), 0)
		self.assertEqual(frappe.db.get_value("URY Table", self.table, "occupied"), 1)

	def cancel_with_task(self, invoice, names=None):
		"""Cancel while an app that takes online payments opens a task naming `names`."""
		def make_task(*args, **kwargs):
			frappe.get_doc({
				"doctype": "ToDo", "description": f"Order {names or invoice} was cancelled. Refund it.",
			}).insert(ignore_permissions=True)

		with patch(TASK_APP, return_value=True), patch(DURING_CANCEL, side_effect=make_task):
			return cancel_order(invoice, "guest left")

	def assert_cancelled_with_refund_due(self, out, invoice, amount):
		self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "docstatus"), 2)
		self.assertEqual(out["refund_due"], amount)
		self.assertIn("refund", out["message"])

	def test_a_bill_paid_online_is_cancelled_with_a_refund_task(self):
		invoice = self.paid_online_bill()

		out = self.cancel_with_task(invoice)

		self.assert_cancelled_with_refund_due(out, invoice, 50)

	def test_the_refund_due_is_what_is_still_held(self):
		invoice = self.paid_online_bill()

		with patch(REPORTED, return_value=({REFERENCE: 10.0}, set())):
			out = self.cancel_with_task(invoice)

		self.assert_cancelled_with_refund_due(out, invoice, 10)

	def test_no_cancel_when_no_app_can_make_a_refund_task(self):
		invoice = self.paid_online_bill()
		with patch(TASK_APP, return_value=False):
			self.assert_cancel_refused(invoice, "no refund task")

	def test_no_cancel_when_the_app_makes_no_task(self):
		invoice = self.paid_online_bill()
		with patch(TASK_APP, return_value=True):
			self.assert_cancel_refused(invoice, "no refund task")

	def test_a_task_for_another_bill_does_not_count(self):
		invoice = self.paid_online_bill()
		with self.assertRaisesRegex(frappe.ValidationError, "no refund task"):
			self.cancel_with_task(invoice, names=f"{invoice}-1")

	def test_an_older_task_does_not_count(self):
		invoice = self.paid_online_bill()
		task = frappe.get_doc({"doctype": "ToDo", "description": f"Look at {invoice}"}).insert(ignore_permissions=True)
		frappe.db.commit()
		self.addCleanup(frappe.delete_doc, "ToDo", task.name, ignore_permissions=True)
		with patch(TASK_APP, return_value=True):
			self.assert_cancel_refused(invoice, "no refund task")

	def payment_request(self, invoice, status="Paid"):
		"""URY's own Pay Online: money on a Payment Request, no row on the bill."""
		request = frappe.get_doc({
			"doctype": "Payment Request", "name": f"PR-{invoice}", "docstatus": 1, "status": status,
			"reference_doctype": "POS Invoice", "reference_name": invoice, "grand_total": 50, "outstanding_amount": 0,
		})
		request.db_insert()
		frappe.db.commit()
		self.addCleanup(self.delete_and_commit, "Payment Request", request.name)

	def delete_and_commit(self, doctype, name):
		frappe.db.rollback()
		frappe.db.delete(doctype, {"name": name})
		frappe.db.commit()

	def test_no_cancel_of_a_bill_paid_by_pay_online(self):
		invoice = self.bill()
		self.payment_request(invoice)
		with patch(TASK_APP, return_value=True):
			self.assert_cancel_refused(invoice, "Settle it.*credit note")

	def test_no_cancel_when_the_payment_cannot_be_checked(self):
		invoice = self.paid_online_bill()
		with patch(REPORTED, return_value=({}, {REFERENCE})):
			self.assert_cancel_refused(invoice, "Could not check the online payment")

	def test_a_refunded_bill_can_be_cancelled(self):
		invoice = self.paid_online_bill()

		with patch(REPORTED, return_value=({REFERENCE: 0.0}, set())):
			out = cancel_order(invoice, "guest left")

		self.assertIsNone(out)
		self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "docstatus"), 2)

	def stale(self, invoice):
		"""Whether the automatic cancel of unpaid orders would pick the bill up."""
		kot = frappe.get_doc({
			"doctype": "URY KOT", "invoice": invoice, "type": "New Order", "naming_series": "KOT-.YYYY.-",
			"date": frappe.utils.today(),
		})
		kot.flags.ignore_mandatory = True
		kot.flags.ignore_validate = True
		kot.insert(ignore_permissions=True)
		frappe.db.set_value("URY KOT", kot.name, {
			"docstatus": 1, "order_status": fire_gate.HELD_STATUS,
			"creation": frappe.utils.add_to_date(frappe.utils.now_datetime(), hours=-1),
		}, update_modified=False)
		frappe.db.commit()
		self.addCleanup(self.delete_and_commit, "URY KOT", kot.name)
		profile = frappe.db.get_value("POS Invoice", invoice, "custom_ordering_session")
		profile = frappe.db.get_value("URY Ordering Session", profile, "ordering_profile")
		with patch(f"{fire_gate.__name__}._cancel_minutes_by_profile", return_value={profile: 1}):
			return invoice in fire_gate.stale_unpaid_invoices()

	def test_an_unpaid_bill_is_still_cancelled_automatically(self):
		self.assertTrue(self.stale(self.bill()))

	def test_a_part_paid_bill_is_left_for_staff(self):
		invoice = self.paid_online_bill()

		with patch(REPORTED) as asked:
			self.assertFalse(self.stale(invoice))

		asked.assert_not_called()

	def test_a_bill_part_paid_by_pay_online_is_left_for_staff(self):
		invoice = self.bill()
		self.payment_request(invoice, status="Partially Paid")

		self.assertFalse(self.stale(invoice))

	def merged_with_a_printed_bill(self):
		"""Two merged tables with a printed bill and a newer unprinted one."""
		merge_tables_batch(self.table, [self.other])
		printed = self.bill(printed=True)
		newer = self.bill()
		return printed, newer

	def settle(self, invoice):
		frappe.db.set_value("POS Invoice", invoice, "invoice_printed", 1)
		doc = frappe.get_doc("POS Invoice", invoice)
		doc.flags.ignore_mandatory = True
		_fill_full_payment(doc)
		doc.submit()
		_free_tables_if_no_open_invoices(doc.restaurant_table, doc.custom_merged_tables)
		frappe.db.commit()

	def assert_merged(self, merged):
		self.assertEqual(frappe.db.get_value("URY Table", self.table, "merged_with") or "", self.other if merged else "")

	def test_cancelling_a_bill_keeps_tables_merged_for_a_printed_one(self):
		_printed, newer = self.merged_with_a_printed_bill()

		cancel_order(newer, "guest left")

		self.assert_merged(True)
		self.assertEqual(frappe.db.get_value("URY Table", self.table, "occupied"), 0)

	def test_settling_a_bill_keeps_tables_merged_for_a_printed_one(self):
		_printed, newer = self.merged_with_a_printed_bill()

		self.settle(newer)

		self.assert_merged(True)

	def test_settling_the_last_bill_separates_the_tables(self):
		printed, newer = self.merged_with_a_printed_bill()

		self.settle(newer)
		self.settle(printed)

		self.assert_merged(False)

	def test_settling_closes_an_expired_session_that_never_ordered(self):
		"""A guest browsed, left and their session expired. Were it left so, the
		page would open a new one from its link and order onto the next bill."""
		gone = self.open_real_session(table=True)[0]
		session = self.session_doc(gone).name
		frappe.db.set_value("URY Ordering Session", session, "status", "Expired")
		frappe.db.commit()

		close_invoice_sessions("ANOTHER-BILL", self.table, frappe.utils.now_datetime())

		self.assertEqual(frappe.db.get_value("URY Ordering Session", session, "status"), "Closed")
		with self.assertRaisesRegex(frappe.PermissionError, "closed"):
			get_order_status(gone)
		self.assertEqual(frappe.local.response.get("error_code"), "SESSION_CLOSED")

	def test_settling_leaves_expired_sessions_of_other_tables(self):
		raw = self.open_real_session(table=True)[0]
		session = self.session_doc(raw).name
		frappe.db.set_value("URY Ordering Session", session, "status", "Expired")
		frappe.db.commit()

		close_invoice_sessions("ANOTHER-BILL", self.other, frappe.utils.now_datetime())

		self.assertEqual(frappe.db.get_value("URY Ordering Session", session, "status"), "Expired")
