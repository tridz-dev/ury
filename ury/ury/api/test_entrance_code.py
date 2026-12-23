# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# See license.txt

"""Entrance code (branch QR) gives in-store proof (T-SM2)."""

import frappe
from frappe.tests import IntegrationTestCase

from ury.patches.v16_0 import seed_service_modes
from ury.ury.api import self_ordering_modes as modes
from ury.ury.api.self_ordering import UryError
from ury.ury.tests.factories import make_branch

ENTRANCE = "QR Pickup"  # stored source of a branch QR session


class TestEntranceCode(IntegrationTestCase):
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
		name = "SM2-" + frappe.generate_hash(length=8)
		doc = frappe.get_doc({
			"doctype": "URY Self Ordering Profile",
			"name": name,
			"profile_name": name,
			"branch": make_branch().name,
			"restaurant": "SM2 " + frappe.generate_hash(length=6),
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

	def test_counter_without_proof_refused(self):
		profile = self._profile()
		self._assert_code("SM_LOCATION_UNPROVEN", modes.resolve_session_mode, profile, "Web",
			service_mode="COUNTER")
		self.assertIsNone(modes.default_mode(profile, "Dine In", "Web"))

	def test_entrance_code_proves_counter(self):
		profile = self._profile()
		for source in modes.ENTRANCE_SOURCES:
			values = modes.resolve_session_mode(profile, source, service_mode="COUNTER")
			self.assertEqual((values["order_type"], values["service_location"]), ("Dine In", "IN_STORE"))
		self.assertEqual(modes.default_mode(profile, "Dine In", ENTRANCE), "COUNTER")

	def test_pickup_location_follows_proof(self):
		profile = self._profile()
		values = modes.resolve_session_mode(profile, ENTRANCE, service_mode="PICKUP", require_fields=True)
		self.assertEqual((values["service_location"], values["timing"]), ("IN_STORE", "ASAP"))
		values = modes.resolve_session_mode(profile, "Web", service_mode="PICKUP", timing="SCHEDULED")
		self.assertEqual(values["service_location"], "AWAY")

	def test_entrance_choice_and_label(self):
		profile = self._profile()
		choices = modes.in_store_choices(profile, ENTRANCE)
		self.assertEqual([(c["service_mode"], c["order_type"], c["table_takeaway"]) for c in choices],
			[("COUNTER", "Dine In", 0), ("PICKUP", "Take Away", 1)])
		self.assertEqual(modes.in_store_choices(profile, "Web"), [])
		self.assertEqual(modes.in_store_choices(self._profile(rows=[("COUNTER", False)]), ENTRANCE)[0]["service_mode"],
			"PICKUP")
		self.assertEqual(modes.source_label(ENTRANCE), "QR Branch")
		self.assertEqual(modes.SOURCE_CODES[ENTRANCE], "ENTRANCE_CODE")
