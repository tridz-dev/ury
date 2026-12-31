"""A site's customised permissions: a change they would drop is refused, and the patch adds the rows that are missing."""

import unittest
from unittest.mock import MagicMock, patch

import frappe
from frappe.model.document import Document

from ury.patches.v16_0 import add_loyalty_permission_rows as patch_module
from ury.ury.doctype.ury_loyalty_settings import ury_loyalty_settings as module

SETTINGS = "URY Loyalty Settings"


def field(name, level, fieldtype="Data"):
	return frappe._dict(fieldname=name, permlevel=level, fieldtype=fieldtype, label=name, is_virtual=0)


class TestRefused(unittest.TestCase):
	def save(self, before, after, readable=True):
		"""`before` is what the user sent, `after` what Frappe leaves once it has reset what they may not write."""
		doc = module.URYLoyaltySettings.__new__(module.URYLoyaltySettings)
		values = dict(before)
		meta = MagicMock(fields=[field("provider", 1), field("redemption_account", 2, "Link"), field("earn_mode", 0), field("enabled", 1, "Check")])
		object.__setattr__(doc, "get", lambda key, default=None: values.get(key, default))
		with patch.object(Document, "validate_higher_perm_levels", lambda self: values.update(after)), patch.object(
			module.URYLoyaltySettings, "meta", meta, create=True
		), patch.object(module.URYLoyaltySettings, "has_permlevel_access_to", lambda self, *a, **k: readable, create=True), patch.object(
			module.frappe, "throw", side_effect=frappe.PermissionError
		), patch.object(module, "_", str):
			doc.validate_higher_perm_levels()

	def test_a_dropped_change_is_refused(self):
		with self.assertRaises(frappe.PermissionError):
			self.save({"provider": "engine"}, {"provider": "erpnext"})
		with self.assertRaises(frappe.PermissionError):
			self.save({"redemption_account": "X"}, {"redemption_account": None}, readable=False)

	def test_an_unticked_box_of_a_field_that_cannot_be_read_is_refused(self):
		with self.assertRaises(frappe.PermissionError):
			self.save({"enabled": 0}, {"enabled": 1}, readable=False)
		self.save({"enabled": None}, {"enabled": 1}, readable=False)  # nothing sent
		self.save({"enabled": 0}, {"enabled": 0}, readable=False)

	def test_an_unchanged_or_unseen_value_is_not(self):
		self.save({"provider": "engine", "redemption_account": ""}, {"redemption_account": None})
		self.save({"provider": None}, {"provider": "erpnext"}, readable=False)


class TestPatch(unittest.TestCase):
	def run_patch(self, custom, standard):
		added = []

		def get_all(doctype, filters, fields):
			return [frappe._dict(r) for r in (custom if doctype == "Custom DocPerm" else standard)]

		def get_doc(values):
			return MagicMock(insert=lambda **k: added.append((values["role"], values["permlevel"], values.get("write", 0))))

		with patch.object(patch_module.frappe, "get_all", get_all), patch.object(
			patch_module.frappe, "get_doc", get_doc
		), patch.object(patch_module.frappe, "clear_cache"), patch.object(patch_module.frappe, "log_error") as log, patch.object(
			patch_module, "create_journal_field"
		):
			patch_module.execute()
		return added, log

	standard = [{"role": r, "permlevel": level, "read": 1, "write": int(r == "System Manager" or (r, level) == ("URY Admin", 1))}
		for r in ("System Manager", "URY Admin", "Auditor") for level in (0, 1, 2)]

	def test_the_missing_levels_are_added_to_the_roles_the_site_kept(self):
		added, log = self.run_patch([{"role": "URY Admin", "permlevel": 0}, {"role": "URY Admin", "permlevel": 2}], self.standard)
		self.assertEqual(sorted(added), [("System Manager", 1, 1), ("System Manager", 2, 1), ("URY Admin", 1, 1)])
		log.assert_called_once()

	def test_a_site_without_customised_permissions_is_left_alone(self):
		added, log = self.run_patch([], self.standard)
		self.assertEqual(added, [])
		log.assert_not_called()
