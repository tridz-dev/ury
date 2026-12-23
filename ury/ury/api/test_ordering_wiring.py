"""ORD-INT wiring: the get_order_status call site (SM03), the qr_epoch init
patch (B05) and the collection-code POS Profile field (T-SM10)."""

from unittest.mock import patch

import frappe
from frappe.tests import UnitTestCase

from ury.patches.v16_0 import add_collection_code_field, init_table_qr_epoch
from ury.ury.api import self_ordering as so

HOOK = "ury.ury.api.order_state.order_status_extras"


class TestOrderStatusCallSite(UnitTestCase):
	def _session(self, invoice=None):
		return frappe._dict(name="SESS-1", status="Active", invoice=invoice, order_type="Dine In")

	def test_hook_registered(self):
		self.assertIn(HOOK, frappe.get_hooks("ury_self_ordering_order_status"))
		self.assertIn("order_status", so.CALL_SITES)

	def test_extras_merged_without_overwriting_core_keys(self):
		extras = {"state": "preparing", "lifecycle": "sm.table.v1", "order_number": "A-7",
			"eta_seconds": 300, "rounds": [], "session_status": "hijacked"}
		with patch.object(so, "_resolve_session", return_value=self._session()), \
				patch("ury.ury.api.order_state.order_status_extras", return_value=extras) as fn:
			out = so.get_order_status("tok")
		fn.assert_called_once()
		self.assertEqual(out["state"], "preparing")
		self.assertEqual(out["order_number"], "A-7")
		self.assertEqual(out["eta_seconds"], 300)
		self.assertEqual(out["session_status"], "Active")

	def test_no_invoice_gives_null_state(self):
		with patch.object(so, "_resolve_session", return_value=self._session()):
			out = so.get_order_status("tok")
		self.assertIsNone(out["state"])
		self.assertEqual(out["rounds"], [])


class TestOrderingPatches(UnitTestCase):
	def tearDown(self):
		frappe.db.rollback()

	def test_qr_epoch_patch_sets_unset_epochs_to_one(self):
		tables = frappe.get_all("URY Table", pluck="name", limit=1)
		if not tables:
			self.skipTest("no URY Table on this site")
		frappe.db.set_value("URY Table", tables[0], "qr_epoch", 0, update_modified=False)
		with patch.object(frappe, "reload_doc"):
			init_table_qr_epoch.execute()
		self.assertEqual(frappe.db.get_value("URY Table", tables[0], "qr_epoch"), 1)

	def test_qr_epoch_patch_keeps_rotated_epochs(self):
		tables = frappe.get_all("URY Table", pluck="name", limit=1)
		if not tables:
			self.skipTest("no URY Table on this site")
		frappe.db.set_value("URY Table", tables[0], "qr_epoch", 5, update_modified=False)
		with patch.object(frappe, "reload_doc"):
			init_table_qr_epoch.execute()
		self.assertEqual(frappe.db.get_value("URY Table", tables[0], "qr_epoch"), 5)

	def test_collection_code_field_installed(self):
		add_collection_code_field.execute()
		self.assertTrue(frappe.get_meta("POS Profile").has_field("custom_require_collection_code"))
		# Idempotent.
		add_collection_code_field.execute()
		self.assertEqual(frappe.db.count("Custom Field", {"dt": "POS Profile",
			"fieldname": "custom_require_collection_code"}), 1)
