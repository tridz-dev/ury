"""Indexes behind the queries that run on every order, poll and screen refresh."""

import frappe
from frappe.tests.utils import FrappeTestCase


def indexed_columns(doctype):
	"""Column lists of the doctype's indexes."""
	indexes = {}
	for row in frappe.db.sql(f"SHOW INDEX FROM `tab{doctype}`", as_dict=True):
		indexes.setdefault(row.Key_name, []).append(row.Column_name)
	return list(indexes.values())


class TestOrderingSessionIndexes(FrappeTestCase):
	def test_session_lookups(self):
		indexes = indexed_columns("URY Ordering Session")
		# token_hash: every guest call. invoice: the order's session. table: live session cap.
		for columns in (["token_hash"], ["invoice"], ["table", "status"]):
			self.assertIn(columns, indexes)


class TestKotIndexes(FrappeTestCase):
	def test_ticket_lookups(self):
		indexes = indexed_columns("URY KOT")
		# invoice: tracking, order list, cancel. The other: the kitchen screen.
		for columns in (["invoice"], ["branch", "order_status", "creation"]):
			self.assertIn(columns, indexes)


class TestPosOrderListIndex(FrappeTestCase):
	def test_order_lists(self):
		from ury.patches.v16_0 import add_pos_invoice_list_index

		add_pos_invoice_list_index.execute()
		add_pos_invoice_list_index.execute()

		self.assertIn(["branch", "status", "modified"], indexed_columns("POS Invoice"))
