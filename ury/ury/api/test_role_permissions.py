"""Which URY roles may do what on kitchen tickets, shipped and on customised sites."""

import frappe
from frappe.permissions import setup_custom_perms, update_permission_property
from frappe.tests.utils import FrappeTestCase

from ury.patches.v16_0 import grant_kitchen_screen_permissions, grant_manager_cancel_kot
from ury.ury.api.test_table_reservation_access import make_branch, make_user
from ury.ury.api.ury_kot_display import kot_list, require_cancel_kot_access

MANAGER = "perm-manager@example.com"
ADMIN = "perm-admin@example.com"
CHEF = "perm-chef@example.com"
STAFFLESS = "perm-nobody@example.com"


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


class TestKitchenScreenRole(FrappeTestCase):
	def setUp(self):
		make_user(CHEF, "Chef")
		make_user(STAFFLESS)
		make_branch("_Test Kitchen Branch", [CHEF, STAFFLESS])
		self.addCleanup(frappe.set_user, "Administrator")
		for doctype in ("URY KOT", "Branch"):
			self.addCleanup(frappe.clear_cache, doctype=doctype)

	def test_chef_runs_the_screen(self):
		for doctype in ("URY KOT", "URY Production Unit", "Branch", "Company"):
			with self.subTest(doctype):
				self.assertTrue(can(CHEF, "read", doctype))
		self.assertTrue(can(CHEF, "write"))
		for ptype in ("create", "submit", "cancel", "delete"):
			self.assertFalse(can(CHEF, ptype), ptype)
		self.assertFalse(can(CHEF, "write", "Branch"))

		frappe.set_user(CHEF)
		kot_list()
		require_cancel_kot_access(
			frappe.get_doc({"doctype": "URY KOT", "name": "_Test KOT", "branch": "_Test Kitchen Branch"})
		)

	def test_a_user_without_the_role_is_refused(self):
		frappe.set_user(STAFFLESS)
		self.assertRaises(frappe.PermissionError, kot_list)
		self.assertFalse(can(STAFFLESS, "write"))

	def test_patch_on_a_site_with_its_own_rows(self):
		setup_custom_perms("URY KOT")
		frappe.db.delete("Custom DocPerm", {"parent": "URY KOT", "role": "Chef"})
		frappe.clear_cache(doctype="URY KOT")
		self.assertFalse(can(CHEF, "write"))

		grant_kitchen_screen_permissions.execute()
		grant_kitchen_screen_permissions.execute()

		self.assertTrue(can(CHEF, "write"))
		self.assertEqual(frappe.db.count("Custom DocPerm", {"parent": "URY KOT", "role": "Chef"}), 1)

	def test_patch_keeps_a_row_the_site_set(self):
		setup_custom_perms("URY KOT")
		update_permission_property("URY KOT", "Chef", 0, "write", 0, validate=False)

		grant_kitchen_screen_permissions.execute()

		self.assertFalse(can(CHEF, "write"))

	def test_the_checks_name_the_role_the_permissions_name(self):
		from ury.ury.api.ury_fulfilment_posting_service import POSTING_ROLES
		from ury.ury.api.ury_kot_item_execution_service import EXECUTION_ROLES

		for roles in (EXECUTION_ROLES, POSTING_ROLES):
			self.assertIn(grant_kitchen_screen_permissions.ROLE, roles)
			# URY ships no such role, so no permission could go with it.
			self.assertNotIn("URY Chef", roles)
