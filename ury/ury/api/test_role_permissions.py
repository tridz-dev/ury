"""Which URY roles may do what on kitchen tickets, shipped and on customised sites."""

import frappe
from frappe.permissions import setup_custom_perms, update_permission_property
from frappe.tests.utils import FrappeTestCase

from ury.patches.v16_0 import grant_manager_cancel_kot
from ury.ury.api.test_table_reservation_access import make_user

MANAGER = "perm-manager@example.com"
ADMIN = "perm-admin@example.com"


def can(user, ptype, doctype="URY KOT"):
	return bool(frappe.has_permission(doctype, ptype, user=user))


class TestManagerCancelsTickets(FrappeTestCase):
	def setUp(self):
		make_user(MANAGER, "URY Manager")
		make_user(ADMIN, "URY Admin")
		self.addCleanup(frappe.clear_cache, doctype="URY KOT")

	def test_shipped_permissions(self):
		self.assertTrue(can(MANAGER, "cancel"))
		self.assertFalse(can(ADMIN, "cancel"))

	def test_patch_on_a_site_with_its_own_rows(self):
		setup_custom_perms("URY KOT")
		update_permission_property("URY KOT", "URY Manager", 0, "cancel", 0, validate=False)
		self.assertFalse(can(MANAGER, "cancel"))

		grant_manager_cancel_kot.execute()
		grant_manager_cancel_kot.execute()

		self.assertTrue(can(MANAGER, "cancel"))
		self.assertFalse(can(ADMIN, "cancel"))

	def test_patch_does_not_bring_back_a_removed_row(self):
		setup_custom_perms("URY KOT")
		frappe.db.delete("Custom DocPerm", {"parent": "URY KOT", "role": "URY Manager"})

		grant_manager_cancel_kot.execute()

		self.assertFalse(frappe.db.exists("Custom DocPerm", {"parent": "URY KOT", "role": "URY Manager"}))
