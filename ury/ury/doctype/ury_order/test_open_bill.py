"""A table with a bill that is printed but not paid is not a free table.

Printing a bill clears URY Table.occupied, so the move, merge, unmerge and
cancel paths have to look at the bills themselves. Real records: each bill is
placed through self ordering.
"""

from unittest.mock import patch

import frappe

from ury.ury.api.self_ordering import close_invoice_sessions, get_order_status
from ury.ury.api.test_self_ordering_session_endpoints import SelfOrderPlacingFixtures, resolve_hooks
from ury.ury.doctype.ury_order.ury_order import (
	cancel_order,
	merge_tables_batch,
	table_transfer,
	unmerge_tables,
)

REPORTED = "ury.ury.utils.online_payments._reported"
REFERENCE = "test-app:1"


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

	def test_no_unmerge_while_a_printed_bill_is_open(self):
		merge_tables_batch(self.table, [self.other])
		self.bill(printed=True)

		with self.assertRaisesRegex(frappe.ValidationError, "Cannot unmerge"):
			unmerge_tables(self.table)

		self.assertEqual(frappe.db.get_value("URY Table", self.table, "merged_with"), self.other)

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

	def test_no_cancel_of_a_bill_paid_online(self):
		self.assert_cancel_refused(self.paid_online_bill(), "paid online")

	def test_no_cancel_while_part_of_the_payment_is_still_held(self):
		invoice = self.paid_online_bill()
		with patch(REPORTED, return_value=({REFERENCE: 10.0}, set())):
			self.assert_cancel_refused(invoice, "paid online")

	def test_no_cancel_when_the_payment_cannot_be_checked(self):
		invoice = self.paid_online_bill()
		with patch(REPORTED, return_value=({}, {REFERENCE})):
			self.assert_cancel_refused(invoice, "Could not check the online payment")

	def test_a_refunded_bill_can_be_cancelled(self):
		invoice = self.paid_online_bill()

		with patch(REPORTED, return_value=({REFERENCE: 0.0}, set())):
			cancel_order(invoice, "guest left")

		self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "docstatus"), 2)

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
