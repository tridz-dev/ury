# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# See license.txt

"""Service mode fields and registry mapping (T-SM1)."""

import json

import frappe
from frappe.tests import IntegrationTestCase

from ury.patches.v16_0 import seed_service_modes
from ury.ury.api import self_ordering_modes as modes
from ury.ury.api.self_ordering import UryError
from ury.ury.tests.factories import make_branch


class TestSelfOrderingModes(IntegrationTestCase):
	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		# Lane test sites are not migrated: sync the schema this module needs.
		for doctype in ("ury_service_mode", "ury_service_mode_setting", "ury_self_ordering_profile",
				"ury_ordering_session"):
			frappe.reload_doc("ury", "doctype", doctype)

	def setUp(self):
		seed_service_modes.execute()

	def tearDown(self):
		frappe.db.rollback()
		frappe.local.response.pop("error_payload", None)
		frappe.clear_cache()

	def _profile(self, rows=()):
		name = "SMP-" + frappe.generate_hash(length=8)
		doc = frappe.get_doc({
			"doctype": "URY Self Ordering Profile",
			"name": name,
			"profile_name": name,
			"branch": make_branch().name,
			"restaurant": "SM1 " + frappe.generate_hash(length=6),
			"service_modes": [{"service_mode": code, "enabled": int(on)} for code, on in rows],
		})
		doc.flags.ignore_links = True
		doc.insert(ignore_permissions=True, ignore_mandatory=True)
		return doc

	def _assert_code(self, code, fn, *args, **kwargs):
		with self.assertRaises(frappe.ValidationError) as ctx:
			fn(*args, **kwargs)
		self.assertIsInstance(ctx.exception, UryError)
		self.assertEqual(ctx.exception.code, code)

	def test_counter_maps_dine_in_pickup_in_store_maps_take_away(self):
		counter = modes.service_mode_to_order_type("COUNTER", "IN_STORE")
		self.assertEqual((counter["order_type"], counter["packaging"], counter["table_takeaway"]),
			("Dine In", "EAT_IN", 0))
		pickup = modes.service_mode_to_order_type("PICKUP", "IN_STORE")
		self.assertEqual((pickup["order_type"], pickup["packaging"], pickup["table_takeaway"]),
			("Take Away", "TAKE_AWAY", 1))
		# Session opening resolves the same mapping from the kiosk (IN_STORE).
		profile = self._profile()
		values = modes.resolve_session_mode(profile, "Kiosk", service_mode="COUNTER")
		self.assertEqual((values["order_type"], values["service_location"]), ("Dine In", "IN_STORE"))
		values = modes.resolve_session_mode(profile, "Kiosk", order_type="Take Away")
		self.assertEqual((values["service_mode"], values["order_type"], values["timing"]),
			("PICKUP", "Take Away", "ASAP"))

	def test_default_mode_by_source(self):
		profile = self._profile()
		self.assertEqual(modes.default_mode(profile, "Dine In", "QR Table"), "TABLE")
		self.assertEqual(modes.default_mode(profile, "Dine In", "Kiosk"), "COUNTER")
		self.assertEqual(modes.default_mode(profile, "Delivery", "Web"), "DELIVERY")
		self.assertIsNone(modes.default_mode(profile, "Dine In", "Web"))

	def test_unknown_disabled_and_unproven_modes_refused(self):
		profile = self._profile(rows=[("PICKUP", False)])
		self._assert_code("SM_MODE_UNKNOWN", modes.resolve_session_mode, profile, "Web", service_mode="NOPE")
		self._assert_code("SM_MODE_DISABLED", modes.resolve_session_mode, profile, "Web", service_mode="PICKUP")
		self._assert_code("SM_MODE_DISABLED", modes.resolve_session_mode, profile, "Web", service_mode="CURBSIDE")
		self._assert_code("SM_LOCATION_UNPROVEN", modes.resolve_session_mode, profile, "Web", service_mode="COUNTER")
		self._assert_code("SM_LOCATION_UNPROVEN", modes.resolve_session_mode, profile, "Kiosk",
			service_mode="DELIVERY")

	def test_required_fields_and_in_store_override(self):
		profile = self._profile()
		self._assert_code("SM_FIELD_REQUIRED", modes.resolve_session_mode, profile, "Web",
			service_mode="DELIVERY", require_fields=True)
		self.assertEqual(frappe.local.response.get("error_payload"), {"field": "address"})
		values = modes.resolve_session_mode(profile, "Web", service_mode="DELIVERY", require_fields=True,
			mode_fields=json.dumps({"address": "1 Road", "phone": "+971500000000"}), timing="SCHEDULED")
		self.assertEqual(json.loads(values["mode_fields"])["address"], "1 Road")
		# PICKUP in store: phone optional, ASAP only.
		modes.resolve_session_mode(profile, "Kiosk", service_mode="PICKUP", require_fields=True)
		self._assert_code("SM_FIELD_REQUIRED", modes.resolve_session_mode, profile, "Kiosk",
			service_mode="PICKUP", timing="SCHEDULED")
