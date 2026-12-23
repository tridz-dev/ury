# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# See license.txt

"""GET modes (T-SM17): location filter, proof steps, overrides, groups ready for level-skipping."""

from types import SimpleNamespace
from unittest.mock import patch

import frappe
from frappe.tests import IntegrationTestCase

from ury.patches.v16_0 import seed_service_modes
from ury.ury.api import service_mode_registry as registry
from ury.ury.api.service_mode_registry import ServiceModesError, get_service_modes
from ury.ury.tests.factories import make_branch


def _codes(response):
	return [m["code"] for g in response["groups"] for m in g["modes"]]


def _mode(response, code):
	return next(m for g in response["groups"] for m in g["modes"] if m["code"] == code)


class TestServiceModeEndpoint(IntegrationTestCase):
	def setUp(self):
		seed_service_modes.execute()
		self.profile = self._profile()
		patcher = patch.object(registry, "_delivery_available", return_value=True)
		patcher.start()
		self.addCleanup(patcher.stop)

	def tearDown(self):
		frappe.db.rollback()
		frappe.clear_cache()

	def _profile(self, rows=()):
		name = "SME-" + frappe.generate_hash(length=8)
		doc = frappe.get_doc({
			"doctype": "URY Self Ordering Profile",
			"name": name,
			"profile_name": name,
			"branch": make_branch().name,
			"restaurant": "SME " + frappe.generate_hash(length=6),
			"enabled": 1,
			"service_modes": [{"service_mode": code, "enabled": int(on)} for code, on in rows],
		})
		doc.flags.ignore_links = True
		doc.insert(ignore_permissions=True, ignore_mandatory=True)
		return doc

	def _with_session(self, source, profile=None):
		fake = SimpleNamespace(source=source, ordering_profile=(profile or self.profile).name)
		with patch("ury.ury.api.self_ordering._resolve_session", return_value=fake):
			return get_service_modes(session="tok")

	def test_kiosk_context_has_no_delivery(self):
		response = self._with_session("Kiosk")
		self.assertEqual(sorted(_codes(response)), ["COUNTER", "PICKUP"])
		self.assertTrue(response["context_filtered"])
		self.assertEqual(response["location"], "IN_STORE")
		self.assertTrue(all(m["available"] for g in response["groups"] for m in g["modes"]))
		# one child per group: the client skips level 2 and asks Eat here / Take away only
		self.assertEqual([len(g["modes"]) for g in response["groups"]], [1, 1])

	def test_entrance_code_is_in_store(self):
		self.assertEqual(sorted(_codes(self._with_session("QR Pickup"))), ["COUNTER", "PICKUP"])

	def test_pickup_in_store_override(self):
		pickup = _mode(self._with_session("Kiosk"), "PICKUP")
		self.assertEqual(pickup["timing"], ["ASAP"])
		self.assertIsNone(pickup["ui_step"])
		self.assertTrue(pickup["required_fields"][0].get("optional"))

	def test_table_context_only_table(self):
		response = self._with_session("QR Table")
		self.assertEqual(_codes(response), ["TABLE"])
		self.assertTrue(_mode(response, "TABLE")["available"])

	def test_no_context_keeps_proof_modes_behind_scan(self):
		response = get_service_modes(branch=self.profile.name)
		self.assertFalse(response["context_filtered"])
		self.assertEqual([g["code"] for g in response["groups"]], ["DINING", "TAKEAWAY"])
		self.assertEqual(_codes(response), ["TABLE", "COUNTER", "PICKUP", "DELIVERY"])
		table, counter = _mode(response, "TABLE"), _mode(response, "COUNTER")
		self.assertEqual((table["available"], table["reason"], table["proof_step"]),
			(False, "SM_LOCATION_UNPROVEN", "SCAN_TABLE"))
		self.assertEqual(counter["proof_step"], "SCAN_ENTRANCE")
		self.assertTrue(_mode(response, "PICKUP")["available"])
		self.assertEqual(_mode(response, "PICKUP")["ui_step"], "PickupTimeStep")

	def test_disabled_and_unimplemented_absent(self):
		profile = self._profile([("DELIVERY", 0)])
		codes = _codes(get_service_modes(branch=profile.branch))
		self.assertNotIn("DELIVERY", codes)
		self.assertFalse({"CURBSIDE", "DRIVE_THRU"} & set(codes))

	def test_empty_group_dropped(self):
		profile = self._profile([("TABLE", 0), ("COUNTER", 0)])
		self.assertEqual([g["code"] for g in get_service_modes(branch=profile.name)["groups"]], ["TAKEAWAY"])

	def test_delivery_unavailable_keeps_row_with_reason(self):
		with patch.object(registry, "_delivery_available", return_value=False):
			delivery = _mode(get_service_modes(branch=self.profile.name), "DELIVERY")
		self.assertEqual((delivery["available"], delivery["reason"]), (False, "SM_DELIVERY_UNAVAILABLE"))

	def test_unknown_branch_not_found(self):
		with self.assertRaises(ServiceModesError) as ctx:
			get_service_modes(branch="no-such-branch-" + frappe.generate_hash(length=6))
		self.assertEqual(ctx.exception.code, "NOT_FOUND")
