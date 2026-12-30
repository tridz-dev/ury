"""An upgraded site keeps its self-ordering behaviour; new profiles get the defaults."""

import frappe
from frappe.tests import IntegrationTestCase
from frappe.utils import add_to_date, now_datetime

from ury.patches.v16_0 import keep_existing_self_ordering_behaviour as patch_module
from ury.patches.v16_0 import seed_service_modes
from ury.ury.api.self_ordering import purge_ordering_sessions
from ury.ury.doctype.ury_service_mode.ury_service_mode import get_effective_modes
from ury.ury.tests.factories import make_branch

PROFILE = "URY Self Ordering Profile"


class TestKeepExistingSelfOrderingBehaviour(IntegrationTestCase):
	def setUp(self):
		seed_service_modes.execute()
		self.addCleanup(frappe.clear_cache)
		self.addCleanup(frappe.db.rollback)

	def _profile(self, rows=(), **fields):
		name = "KEEP-" + frappe.generate_hash(length=8)
		doc = frappe.get_doc({
			"doctype": PROFILE, "name": name, "profile_name": name, "branch": make_branch().name,
			"restaurant": "KEEP " + frappe.generate_hash(length=6), "enabled": 1, "service_modes": list(rows), **fields,
		})
		doc.flags.ignore_links = True
		doc.insert(ignore_permissions=True, ignore_mandatory=True)
		return doc

	def _fires(self, profile):
		return {s["code"]: s["fire_before_paid"] for s in get_effective_modes(profile.name)}

	def _enabled(self, profile):
		return {s["code"]: s["enabled"] for s in get_effective_modes(profile.name)}

	def test_existing_profile_sends_orders_at_once(self):
		profile = self._profile()
		self.assertFalse(self._fires(profile)["PICKUP"])
		enabled = self._enabled(profile)

		patch_module.execute()

		fires = self._fires(profile)
		self.assertTrue(fires["PICKUP"])
		self.assertTrue(fires["COUNTER"])
		self.assertEqual(self._enabled(profile), enabled)
		doc = frappe.get_doc(PROFILE, profile.name)
		self.assertEqual(sorted(r.service_mode for r in doc.service_modes), ["COUNTER", "PICKUP"])
		self.assertEqual(sorted(r.idx for r in doc.service_modes), [1, 2])
		doc.flags.ignore_links = True
		doc.flags.ignore_mandatory = True
		doc.save(ignore_permissions=True)  # the added rows pass validation

	def test_explicit_choice_is_kept(self):
		profile = self._profile([
			{"service_mode": "PICKUP", "enabled": 1, "fire_before_paid": "No"},
			{"service_mode": "COUNTER", "enabled": 0},
		])
		patch_module.execute()
		self.assertFalse(self._fires(profile)["PICKUP"])
		self.assertTrue(self._fires(profile)["COUNTER"])
		self.assertFalse(self._enabled(profile)["COUNTER"])

	def test_profile_keeps_following_its_brand_default(self):
		brand = self._profile([
			{"service_mode": "PICKUP", "enabled": 1, "fire_before_paid": "No"},
			{"service_mode": "COUNTER", "enabled": 0},
		], is_brand_default=1)
		profile = self._profile(restaurant=brand.restaurant)
		patch_module.execute()
		self.assertFalse(self._fires(profile)["PICKUP"])
		self.assertTrue(self._fires(profile)["COUNTER"])
		self.assertFalse(self._enabled(profile)["COUNTER"])

	def test_limits_are_off_for_existing_and_on_for_new_profiles(self):
		fields = ["unpaid_order_cancel_minutes", "max_open_sessions_per_table", "session_retention_days",
			"table_join_policy", "enforce_service_modes_for_staff"]
		existing = self._profile()
		patch_module.execute()
		self.assertEqual(frappe.db.get_value(PROFILE, existing.name, fields), (0, 0, 0, "Open", 0))
		self.assertEqual(frappe.db.get_value(PROFILE, self._profile().name, fields), (60, 8, 30, "Open", 0))

	def test_running_twice_adds_nothing(self):
		profile = self._profile()
		patch_module.execute()
		patch_module.execute()
		self.assertEqual(frappe.db.count("URY Service Mode Setting", {"parent": profile.name}), 2)

	def test_old_sessions_are_deleted_only_where_retention_is_set(self):
		def closed_session(profile):
			doc = frappe.get_doc(doctype="URY Ordering Session", ordering_profile=profile.name, source="Web",
				status="Closed", token_hash=frappe.generate_hash(length=32))
			doc.insert(ignore_permissions=True, ignore_mandatory=True)
			frappe.db.set_value("URY Ordering Session", doc.name, "modified",
				add_to_date(now_datetime(), days=-10), update_modified=False)
			return doc.name

		kept = closed_session(self._profile(session_retention_days=0))
		later = closed_session(self._profile(session_retention_days=30))
		deleted = closed_session(self._profile(session_retention_days=5))
		with self.patch_commit():
			purge_ordering_sessions()
		self.assertTrue(frappe.db.exists("URY Ordering Session", kept))
		self.assertTrue(frappe.db.exists("URY Ordering Session", later))
		self.assertFalse(frappe.db.exists("URY Ordering Session", deleted))

	def patch_commit(self):
		from unittest.mock import patch

		return patch.object(frappe.db, "commit")
