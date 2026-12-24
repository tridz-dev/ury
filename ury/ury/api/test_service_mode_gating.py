# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# See license.txt

"""Every route that creates an order or changes its mode goes through the
service-mode registry check (ORDERING_GATING_AUDIT)."""

import inspect
from unittest.mock import patch

import frappe
from frappe.tests import IntegrationTestCase

from ury.patches.v16_0 import seed_service_modes
from ury.ury.api import change_service_mode as csm
from ury.ury.api import self_ordering as so
from ury.ury.api import self_ordering_modes as modes
from ury.ury.api import service_mode_plugins as plugins
from ury.ury.api.self_ordering import UryError
from ury.ury.tests.factories import make_branch


class Reached(Exception):
	"""Raised by a stub once a call got past the registry check."""


class TestServiceModeGating(IntegrationTestCase):
	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		for doctype in ("ury_service_mode", "ury_service_mode_setting", "ury_self_ordering_profile",
				"ury_ordering_session"):
			frappe.reload_doc("ury", "doctype", doctype)
		modes.ensure_pos_invoice_fields()

	def setUp(self):
		seed_service_modes.execute()
		frappe.set_user("Administrator")

	def tearDown(self):
		frappe.db.rollback()
		frappe.set_user("Administrator")
		frappe.local.response.pop("error_payload", None)
		frappe.clear_cache()

	def _profile(self, rows=(), **fields):
		name = "SMG-" + frappe.generate_hash(length=8)
		doc = frappe.get_doc({
			"doctype": "URY Self Ordering Profile",
			"name": name,
			"profile_name": name,
			"branch": make_branch().name,
			"restaurant": "SMG " + frappe.generate_hash(length=6),
			"enabled": 1,
			"enforce_service_modes_for_staff": 1,
			**fields,
			"service_modes": [{"service_mode": code, "enabled": int(on)} for code, on in rows],
		})
		doc.flags.ignore_links = True
		doc.insert(ignore_permissions=True, ignore_mandatory=True)
		return doc

	def _disable(self, profile, code):
		profile.reload()
		row = next((r for r in profile.service_modes if r.service_mode == code), None)
		if row:
			row.enabled = 0
		else:
			profile.append("service_modes", {"service_mode": code, "enabled": 0})
		profile.flags.ignore_links = True
		profile.save(ignore_permissions=True)

	def _code(self, fn, *args, **kwargs):
		try:
			fn(*args, **kwargs)
		except UryError as exc:
			return exc.code
		except plugins.ServiceModePluginError as exc:
			return exc.code
		except Reached:
			return "REACHED"
		return "OK"

	# -- add_customer_items (guest order.place) ----------------

	def _place(self, profile, session):
		place = inspect.unwrap(so.add_customer_items)

		def raise_reached(*a, **k):
			raise Reached

		with patch.object(so, "_lock_session"), \
			patch.object(so, "_resolve_session", return_value=session), \
			patch.object(so, "run_call_site"), \
			patch.object(so, "_session_menu", return_value={"items": [{"item": "X"}]}), \
			patch.object(so, "_line_options", return_value=(None, [])), \
			patch.object(so, "_check_open_web_orders"), \
			patch.object(so, "_run_resolve_hook", return_value=None), \
			patch.object(so, "_resolve_or_create_pos_invoice", side_effect=raise_reached):
			return self._code(place, "tok", [{"item": "X", "qty": 1}])

	def _session(self, profile, mode="PICKUP"):
		return frappe._dict(name="S-1", ordering_profile=profile.name, source="Web", table=None, invoice=None,
			order_type="Take Away", service_mode=mode, service_location="AWAY", timing="ASAP",
			last_idempotency_key=None)

	def test_place_after_mode_disabled_refused(self):
		profile = self._profile()
		session = self._session(profile)
		self.assertEqual(self._place(profile, session), "REACHED")  # enabled: gets to the invoice
		self._disable(profile, "PICKUP")
		self.assertEqual(self._place(profile, session), "SM_MODE_DISABLED")

	def test_place_after_plugin_removed_refused(self):
		profile = self._profile()
		with patch.object(plugins, "_registrations", return_value={}):
			self.assertEqual(self._place(profile, self._session(profile)), "SM_MODE_NOT_IMPLEMENTED")

	def test_place_legacy_session_without_mode_unchanged(self):
		profile = self._profile()
		self.assertEqual(self._place(profile, self._session(profile, mode=None)), "REACHED")

	# -- set_session_service_mode (api/v1 session.set_service_mode) ---------

	def test_set_mode_rechecks_current_session_mode(self):
		profile = self._profile()
		self._disable(profile, "PICKUP")
		doc = frappe._dict(ordering_profile=profile.name, source="Web", table=None, invoice=None,
			service_mode="PICKUP")
		real_get_doc = frappe.get_doc

		def get_doc(*args, **kwargs):
			if args and args[0] == "URY Ordering Session":
				return doc
			return real_get_doc(*args, **kwargs)

		with patch.object(so, "_lock_session", return_value="S-1"), patch.object(frappe, "get_doc", side_effect=get_doc):
			self.assertEqual(self._code(modes.set_session_service_mode, "tok", "DELIVERY"), "SM_MODE_DISABLED")

	# -- staff change_service_mode ------------------------------------------

	def _staff_change(self, profile, target, current="COUNTER", **extra):
		inv = frappe._dict(name="POS-SMG-" + frappe.generate_hash(length=6), docstatus=0, status="Draft",
			branch=profile.branch, custom_service_mode=current, custom_service_location="IN_STORE",
			order_type="Dine In", restaurant_table=extra.get("table"), pos_profile=None)
		real_get_doc = frappe.get_doc

		def get_doc(*args, **kwargs):
			if args and args[0] == "POS Invoice":
				return inv
			return real_get_doc(*args, **kwargs)

		def raise_reached(*a, **k):
			raise Reached

		with patch.object(frappe, "get_doc", side_effect=get_doc), \
			patch.object(frappe, "has_permission", return_value=True), \
			patch("ury.ury.api.self_ordering_modes.stamp_invoice", side_effect=raise_reached):
			return self._code(csm.change_service_mode, inv.name, target, reason="moved")

	def test_staff_change_into_disabled_mode_refused(self):
		profile = self._profile()
		self.assertEqual(self._staff_change(profile, "PICKUP"), "REACHED")
		self._disable(profile, "PICKUP")
		self.assertEqual(self._staff_change(profile, "PICKUP"), "SM_MODE_DISABLED")

	def test_staff_change_into_mode_without_plugin_refused(self):
		profile = self._profile()
		with patch.object(plugins, "_registrations", return_value={}):
			self.assertEqual(self._staff_change(profile, "TABLE", table="T1"), "SM_MODE_NOT_IMPLEMENTED")

	def test_staff_gate_profile_prefers_session(self):
		profile = self._profile()
		self.assertEqual(modes.staff_gate_profile(frappe._dict(name="POS-NONE", branch=profile.branch)), profile.name)
		self.assertIsNone(modes.staff_gate_profile(frappe._dict(name="POS-NONE", branch=None)))

	# -- staff POS / Captain sync_order ---------------------------------------

	def _role(self):
		name = "SMG Override " + frappe.generate_hash(length=6)
		frappe.get_doc({"doctype": "Role", "role_name": name, "desk_access": 1}).insert(ignore_permissions=True)
		return name

	def _staff(self, profile, order_type, table=None, reason=None):
		return self._code(modes.check_staff_order_mode, profile.branch, order_type, table, reason)

	def test_staff_order_in_enabled_mode_allowed(self):
		profile = self._profile()
		self.assertEqual(self._staff(profile, "Dine In", table="T1"), "OK")
		self.assertEqual(self._staff(profile, "Take Away"), "OK")
		self.assertEqual(self._staff(profile, "Delivery"), "OK")

	def test_staff_order_in_disabled_mode_refused(self):
		profile = self._profile()
		self._disable(profile, "DELIVERY")
		self.assertEqual(self._staff(profile, "Delivery"), "SM_MODE_DISABLED")
		self._disable(profile, "PICKUP")
		self.assertEqual(self._staff(profile, "Take Away"), "SM_MODE_DISABLED")

	def test_staff_not_gated_unless_opted_in(self):
		self.assertFalse(frappe.new_doc("URY Self Ordering Profile").enforce_service_modes_for_staff)
		profile = self._profile([("DELIVERY", 0)], enforce_service_modes_for_staff=0)
		self.assertEqual(self._staff(profile, "Delivery"), "OK")
		profile = self._profile([("PICKUP", 0)], enforce_service_modes_for_staff=0)
		self.assertEqual(self._staff_change(profile, "PICKUP"), "REACHED")

	def test_disabled_profile_never_gates_staff(self):
		profile = self._profile([("DELIVERY", 0), ("PICKUP", 0)], enabled=0)
		self.assertEqual(self._staff(profile, "Delivery"), "OK")
		self.assertEqual(self._staff_change(profile, "PICKUP"), "REACHED")

	def test_disabled_session_profile_never_gates_staff(self):
		profile = self._profile([("PICKUP", 0)], enabled=0)
		session = frappe.get_doc(doctype="URY Ordering Session", ordering_profile=profile.name, source="Web",
			status="Active", invoice="POS-SMG-SESSION", token_hash=frappe.generate_hash(length=32))
		session.flags.ignore_links = True
		session.insert(ignore_permissions=True, ignore_mandatory=True)
		self.assertIsNone(modes.staff_gate_profile(frappe._dict(name="POS-SMG-SESSION", branch=profile.branch)))

	def test_staff_dine_in_uses_location(self):
		profile = self._profile()
		self._disable(profile, "TABLE")
		self.assertEqual(self._staff(profile, "Dine In", table="T1"), "SM_MODE_DISABLED")
		self.assertEqual(self._staff(profile, "Dine In"), "OK")  # COUNTER still on

	def test_staff_order_without_plugin_refused(self):
		profile = self._profile()
		with patch.object(plugins, "_registrations", return_value={}):
			self.assertEqual(self._staff(profile, "Dine In", table="T1"), "SM_MODE_NOT_IMPLEMENTED")

	def test_staff_order_not_governed_passes(self):
		profile = self._profile()
		self.assertEqual(self._staff(profile, "Aggregators"), "OK")  # no registry mode maps it
		self.assertIsNone(modes.check_staff_order_mode(None, "Delivery"))  # no branch, no profile

	def test_staff_override_needs_configured_role_and_reason(self):
		profile = self._profile()
		self._disable(profile, "DELIVERY")
		role = self._role()
		frappe.get_doc("User", "Administrator").add_roles(role)
		# No role configured on the profile: no override, even with a reason.
		self.assertEqual(self._staff(profile, "Delivery", reason="phone order"), "SM_MODE_DISABLED")
		frappe.db.set_value("URY Self Ordering Profile", profile.name, "staff_mode_override_role", role)
		self.assertEqual(self._staff(profile, "Delivery"), "SM_MODE_DISABLED")  # reason required
		override = modes.check_staff_order_mode(profile.branch, "Delivery", None, " phone order ")
		self.assertEqual((override.role, override.reason, override.modes), (role, "phone order", "DELIVERY"))

	def test_staff_override_refused_without_role(self):
		profile = self._profile()
		self._disable(profile, "DELIVERY")
		role = self._role()
		frappe.db.set_value("URY Self Ordering Profile", profile.name, "staff_mode_override_role", role)
		with patch.object(frappe, "get_roles", return_value=["URY Captain"]):
			self.assertEqual(self._staff(profile, "Delivery", reason="phone order"), "SM_MODE_DISABLED")

	def test_staff_override_logged_on_invoice(self):
		invoice = frappe._dict(add_comment=lambda *a: calls.append(a))
		calls = []
		modes.log_staff_mode_override(invoice, frappe._dict(role="R", order_type="Delivery",
			modes="DELIVERY", reason="phone order"))
		self.assertEqual(calls[0][0], "Info")
		self.assertIn("phone order", calls[0][1])
		self.assertIn("Delivery", calls[0][1])

	def test_sync_order_calls_gate_for_new_and_changed_orders_only(self):
		from ury.ury.doctype.ury_order import ury_order

		src = inspect.getsource(ury_order._sync_order)
		self.assertIn("if not invoice.name or order_type_change:", src)
		self.assertIn("check_staff_order_mode(", src)
		self.assertIn("log_staff_mode_override(invoice, mode_override)", src)
		send = inspect.unwrap(ury_order.sync_order)
		self.assertIn("mode_override_reason", inspect.signature(send).parameters)
		self.assertIn("mode_override_reason=mode_override_reason", inspect.getsource(send))
