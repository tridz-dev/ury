# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# See license.txt

"""Service mode registry (T-SM16): catalogue save rules, seed, effective-state precedence."""

import frappe
from frappe.tests import IntegrationTestCase

from ury.patches.v16_0 import seed_service_modes
from ury.ury.doctype.ury_service_mode.ury_service_mode import get_effective_modes, is_mode_enabled
from ury.ury.tests.factories import make_branch


class TestServiceModeRegistry(IntegrationTestCase):
	def setUp(self):
		seed_service_modes.execute()
		self.restaurant = "SM Test " + frappe.generate_hash(length=6)

	def tearDown(self):
		frappe.db.rollback()
		frappe.clear_cache()

	def _profile(self, rows=(), brand=False):
		name = "SMP-" + frappe.generate_hash(length=8)
		doc = frappe.get_doc({
			"doctype": "URY Self Ordering Profile",
			"name": name,
			"profile_name": name,
			"branch": make_branch().name,
			"restaurant": self.restaurant,
			"is_brand_default": int(brand),
			"service_modes": [{"service_mode": code, "enabled": int(on)} for code, on in rows],
		})
		doc.flags.ignore_links = True
		doc.insert(ignore_permissions=True, ignore_mandatory=True)
		return doc

	def _mode(self, **fields):
		doc = frappe.new_doc("URY Service Mode")
		doc.update({"code": "TEST_MODE", "group": "DINING", "order_type": "Dine In", "label_key": "mode.TEST",
			"lifecycle": "sm.table.v1", "enabled": 1})
		doc.update(fields)
		return doc

	def _state(self, profile, code):
		return next(s for s in get_effective_modes(profile) if s["code"] == code)

	def test_seed_has_four_live_and_two_disabled(self):
		enabled = set(frappe.get_all("URY Service Mode", {"enabled": 1}, pluck="name"))
		self.assertTrue({"TABLE", "COUNTER", "PICKUP", "DELIVERY"} <= enabled)
		self.assertFalse({"CURBSIDE", "DRIVE_THRU"} & enabled)
		seed_service_modes.execute()  # idempotent
		self.assertEqual(frappe.db.count("URY Service Mode", {"name": "TABLE"}), 1)

	def test_dining_row_with_take_away_rejected(self):
		with self.assertRaises(frappe.ValidationError):
			self._mode(order_type="Take Away").insert(ignore_permissions=True)
		with self.assertRaises(frappe.ValidationError):
			self._mode(group="TAKEAWAY", order_type="Dine In").insert(ignore_permissions=True)

	def test_bad_enum_and_code_rejected(self):
		with self.assertRaises(frappe.ValidationError):
			self._mode(proof='["MAGIC"]').insert(ignore_permissions=True)
		with self.assertRaises(frappe.ValidationError):
			self._mode(code="x").insert(ignore_permissions=True)

	def test_unknown_lifecycle_or_ui_step_forces_disabled(self):
		doc = self._mode(lifecycle="sm.nothing.v1").insert(ignore_permissions=True)
		self.assertEqual(doc.enabled, 0)
		doc = self._mode(code="TEST_STEP", ui_step="NoSuchStep").insert(ignore_permissions=True)
		self.assertEqual(doc.enabled, 0)

	def test_no_rows_falls_back_to_catalogue(self):
		profile = self._profile()
		self.assertTrue(is_mode_enabled(profile, "TABLE"))
		self.assertFalse(is_mode_enabled(profile, "CURBSIDE"))
		self.assertEqual(self._state(profile, "TABLE")["packaging"], "EAT_IN")
		self.assertEqual(self._state(profile, "PICKUP")["packaging"], "TAKE_AWAY")

	def test_catalogue_off_wins_over_branch_on(self):
		profile = self._profile([("TABLE", 1)])
		frappe.db.set_value("URY Service Mode", "TABLE", "enabled", 0)
		frappe.clear_document_cache("URY Service Mode", "TABLE")
		state = self._state(profile, "TABLE")
		self.assertFalse(state["enabled"])
		self.assertEqual(state["reason"], "SM_MODE_DISABLED")

	def test_branch_overrides_brand(self):
		self._profile([("DELIVERY", 0), ("PICKUP", 0)], brand=True)
		branch = self._profile([("DELIVERY", 1)])
		self.assertTrue(is_mode_enabled(branch, "DELIVERY"))
		self.assertFalse(is_mode_enabled(branch, "PICKUP"))  # brand default applies
		self.assertTrue(is_mode_enabled(branch, "TABLE"))

	def test_enabling_mode_without_plugin_rejected(self):
		with self.assertRaises(frappe.ValidationError):
			self._profile([("CURBSIDE", 1)])

	def test_removed_plugin_counts_as_disabled(self):
		profile = self._profile([("TABLE", 1)])
		frappe.db.set_value("URY Service Mode", "TABLE", "lifecycle", "sm.gone.v1")
		frappe.clear_document_cache("URY Service Mode", "TABLE")
		self.assertEqual(self._state(profile, "TABLE")["reason"], "SM_MODE_NOT_IMPLEMENTED")

	def test_duplicate_rows_rejected(self):
		with self.assertRaises(frappe.ValidationError):
			self._profile([("TABLE", 1), ("TABLE", 0)])
