# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# See license.txt

"""Staff service-mode change (T-SM11)."""

from unittest.mock import patch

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


	def test_consolidated_invoice_refused(self):
		doc = frappe._dict(docstatus=1, status="Consolidated", consolidated_invoice="SINV-1", pos_profile=None)
		with patch.object(frappe, "get_doc", return_value=doc), patch.object(frappe, "has_permission", return_value=True):
			self._assert_code("SM_MODE_LOCKED", csm.change_service_mode, "POS-X", "COUNTER", reason="moved")

	def test_submitted_invoice_reissued(self):
		calls = []

		class Doc(frappe._dict):
			def is_new(self):
				return True

			def insert(self):
				calls.append("insert")
				self.name, self.grand_total = "POS-NEW", 10

			def add_comment(self, *a):
				calls.append(a[1])

		new = Doc(order_type="Dine In", restaurant_table="T1", custom_service_mode="TABLE", pos_profile=None)
		old = frappe._dict(docstatus=1, status="Paid", restaurant_table="T1", custom_service_mode="TABLE")
		with patch.object(frappe, "get_doc", return_value=old), \
			patch.object(frappe, "has_permission", return_value=True), \
			patch.object(csm, "reissue", return_value=("POS-RET-1", new)), \
			patch("ury.ury.api.self_ordering_modes.stamp_invoice"), \
			patch("ury.ury.api.self_ordering_modes.service_mode_to_order_type", return_value={"order_type": "Take Away"}), \
			patch.object(csm, "_reprint_changed", return_value="ok"):
			out = csm.change_service_mode("POS-OLD", "COUNTER", reason="moved to counter")
		self.assertEqual(out["credit_note"], "POS-RET-1")
		self.assertEqual(out["invoice"], "POS-NEW")
		self.assertEqual(out["service_mode"], "COUNTER")
		self.assertIn("insert", calls)
		self.assertIn("POS-RET-1", calls[-1])
