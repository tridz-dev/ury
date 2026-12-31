"""Who may reach the table reservation endpoints."""

import frappe
from frappe.tests.utils import FrappeTestCase

from ury.ury.api import table_reservation as tr

OWN, OTHER = "_Test Access Branch A", "_Test Access Branch B"
TABLE = "_Test Access Table"
CAPTAIN = "res-captain@example.com"
OUTSIDER = "res-outsider@example.com"


def make_user(email, *roles):
	if not frappe.db.exists("User", email):
		frappe.get_doc(
			{"doctype": "User", "email": email, "first_name": email.split("@")[0], "send_welcome_email": 0}
		).insert(ignore_permissions=True)
	doc = frappe.get_doc("User", email)
	doc.set("roles", [{"role": role} for role in roles])
	doc.save(ignore_permissions=True)


def make_branch(name, users=()):
	if not frappe.db.exists("Branch", name):
		# `user` is mandatory on a new site, and some tests want a branch with nobody on it.
		frappe.get_doc({"doctype": "Branch", "branch": name}).insert(ignore_permissions=True, ignore_mandatory=True)
	doc = frappe.get_doc("Branch", name)
	doc.set("user", [{"user": user} for user in users])
	doc.flags.ignore_mandatory = True
	doc.save(ignore_permissions=True)


class TestReservationAccess(FrappeTestCase):
	def setUp(self):
		make_user(CAPTAIN, "URY Captain")
		# Signed in, but holds no URY role (a website customer, say).
		make_user(OUTSIDER)
		make_branch(OWN, [CAPTAIN, OUTSIDER])
		make_branch(OTHER)
		for branch, table in ((OWN, TABLE), (OTHER, TABLE + " B")):
			if not frappe.db.exists("URY Table", table):
				frappe.get_doc({"doctype": "URY Table", "name": table, "table_name": table, "branch": branch}).db_insert()
		self.addCleanup(frappe.set_user, "Administrator")

	def calls(self, branch, table):
		return {
			"settings": lambda: tr.get_branch_reservation_settings(branch),
			"check": lambda: tr.check_table_reservation_for_staff(table),
			"list": lambda: tr.get_active_reservations(branch),
			"available": lambda: tr.get_available_tables_for_reservation(branch, "2099-01-01 19:00:00"),
			"create": lambda: tr.create_table_reservation(table, None, "2099-01-01 19:00:00"),
		}

	def test_captain_reads_own_branch(self):
		frappe.set_user(CAPTAIN)
		for name, call in self.calls(OWN, TABLE).items():
			if name != "create":
				with self.subTest(name):
					call()

	def test_captain_is_refused_another_branch(self):
		frappe.set_user(CAPTAIN)
		for name, call in self.calls(OTHER, TABLE + " B").items():
			with self.subTest(name):
				self.assertRaises(frappe.PermissionError, call)

	def test_user_without_a_staff_role_is_refused(self):
		frappe.set_user(OUTSIDER)
		for name, call in self.calls(OWN, TABLE).items():
			with self.subTest(name):
				self.assertRaises(frappe.PermissionError, call)

	def test_guest_cannot_reach_any_of_them(self):
		for name in (
			"get_branch_reservation_settings",
			"check_table_reservation",
			"get_completed_reservation_for_table",
			"create_table_reservation",
			"update_table_reservation",
			"update_reservation_status",
			"get_active_reservations",
			"get_available_tables_for_reservation",
		):
			with self.subTest(name):
				self.assertNotIn(getattr(tr, name), frappe.guest_methods)

	def test_internal_helpers_are_not_http_endpoints(self):
		for name in (
			"check_table_reservation",
			"get_completed_reservation_for_table",
		):
			with self.subTest(name):
				self.assertNotIn(getattr(tr, name), frappe.whitelisted)
		self.assertEqual(
			frappe.override_whitelisted_method("ury.ury.api.table_reservation.check_table_reservation"),
			"ury.ury.api.table_reservation.check_table_reservation_for_staff",
		)
