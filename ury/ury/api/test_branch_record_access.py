"""The branch limit on reservations and service requests over the generic routes.

These go through frappe.client and the /api/resource handlers, not URY's endpoints.
"""

import json

import frappe
from frappe import client
from frappe.api import v1
from frappe.tests.utils import FrappeTestCase
from frappe.utils import add_days, now_datetime

from ury.ury.api import service_requests
from ury.ury.api import table_reservation as tr
from ury.ury.api.test_table_reservation_access import make_branch, make_user

OWN, OTHER = "_Test Route Branch A", "_Test Route Branch B"
CAPTAIN = "route-captain@example.com"
ADMIN = "route-admin@example.com"
RESERVATION, REQUEST = "URY Table Reservation", "URY Service Request"


class TestBranchRecordAccess(FrappeTestCase):
	def setUp(self):
		make_user(CAPTAIN, "URY Captain")
		make_user(ADMIN, "URY Admin")
		make_branch(OWN, [CAPTAIN])
		make_branch(OTHER)
		self.rows = {}
		for branch, table in ((OWN, "_Test Route Table A"), (OTHER, "_Test Route Table B")):
			if not frappe.db.exists("URY Table", table):
				frappe.get_doc({"doctype": "URY Table", "name": table, "table_name": table, "branch": branch}).db_insert()
			reservation = frappe.get_doc(
				{"doctype": RESERVATION, "name": frappe.generate_hash(), "branch": branch, "reserved_table": table,
				 "status": "Confirmed", "customer_phone": "000", "reserved_at": add_days(now_datetime(), 1)}
			)
			request = frappe.get_doc(
				{"doctype": REQUEST, "name": frappe.generate_hash(), "table": table,
				 "request_type": "Assistance", "status": "Open"}
			)
			reservation.db_insert()
			request.db_insert()
			self.rows[branch] = {RESERVATION: reservation.name, REQUEST: request.name}
		self.addCleanup(frappe.set_user, "Administrator")
		self.addCleanup(setattr, frappe.local, "form_dict", frappe.local.form_dict)
		frappe.local.form_dict = frappe._dict()

	def listed(self, doctype):
		names = [row[doctype] for row in self.rows.values()]
		return {row.name for row in client.get_list(doctype, filters={"name": ["in", names]}, fields=["name"])}

	def test_lists_show_own_branch_only(self):
		frappe.set_user(CAPTAIN)
		for doctype in (RESERVATION, REQUEST):
			with self.subTest(doctype):
				self.assertEqual(self.listed(doctype), {self.rows[OWN][doctype]})

	def test_url_admin_sees_every_branch(self):
		frappe.set_user(ADMIN)
		self.assertEqual(self.listed(RESERVATION), {row[RESERVATION] for row in self.rows.values()})

	def test_documents_of_own_branch(self):
		frappe.set_user(CAPTAIN)
		for doctype, field, value in ((RESERVATION, "comments", "window"), (REQUEST, "status", "Acknowledged")):
			name = self.rows[OWN][doctype]
			with self.subTest(doctype):
				self.assertEqual(client.get(doctype, name)["name"], name)
				self.assertEqual(v1.read_doc(doctype, name).name, name)
				if doctype == REQUEST:
					client.set_value(doctype, name, field, value)
					self.assertEqual(frappe.db.get_value(doctype, name, field), value)

	def test_documents_of_another_branch_are_refused(self):
		frappe.set_user(CAPTAIN)
		for doctype, values in (
			(RESERVATION, {"status": "No Show"}),
			(REQUEST, {"status": "Resolved"}),
		):
			name = self.rows[OTHER][doctype]
			own_table = "_Test Route Table A"
			with self.subTest(doctype):
				self.assertRaises(frappe.PermissionError, client.get, doctype, name)
				self.assertRaises(frappe.PermissionError, v1.read_doc, doctype, name)
				self.assertRaises(frappe.PermissionError, client.set_value, doctype, name, "status", values["status"])
				# Nor by moving it into the caller's branch in the same write.
				moved = {"branch": OWN, "reserved_table": own_table} if doctype == RESERVATION else {"table": own_table}
				self.assertRaises(frappe.PermissionError, client.set_value, doctype, name, moved)
				frappe.local.form_dict = frappe._dict(data=json.dumps(values))
				self.assertRaises(frappe.PermissionError, v1.update_doc, doctype, name)
				self.assertNotEqual(frappe.db.get_value(doctype, name, "status"), values["status"])

	def test_endpoints_refuse_another_branch(self):
		"""Each endpoint against real rows, with the branch check in place."""
		reservation, request = self.rows[OTHER][RESERVATION], self.rows[OTHER][REQUEST]
		frappe.set_user(CAPTAIN)
		for call, args in (
			(tr.update_table_reservation, (reservation,)),
			(tr.update_reservation_status, (reservation, "No Show")),
			(service_requests.list_open_service_requests, (OTHER,)),
			(service_requests.acknowledge_service_request, (request,)),
			(service_requests.resolve_service_request, (request,)),
		):
			with self.subTest(call.__name__):
				self.assertRaises(frappe.PermissionError, call, *args)
