"""The kitchen screen and the order panel read all their tickets in a fixed number of queries."""

from unittest.mock import patch

import frappe
from frappe.tests.utils import FrappeTestCase

from ury.ury.api import ury_kot_display as display
from ury.ury.api import ury_order_kot_status as status


def make_kot(invoice, items, order_status="Ready For Prepare"):
	kot = frappe.get_doc(
		{"doctype": "URY KOT", "name": frappe.generate_hash(), "invoice": invoice, "type": "New Order",
		 "order_status": order_status, "docstatus": 1}
	)
	for idx, item in enumerate(items, 1):
		kot.append("kot_items", {"name": frappe.generate_hash(), "item": item, "quantity": idx, "idx": idx})
	kot.db_insert()
	for row in kot.kot_items:
		row.parent, row.parenttype, row.parentfield = kot.name, "URY KOT", "kot_items"
		row.db_insert()
	return kot


class TestKotBatchedReads(FrappeTestCase):
	def test_kitchen_list_matches_loading_each_ticket(self):
		invoice = frappe.generate_hash()
		names = [make_kot(invoice, ["Soup", "Rice"]).name for _ in range(3)]

		with patch.object(frappe, "get_doc") as get_doc:
			kots = display._load_kots(names)
		get_doc.assert_not_called()

		self.assertEqual([kot["name"] for kot in kots], names)
		for kot in kots:
			expected = frappe.parse_json(frappe.as_json(frappe.get_doc("URY KOT", kot["name"])))
			for key, value in expected.items():
				if key != "kot_items":
					self.assertEqual(kot.get(key), value, key)
			self.assertEqual(len(kot["kot_items"]), 2)
			for row, expected_row in zip(kot["kot_items"], expected["kot_items"]):
				for key, value in expected_row.items():
					self.assertEqual(row.get(key), value, key)

	def test_order_status_queries_do_not_grow_with_tickets(self):
		invoice = frappe.generate_hash()
		make_kot(invoice, ["Soup"])
		make_kot(invoice, ["Soup"], order_status="Served")

		real = frappe.get_all
		with patch.object(status.frappe, "get_all", side_effect=real) as get_all:
			result = status._invoice_kot_states(invoice)

		self.assertEqual(get_all.call_count, 3)
		# The same item on two tickets shows the slower one.
		self.assertEqual(result["items"], {"Soup": "QUEUED"})
		self.assertEqual(len(result["kots"]), 2)
