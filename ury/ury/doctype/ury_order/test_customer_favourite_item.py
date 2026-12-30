"""The captain app's three favourites come from one query over recent bills (SP-11)."""

import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.ury.doctype.ury_order import ury_order


class TestCustomerFavouriteItem(unittest.TestCase):
	def run_query(self, branch):
		rows = [frappe._dict(item_name="Tea", qty=4)]
		with (
			patch.object(frappe, "has_permission", return_value=True),
			patch.object(ury_order, "getBranch", side_effect=branch),
			patch.object(ury_order, "today", return_value="2026-12-31"),
			patch.object(frappe, "get_doc") as get_doc,
			patch.object(frappe, "db", MagicMock(sql=MagicMock(return_value=rows))) as db,
		):
			self.assertEqual(ury_order.customer_favourite_item("Walk In"), rows)
		get_doc.assert_not_called()
		db.sql.assert_called_once()
		return db.sql.call_args.args

	def test_one_query_over_the_last_90_days_of_the_branch(self):
		query, values = self.run_query(lambda: "Branch 1")
		self.assertEqual(values, {"customer": "Walk In", "since": "2026-10-02", "branch": "Branch 1"})
		self.assertIn("inv.branch = %(branch)s", query)

	def test_a_user_without_a_branch(self):
		query, values = self.run_query(frappe.ValidationError)
		self.assertNotIn("branch", values)
		self.assertNotIn("%(branch)s", query)


if __name__ == "__main__":
	unittest.main()
