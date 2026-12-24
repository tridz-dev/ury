# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# See license.txt

"""End to end: the staff POS sync_order against a real restaurant fixture
(branch, table, menu, POS profile, open shift) when the service mode for the
order is disabled for the branch. Covers the refusal, an override by the role
configured on the self-ordering profile (with the reason logged on the POS
Invoice) and an override denied to a user without that role."""

from unittest.mock import patch

import frappe

from ury.patches.v16_0 import seed_service_modes
from ury.ury.api import self_ordering_modes as modes
from ury.ury.api.self_ordering import UryError
from ury.ury.api.test_self_ordering_session_endpoints import SelfOrderPlacingFixtures
from ury.ury.doctype.ury_order.ury_order import sync_order
from ury.ury.tests.factories import make_user


class TestSyncOrderServiceMode(SelfOrderPlacingFixtures):
	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		for doctype in ("ury_service_mode", "ury_service_mode_setting", "ury_self_ordering_profile"):
			frappe.reload_doc("ury", "doctype", doctype)
		modes.ensure_pos_invoice_fields()
		seed_service_modes.execute()
		frappe.db.commit()

	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")
		self._free_table()
		# The fixture shift is found by profile; sync_order finds it by branch.
		frappe.db.set_value("POS Opening Entry",
			{"pos_profile": self.a["pos_profile"], "status": "Open", "docstatus": 1},
			"branch", self.a["branch"], update_modified=False)
		for target in ("kot_execute", "publish_table_occupancy"):
			if hasattr(__import__("ury.ury.doctype.ury_order.ury_order", fromlist=[target]), target):
				p = patch(f"ury.ury.doctype.ury_order.ury_order.{target}")
				p.start()
				self.addCleanup(p.stop)

	def tearDown(self):
		frappe.db.rollback()
		frappe.set_user("Administrator")
		frappe.local.response.pop("error_payload", None)
		frappe.clear_cache()
		super().tearDown()

	def _free_table(self):
		"""No draft order left on the fixture table by an earlier test."""
		frappe.db.set_value("POS Invoice", {"restaurant_table": self.a["table"], "docstatus": 0},
			"restaurant_table", None, update_modified=False)

	def _set_table_mode(self, enabled, role=None, enforce=1):
		doc = frappe.get_doc("URY Self Ordering Profile", self.a["profile"])
		row = next((r for r in doc.service_modes if r.service_mode == "TABLE"), None)
		if row:
			row.enabled = int(enabled)
		else:
			doc.append("service_modes", {"service_mode": "TABLE", "enabled": int(enabled)})
		doc.staff_mode_override_role = role
		doc.enforce_service_modes_for_staff = enforce
		doc.flags.ignore_links = True
		doc.save(ignore_permissions=True)
		frappe.clear_cache()

	def _role(self):
		name = "POS Mode Override " + frappe.generate_hash(length=6)
		frappe.get_doc({"doctype": "Role", "role_name": name, "desk_access": 1}).insert(ignore_permissions=True)
		return name

	def _staff(self, *extra_roles):
		"""A real staff user on the fixture branch (URY User row). Administrator
		holds every role, so it cannot stand in for a user without the override
		role, and its branch mapping on a shared test site is not ours."""
		user = make_user(email=f"pos-mode-{frappe.generate_hash(length=6)}@example.com",
			roles=["System Manager", "URY Manager", *extra_roles])
		branch = frappe.get_doc("Branch", self.a["branch"])
		branch.append("user", {"user": user.name})
		branch.flags.ignore_mandatory = True
		branch.save(ignore_permissions=True)
		frappe.set_user(user.name)
		return user.name

	def _sync(self, reason=None):
		return sync_order(
			items=[{"item": self.a["item"], "item_name": "Dish", "qty": 1, "rate": 120}],
			cashier="Administrator", owner="Administrator",
			mode_of_payment=self.mode_of_payment, customer=self.a["customer"], no_of_pax=2,
			last_invoice=None, waiter="Administrator", pos_profile=self.a["pos_profile"],
			table=self.a["table"], invoice=None, order_type="Dine In",
			mode_override_reason=reason,
		)

	def _refusal(self, reason=None):
		with self.assertRaises(UryError) as ctx:
			self._sync(reason)
		return ctx.exception.code, dict(frappe.local.response.get("error_payload") or {})

	def test_disabled_mode_refused_with_payload(self):
		self._set_table_mode(False)
		self._staff()
		code, payload = self._refusal()
		self.assertEqual(code, "SM_MODE_DISABLED")
		self.assertEqual(payload["code"], "SM_MODE_DISABLED")
		self.assertEqual(payload["order_type"], "Dine In")
		self.assertEqual(payload["modes"], "TABLE")
		self.assertFalse(payload["can_override"])
		self.assertIsNone(payload["override_role"])
		self.assertFalse(frappe.db.exists("POS Invoice", {"restaurant_table": self.a["table"], "docstatus": 0}))

	def test_role_override_saves_order_and_logs_reason(self):
		role = self._role()
		self._set_table_mode(False, role)
		self._staff(role)
		# The configured role alone is not enough: a reason is required, and the
		# refusal tells the POS that this user may override.
		code, payload = self._refusal()
		self.assertEqual(code, "SM_MODE_DISABLED")
		self.assertTrue(payload["can_override"])
		self.assertEqual(payload["override_role"], role)
		frappe.local.response.pop("error_payload", None)

		result = self._sync(reason="regular guest, kitchen agreed")
		name = result.get("name") if isinstance(result, dict) else result.name
		self.assertTrue(name, result)
		comments = frappe.get_all("Comment", filters={"reference_doctype": "POS Invoice",
			"reference_name": name, "comment_type": "Info"}, pluck="content")
		logged = [c for c in comments if "Service mode override" in c]
		self.assertEqual(len(logged), 1, comments)
		self.assertIn("regular guest, kitchen agreed", logged[0])
		self.assertIn(role, logged[0])
		self.assertIn("TABLE", logged[0])

	def test_override_denied_without_role(self):
		role = self._role()  # configured on the profile, not held by the user
		self._set_table_mode(False, role)
		self._staff()
		code, payload = self._refusal(reason="please let me")
		self.assertEqual(code, "SM_MODE_DISABLED")
		self.assertFalse(payload["can_override"])
		self.assertTrue(payload["reason_given"])
		self.assertFalse(frappe.db.exists("POS Invoice", {"restaurant_table": self.a["table"], "docstatus": 0}))

	def test_disabled_mode_allowed_when_staff_gate_is_off(self):
		self._set_table_mode(False, enforce=0)
		self._staff()
		result = self._sync()
		self.assertTrue(result.get("name") if isinstance(result, dict) else result.name)

	def test_enabled_mode_not_gated(self):
		self._set_table_mode(True)
		self._staff()
		result = self._sync()
		self.assertTrue(result.get("name") if isinstance(result, dict) else result.name)
