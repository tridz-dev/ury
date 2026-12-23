# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# See license.txt

"""Service-mode test matrix (T-SM13): refusal codes, proof matrix, precedence,
catalogue validation, kiosk filtering, registry mapping and state transitions."""

import json
from unittest.mock import patch

import frappe
from frappe.tests import IntegrationTestCase

from ury.patches.v16_0 import seed_service_modes
from ury.ury.api import order_state
from ury.ury.api import self_ordering_modes as modes
from ury.ury.api import service_mode_plugins as plugins
from ury.ury.api import service_mode_registry as registry
from ury.ury.api.self_ordering import UryError
from ury.ury.doctype.ury_service_mode.ury_service_mode import get_effective_modes
from ury.ury.tests.factories import make_branch

SOURCES = ("QR Table", "Table Tablet", "Kiosk", "QR Pickup", "Web")
OK = "OK"
UNPROVEN = "SM_LOCATION_UNPROVEN"
# mode -> expected outcome per source, in SOURCES order
PROOF_MATRIX = {
	"TABLE": (OK, OK, UNPROVEN, UNPROVEN, UNPROVEN),
	"COUNTER": (UNPROVEN, UNPROVEN, OK, OK, UNPROVEN),
	"PICKUP": (UNPROVEN, UNPROVEN, OK, OK, OK),
	"DELIVERY": (UNPROVEN, UNPROVEN, UNPROVEN, UNPROVEN, OK),
}
EXPECTED_LOCATION = {"QR Table": "AT_TABLE", "Table Tablet": "AT_TABLE", "Kiosk": "IN_STORE",
	"QR Pickup": "IN_STORE", "Web": "AWAY"}
MAPPING = {
	"TABLE": ("Dine In", "DINING", "EAT_IN", 0, "sm.table.v1"),
	"COUNTER": ("Dine In", "DINING", "EAT_IN", 0, "sm.collect.v1"),
	"PICKUP": ("Take Away", "TAKEAWAY", "TAKE_AWAY", 1, "sm.collect.v1"),
	"DELIVERY": ("Delivery", "TAKEAWAY", "TAKE_AWAY", 1, "sm.delivery.v1"),
}


class TestServiceModeMatrix(IntegrationTestCase):
	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		# Lane test sites are not migrated: sync the schema this module needs.
		for doctype in ("ury_service_mode", "ury_service_mode_setting", "ury_self_ordering_profile",
				"ury_ordering_session"):
			frappe.reload_doc("ury", "doctype", doctype)

	def setUp(self):
		seed_service_modes.execute()
		self.restaurant = "SMX " + frappe.generate_hash(length=6)
		patcher = patch.object(registry, "_delivery_available", return_value=True)
		patcher.start()
		self.addCleanup(patcher.stop)

	def tearDown(self):
		frappe.db.rollback()
		frappe.local.response.pop("error_payload", None)
		frappe.clear_cache()

	def _profile(self, rows=(), brand_default=False):
		name = "SMX-" + frappe.generate_hash(length=8)
		doc = frappe.get_doc({
			"doctype": "URY Self Ordering Profile",
			"name": name,
			"profile_name": name,
			"branch": make_branch().name,
			"restaurant": self.restaurant,
			"enabled": 1,
			"is_brand_default": int(brand_default),
			"service_modes": [{"service_mode": code, "enabled": int(on)} for code, on in rows],
		})
		doc.flags.ignore_links = True
		doc.insert(ignore_permissions=True, ignore_mandatory=True)
		return doc

	def _code_of(self, fn, *args, **kwargs):
		try:
			fn(*args, **kwargs)
		except UryError as exc:
			return exc.code
		except plugins.ServiceModePluginError as exc:
			return exc.code
		return OK

	def _set_catalogue(self, code, **values):
		frappe.db.set_value("URY Service Mode", code, values, update_modified=False)
		frappe.clear_document_cache("URY Service Mode", code)

	def _state(self, profile, code):
		return next(s for s in get_effective_modes(profile) if s["code"] == code)

	# -- refusal codes ---------------------------------------------------

	def test_unknown_disabled_not_implemented_on_open_and_set(self):
		profile = self._profile(rows=[("PICKUP", False)])
		self._set_catalogue("DELIVERY", lifecycle="sm.removed.v1")
		cases = {
			"NOPE": "SM_MODE_UNKNOWN",
			"PICKUP": "SM_MODE_DISABLED",
			"CURBSIDE": "SM_MODE_DISABLED",
			"DRIVE_THRU": "SM_MODE_DISABLED",
			"DELIVERY": "SM_MODE_NOT_IMPLEMENTED",
		}
		for code, expected in cases.items():
			with self.subTest(mode=code, path="open"):
				self.assertEqual(self._code_of(modes.resolve_session_mode, profile, "Web", service_mode=code),
					expected)
			with self.subTest(mode=code, path="set"):
				self.assertEqual(self._code_of(modes.resolve_session_mode, profile, "Web", service_mode=code,
					require_fields=True, mode_fields=json.dumps({"phone": "+971500000000"})), expected)
			with self.subTest(mode=code, path="hand-off"):
				self.assertEqual(self._code_of(plugins.ensure_mode_available, profile, code), expected)

	def test_curbside_deep_link_refused(self):
		profile = self._profile()
		# A deep link carries the code in any case; the catalogue row is off.
		self.assertEqual(self._code_of(modes.resolve_session_mode, profile, "Web", service_mode="curbside"),
			"SM_MODE_DISABLED")
		# A branch cannot switch it on: it has no plug-in yet.
		with self.assertRaisesRegex(frappe.ValidationError, "SM_MODE_NOT_IMPLEMENTED"):
			self._profile(rows=[("CURBSIDE", True)])
		self.assertNotIn("CURBSIDE", [m["code"] for g in registry.build_service_modes(profile)["groups"]
			for m in g["modes"]])

	def test_removed_plugin_counts_as_not_implemented(self):
		profile = self._profile()
		with patch.object(plugins, "_registrations", return_value={}):
			self.assertEqual(self._code_of(plugins.ensure_mode_available, profile, "TABLE"),
				"SM_MODE_NOT_IMPLEMENTED")

	# -- proof matrix ----------------------------------------------------

	def test_proof_matrix(self):
		profile = self._profile()
		for code, row in PROOF_MATRIX.items():
			for source, expected in zip(SOURCES, row):
				with self.subTest(mode=code, source=source):
					got = self._code_of(modes.resolve_session_mode, profile, source, service_mode=code)
					self.assertEqual(got, expected)
					if expected == OK:
						values = modes.resolve_session_mode(profile, source, service_mode=code)
						self.assertEqual(values["service_location"], EXPECTED_LOCATION[source])

	def test_in_store_proof_and_choices(self):
		profile = self._profile()
		for source in SOURCES:
			expected = source in ("Kiosk", "QR Pickup")
			self.assertEqual(modes.has_in_store_proof(source), expected, source)
			choices = [c["service_mode"] for c in modes.in_store_choices(profile, source)]
			self.assertEqual(choices, ["COUNTER", "PICKUP"] if expected else [], source)

	# -- precedence ------------------------------------------------------

	def test_precedence(self):
		self._profile(rows=[("PICKUP", False), ("DELIVERY", False)], brand_default=True)
		branch = self._profile(rows=[("DELIVERY", True)])
		# brand default row applies when the branch has none
		self.assertEqual(self._state(branch, "PICKUP")["enabled"], False)
		# branch row beats the brand default
		self.assertEqual(self._state(branch, "DELIVERY")["enabled"], True)
		# no rows anywhere: catalogue state (on)
		self.assertEqual(self._state(branch, "COUNTER")["enabled"], True)
		# catalogue off beats the branch row
		self._set_catalogue("DELIVERY", enabled=0)
		self.assertEqual((self._state(branch, "DELIVERY")["enabled"], self._state(branch, "DELIVERY")["reason"]),
			(False, "SM_MODE_DISABLED"))
		# missing plug-in beats the branch row too
		self._set_catalogue("COUNTER", lifecycle="sm.removed.v1")
		self.assertEqual(self._state(branch, "COUNTER")["reason"], "SM_MODE_NOT_IMPLEMENTED")

	# -- catalogue validation -------------------------------------------

	def test_dining_take_away_row_rejected(self):
		for group, order_type in (("DINING", "Take Away"), ("DINING", "Delivery"), ("TAKEAWAY", "Dine In")):
			with self.subTest(group=group, order_type=order_type):
				doc = frappe.get_doc({
					"doctype": "URY Service Mode", "code": "MATRIX_BAD", "group": group,
					"order_type": order_type, "lifecycle": "sm.collect.v1", "proof": '["NONE"]',
					"allowed_locations": '["AWAY"]', "timing": '["ASAP"]', "payment_allowed": '["PAY_NOW"]',
				})
				with self.assertRaises(frappe.ValidationError):
					doc.insert(ignore_permissions=True)

	# -- modes endpoint --------------------------------------------------

	def test_kiosk_has_no_delivery(self):
		profile = self._profile()
		for source in ("Kiosk", "QR Pickup"):
			codes = [m["code"] for g in registry.build_service_modes(profile, source)["groups"] for m in g["modes"]]
			self.assertEqual(sorted(codes), ["COUNTER", "PICKUP"], source)
		self.assertEqual(self._code_of(modes.resolve_session_mode, profile, "Kiosk", service_mode="DELIVERY"),
			UNPROVEN)

	# -- mapping ---------------------------------------------------------

	def test_mapping_table(self):
		for code, (order_type, group, packaging, takeaway, lifecycle) in MAPPING.items():
			with self.subTest(mode=code):
				mapped = modes.service_mode_to_order_type(code)
				self.assertEqual(
					(mapped["order_type"], mapped["group"], mapped["packaging"], mapped["table_takeaway"],
						mapped["lifecycle"]),
					(order_type, group, packaging, takeaway, lifecycle))
				self.assertEqual(order_state.lifecycle_for(code), lifecycle)
		profile = self._profile()
		self.assertEqual(modes.default_mode(profile, "Dine In", "QR Table"), "TABLE")
		self.assertEqual(modes.default_mode(profile, "Dine In", "Kiosk"), "COUNTER")
		self.assertEqual(modes.default_mode(profile, "Take Away", "QR Pickup"), "PICKUP")
		self.assertEqual(modes.default_mode(profile, "Delivery", "Web"), "DELIVERY")

	# -- transitions -----------------------------------------------------

	def test_state_transitions(self):
		staff, guest = ["URY Cashier"], ["Guest"]
		paths = {
			"sm.table.v1": ["placed", "accepted", "preparing", "ready", "served", "closed"],
			"sm.collect.v1": ["placed", "accepted", "preparing", "ready", "called", "collected", "closed"],
			"sm.delivery.v1": ["placed", "accepted", "preparing", "ready", "out_for_delivery", "delivered",
				"closed"],
		}
		for lifecycle, path in paths.items():
			for current, target in zip(path, path[1:]):
				with self.subTest(lifecycle=lifecycle, step=f"{current}->{target}"):
					self.assertTrue(plugins.can_transition(lifecycle, current, target, staff))
					self.assertFalse(plugins.can_transition(lifecycle, current, target, guest))
			self.assertTrue(plugins.can_transition(lifecycle, "placed", "cancelled", guest))
			self.assertTrue(plugins.can_transition(lifecycle, "placed", "rejected", staff))
			self.assertTrue(plugins.can_transition(lifecycle, "cancelled", "refunded", staff))
			self.assertFalse(plugins.can_transition(lifecycle, "closed", "placed", staff))
		self.assertFalse(plugins.can_transition("sm.table.v1", "ready", "called"))
		self.assertFalse(plugins.can_transition("sm.collect.v1", "ready", "served"))
		self.assertTrue(plugins.can_transition("sm.collect.v1", "called", "no_show", staff))
		self.assertTrue(plugins.can_transition("sm.delivery.v1", "out_for_delivery", "delivery_failed", staff))
		self.assertFalse(plugins.can_transition("sm.removed.v1", "placed", "accepted"))
