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
