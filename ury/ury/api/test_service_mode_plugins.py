"""Service mode plug-in points (T-SM18): lifecycle registry, required_fields, template fallback."""

from contextlib import contextmanager
from unittest.mock import patch

import frappe
from frappe.tests import IntegrationTestCase

from ury.patches.v16_0 import seed_service_modes
from ury.ury.api import service_mode_plugins as plugins
from ury.ury.tests.factories import make_branch

TEST_LIFECYCLE = "sm.test_plugin.v1"
_real_get_hooks = frappe.get_hooks


def test_lifecycle():
	return {"transitions": {"placed": ["done"]}, "roles": {"done": ["URY Manager"]}}


@contextmanager
def extra_lifecycles(registrations):
	def get_hooks(hook=None, *args, **kwargs):
		value = _real_get_hooks(hook, *args, **kwargs)
		if hook == plugins.HOOK:
			value = {**(value or {}), **{k: [v] for k, v in registrations.items()}}
		return value

	with patch.object(frappe, "get_hooks", get_hooks):
		yield


class TestServiceModePlugins(IntegrationTestCase):
	def setUp(self):
		seed_service_modes.execute()
		self.restaurant = "SMP Test " + frappe.generate_hash(length=6)

	def tearDown(self):
		frappe.db.rollback()
		frappe.clear_cache()

	def _profile(self, rows=()):
		name = "SMPL-" + frappe.generate_hash(length=8)
		doc = frappe.get_doc({
			"doctype": "URY Self Ordering Profile",
			"name": name,
			"profile_name": name,
			"branch": make_branch().name,
			"restaurant": self.restaurant,
			"service_modes": [{"service_mode": code, "enabled": int(on)} for code, on in rows],
		})
		doc.flags.ignore_links = True
		doc.insert(ignore_permissions=True, ignore_mandatory=True)
		return doc

	def _plugin_mode(self):
		doc = frappe.new_doc("URY Service Mode")
		doc.update({"code": "PLUGIN_MODE", "group": "TAKEAWAY", "order_type": "Take Away",
			"label_key": "mode.PLUGIN", "lifecycle": TEST_LIFECYCLE, "enabled": 1})
		doc.insert(ignore_permissions=True)
		return doc

	# lifecycle registry

	def test_core_lifecycles_registered(self):
		self.assertTrue({"sm.table.v1", "sm.collect.v1", "sm.delivery.v1"} <= plugins.registered_lifecycles())
		self.assertTrue(plugins.can_transition("sm.collect.v1", "called", "collected"))
		self.assertFalse(plugins.can_transition("sm.collect.v1", "ready", "served"))
		self.assertFalse(plugins.can_transition("sm.table.v1", "ready", "served", roles=["Guest"]))
		self.assertTrue(plugins.can_transition("sm.table.v1", "placed", "cancelled", roles=["Guest"]))
		self.assertIsNone(plugins.get_lifecycle("sm.nope.v1"))

	def test_app_lifecycle_resolves(self):
		with extra_lifecycles({TEST_LIFECYCLE: f"{__name__}.test_lifecycle"}):
			self.assertTrue(plugins.can_transition(TEST_LIFECYCLE, "placed", "done", roles=["URY Manager"]))
			self.assertFalse(plugins.can_transition(TEST_LIFECYCLE, "placed", "done", roles=["Guest"]))

	def test_removed_plugin_treated_as_disabled(self):
		with extra_lifecycles({TEST_LIFECYCLE: f"{__name__}.test_lifecycle"}):
			self._plugin_mode()
			profile = self._profile(rows=[("PLUGIN_MODE", True)])
			state = plugins.effective_state(profile, "PLUGIN_MODE")
			self.assertTrue(state["enabled"], state)
			plugins.ensure_mode_available(profile, "PLUGIN_MODE")
		frappe.clear_cache()
		state = plugins.effective_state(profile, "PLUGIN_MODE")
		self.assertFalse(state["enabled"])
		self.assertEqual(state["reason"], "SM_MODE_NOT_IMPLEMENTED")
		with self.assertRaises(plugins.ServiceModePluginError) as ctx:
			plugins.ensure_mode_available(profile, "PLUGIN_MODE")
		self.assertEqual(ctx.exception.code, "SM_MODE_NOT_IMPLEMENTED")
		# A registration pointing at a missing function also counts as removed.
		with extra_lifecycles({TEST_LIFECYCLE: f"{__name__}.no_such_function"}):
			self.assertEqual(plugins.plugin_state("PLUGIN_MODE"), "SM_MODE_NOT_IMPLEMENTED")

	# required_fields

	def test_delivery_requires_address_and_phone(self):
		with self.assertRaises(plugins.ServiceModePluginError) as ctx:
			plugins.validate_mode_fields("DELIVERY", {"phone": "+971501234567"}, "AWAY")
		self.assertEqual((ctx.exception.code, ctx.exception.details["field"]), ("SM_FIELD_REQUIRED", "address"))
		with self.assertRaises(plugins.ServiceModePluginError) as ctx:
			plugins.validate_mode_fields("DELIVERY", {"address": "Street 1", "phone": "abc"}, "AWAY")
		self.assertEqual(ctx.exception.details["field"], "phone")
		clean = plugins.validate_mode_fields("DELIVERY", {"address": "Street 1", "phone": "+971501234567", "x": 1})
		self.assertEqual(set(clean), {"address", "phone"})

	def test_location_override_relaxes_pickup_in_store(self):
		mode = frappe.get_doc("URY Service Mode", "PICKUP")
		mode.overrides = {"IN_STORE": {"required_fields": [], "timing": ["ASAP"], "ui_step": None}}
		with self.assertRaises(plugins.ServiceModePluginError):
			plugins.validate_mode_fields(mode, {}, "AWAY")
		self.assertEqual(plugins.validate_mode_fields(mode, {}, "IN_STORE"), {})

	# notification templates

	def test_template_fallback(self):
		known = {"order.ready", "order.ready.PICKUP"}
		self.assertEqual(plugins.notification_template("order.ready", "PICKUP", known.__contains__), "order.ready.PICKUP")
		self.assertEqual(plugins.notification_template("order.ready", "COUNTER", known.__contains__), "order.ready")
		self.assertIsNone(plugins.notification_template("order.recall", "COUNTER", known.__contains__))
