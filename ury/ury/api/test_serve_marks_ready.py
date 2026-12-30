"""A cashier or captain who may serve a ticket also marks it ready (UB-48)."""

from unittest.mock import patch

import frappe
from frappe.tests.utils import FrappeTestCase

from ury.ury.api import ury_kot_item_execution_service as svc
from ury.ury.api.test_table_reservation_access import make_branch, make_user
from ury.ury.api.ury_kot_display import serve_kot

BRANCH = "_Test Serve Branch"
CAPTAIN = "serve-captain@example.com"


class TestServeMarksReady(FrappeTestCase):
	def setUp(self):
		make_user(CAPTAIN, "URY Captain")
		make_branch(BRANCH, [CAPTAIN])
		frappe.db.set_value("Branch", BRANCH, "company", frappe.db.get_value("Company", {}, "name"))
		kot = frappe.get_doc(
			{"doctype": "URY KOT", "name": frappe.generate_hash(), "invoice": frappe.generate_hash(),
			 "branch": BRANCH, "type": "New Order", "order_status": "Ready For Prepare", "docstatus": 1}
		)
		kot.append("kot_items", {"name": frappe.generate_hash(), "item": "Soup", "quantity": 1, "idx": 1})
		kot.db_insert()
		row = kot.kot_items[0]
		row.parent, row.parenttype, row.parentfield = kot.name, "URY KOT", "kot_items"
		row.db_insert()
		svc.seed_kot_item_executions(kot.name)
		self.kot, self.row = kot.name, row.name
		self.addCleanup(frappe.set_user, "Administrator")

	def execution(self, field):
		return frappe.db.get_value("URY KOT Item Execution", {"kot_item": self.row}, field)

	def test_captain_serving_marks_the_rows_ready_in_their_own_name(self):
		frappe.set_user(CAPTAIN)
		with patch.object(svc, "_attach_ready_posting_intent", side_effect=lambda result, actor: result) as post:
			serve_kot(self.kot)

		self.assertEqual(self.execution("state"), "READY")
		self.assertEqual(self.execution("ready_by"), CAPTAIN)
		# A captain cannot read execution rows, so the posting is authorised as the system.
		self.assertEqual(post.call_args.args[1], "Administrator")
		self.assertEqual(frappe.db.get_value("URY KOT", self.kot, "order_status"), "Served")

	def test_captain_still_cannot_mark_ready_directly(self):
		frappe.set_user(CAPTAIN)
		self.assertRaises(svc.ItemExecutionError, svc.mark_item_ready, self.row, frappe.generate_hash())
		self.assertEqual(self.execution("state"), "QUEUED")

	def test_the_trusted_path_is_not_an_http_endpoint(self):
		for method in (svc.mark_item_ready_for_serve, svc._mark_item_ready, svc._transition):
			self.assertNotIn(method, frappe.whitelisted)
