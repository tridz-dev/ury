"""Staff may act on service requests and kitchen tickets of their own branch only."""

from unittest.mock import patch

import frappe
from frappe.tests.utils import FrappeTestCase

from ury.ury.api import service_requests
from ury.ury.api.test_table_reservation_access import make_branch, make_user
from ury.ury.api.ury_kot_display import serve_kot

OWN, OTHER = "_Test Scope Branch A", "_Test Scope Branch B"
CAPTAIN = "scope-captain@example.com"


class TestStaffBranchChecks(FrappeTestCase):
	def setUp(self):
		make_user(CAPTAIN, "URY Captain")
		make_branch(OWN, [CAPTAIN])
		make_branch(OTHER)
		for branch, table in ((OWN, "_Test Scope Table A"), (OTHER, "_Test Scope Table B")):
			if not frappe.db.exists("URY Table", table):
				frappe.get_doc({"doctype": "URY Table", "name": table, "table_name": table, "branch": branch}).db_insert()
		self.addCleanup(frappe.set_user, "Administrator")

	def request(self, table):
		doc = frappe.get_doc(
			{"doctype": "URY Service Request", "name": frappe.generate_hash(), "table": table,
			 "request_type": "Assistance", "status": "Open"}
		)
		doc.db_insert()
		return doc.name

	def test_service_requests_of_own_branch(self):
		name = self.request("_Test Scope Table A")
		frappe.set_user(CAPTAIN)
		self.assertIn(name, [r.name for r in service_requests.list_open_service_requests(OWN)])
		self.assertEqual(service_requests.acknowledge_service_request(name)["status"], "Acknowledged")
		self.assertEqual(service_requests.resolve_service_request(name)["status"], "Resolved")

	def test_service_requests_of_another_branch_are_refused(self):
		name = self.request("_Test Scope Table B")
		frappe.set_user(CAPTAIN)
		self.assertRaises(frappe.PermissionError, service_requests.list_open_service_requests, OTHER)
		self.assertRaises(frappe.PermissionError, service_requests.acknowledge_service_request, name)
		self.assertRaises(frappe.PermissionError, service_requests.resolve_service_request, name)
		self.assertEqual(frappe.db.get_value("URY Service Request", name, "status"), "Open")

	def serve(self, branch):
		kot = frappe._dict(branch=branch, type="New Order", creation=frappe.utils.now_datetime())
		with patch("ury.ury.api.ury_kot_display.frappe.request", None), \
			patch("ury.ury.api.ury_kot_display.frappe.get_doc", return_value=kot), \
			patch("ury.ury.api.ury_kot_display.frappe.has_permission", return_value=True), \
			patch("ury.ury.api.ury_kot_display._ensure_ready_before_serve"), \
			patch("ury.ury.api.ury_kot_display.frappe.db.set_value") as set_value:
			try:
				serve_kot("KOT-X")
			finally:
				self.written = set_value.called

	def test_serving_a_ticket_of_own_branch(self):
		frappe.set_user(CAPTAIN)
		self.serve(OWN)
		self.assertTrue(self.written)

	def test_serving_a_ticket_of_another_branch_is_refused(self):
		frappe.set_user(CAPTAIN)
		self.assertRaises(frappe.PermissionError, self.serve, OTHER)
		self.assertFalse(self.written)
