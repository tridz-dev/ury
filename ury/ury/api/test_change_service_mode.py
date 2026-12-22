# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# See license.txt

"""Staff service-mode change (T-SM11)."""

import frappe
from frappe.tests import IntegrationTestCase

from ury.ury.api import change_service_mode as csm
from ury.ury.api.self_ordering import UryError


class TestChangeServiceMode(IntegrationTestCase):
	def tearDown(self):
		frappe.set_user("Administrator")
		frappe.local.response.pop("error_payload", None)

	def _assert_code(self, code, fn, *args, **kwargs):
		with self.assertRaises(frappe.ValidationError) as ctx:
			fn(*args, **kwargs)
		self.assertIsInstance(ctx.exception, UryError)
		self.assertEqual(ctx.exception.code, code)

	def test_change_to_delivery_refused(self):
		for current in ("TABLE", "COUNTER", "PICKUP"):
			self._assert_code("SM_MODE_LOCKED", csm.check_transition, current, "DELIVERY")
		# The endpoint refuses before it even loads the order.
		self._assert_code("SM_MODE_LOCKED", csm.change_service_mode,
			"POS-NOT-THERE", "delivery", reason="guest moved home")

	def test_allowed_pairs_both_ways(self):
		for a, b in (("TABLE", "COUNTER"), ("COUNTER", "PICKUP")):
			self.assertEqual(csm.check_transition(a, b, "IN_STORE"), b)
			self.assertEqual(csm.check_transition(b, a, "IN_STORE"), a)

	def test_table_to_pickup_and_same_mode_refused(self):
		self._assert_code("SM_MODE_LOCKED", csm.check_transition, "TABLE", "PICKUP")
		self._assert_code("SM_FIELD_REQUIRED", csm.check_transition, "COUNTER", "COUNTER")

	def test_pickup_away_refused(self):
		self._assert_code("SM_LOCATION_UNPROVEN", csm.check_transition, "PICKUP", "COUNTER", "AWAY")

	def test_reason_required(self):
		self._assert_code("SM_FIELD_REQUIRED", csm.change_service_mode, "POS-NOT-THERE", "COUNTER", reason=" ")

	def test_guest_refused(self):
		frappe.set_user("Guest")
		with self.assertRaises(frappe.PermissionError):
			csm.change_service_mode("POS-NOT-THERE", "COUNTER", reason="x")
