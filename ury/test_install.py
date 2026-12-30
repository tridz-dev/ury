"""A new site gets what the ordering patches create: Frappe marks an app's
patches as done on install without running them."""

from unittest.mock import patch

import frappe
from frappe.tests import IntegrationTestCase

from ury import install
from ury.patches.v16_0.seed_service_modes import SERVICE_MODES
from ury.ury.api.self_ordering_modes import POS_INVOICE_FIELDS

ORDER_SOURCE = "POS Invoice-custom_order_source"
COLLECTION_CODE = "POS Profile-custom_require_collection_code"


class TestOrderingSetup(IntegrationTestCase):
	def setUp(self):
		self.addCleanup(install.ensure_ordering_setup)

	def _remove_everything(self):
		frappe.db.delete("URY Service Mode")
		for df in POS_INVOICE_FIELDS:
			frappe.db.delete("Custom Field", {"dt": "POS Invoice", "fieldname": df["fieldname"]})
		frappe.db.delete("Custom Field", COLLECTION_CODE)
		options = frappe.db.get_value("Custom Field", ORDER_SOURCE, "options").split("\n")
		frappe.db.set_value("Custom Field", ORDER_SOURCE, "options", "\n".join(o for o in options if o != "Web"))
		frappe.clear_cache()

	def _assert_complete(self):
		self.assertEqual(
			set(frappe.get_all("URY Service Mode", pluck="name")), {spec["code"] for spec in SERVICE_MODES})
		meta = frappe.get_meta("POS Invoice", cached=False)
		for df in POS_INVOICE_FIELDS:
			self.assertTrue(meta.has_field(df["fieldname"]), df["fieldname"])
			self.assertTrue(frappe.db.has_column("POS Invoice", df["fieldname"]))
		self.assertIn("Web", meta.get_field("custom_order_source").options.split("\n"))
		self.assertTrue(frappe.get_meta("POS Profile", cached=False).has_field("custom_require_collection_code"))

	def test_after_install_creates_everything(self):
		self._remove_everything()
		# The rest of the installer is not under test; `setup` failing is
		# swallowed there, so the ordering setup must not depend on it.
		with patch.object(install, "setup", side_effect=RuntimeError), \
				patch.object(install, "set_pos_invoice_type"), \
				patch.object(install, "ensure_role_permissions"):
			install.after_install()
		self._assert_complete()

	def test_setup_keeps_a_sites_own_edits(self):
		install.ensure_ordering_setup()
		frappe.db.set_value("URY Service Mode", "PICKUP", "enabled", 0)
		self.addCleanup(frappe.db.set_value, "URY Service Mode", "PICKUP", "enabled", 1)
		install.ensure_ordering_setup()
		self.assertEqual(frappe.db.get_value("URY Service Mode", "PICKUP", "enabled"), 0)
		self._assert_complete()
