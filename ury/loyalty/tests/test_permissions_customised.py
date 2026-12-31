"""A site's customised permissions: a change they would drop is refused, and the patch adds the rows that are missing."""

import copy
import json
import unittest
from pathlib import Path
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


class TestRefusedByFrappe(unittest.TestCase):
	"""Frappe's own permission-level code over the DocType's own fields and roles, with URY Admin's level 1 row removed
	in Role Permission Manager. `stored` is the saved record; only the database is stood in for."""

	stored = {"enabled": 1, "min_redeem_points": 0, "earn_mode": "On Submit", "program_companies": [{"company": "Brand Co"}]}

	def save(self, **changes):
		with open(Path(module.__file__).with_suffix(".json")) as f:
			definition = json.load(f)
		fields = [frappe._dict(df, permlevel=df.get("permlevel", 0)) for df in definition["fields"]]
		permissions = [
			frappe._dict(row, permlevel=row.get("permlevel", 0))
			for row in definition["permissions"]
			if not (row["role"] == "URY Admin" and row.get("permlevel") == 1)
		]
		meta = frappe._dict(
			fields=fields,
			permissions=permissions,
			istable=0,
			get_high_permlevel_fields=lambda: [df for df in fields if df.permlevel > 0],
			get_table_fields=lambda: [df for df in fields if df.fieldtype == "Table"],
			get_field=lambda name: next(df for df in fields if df.fieldname == name),
		)
		doc = module.URYLoyaltySettings.__new__(module.URYLoyaltySettings)
		doc.__dict__.update(copy.deepcopy(self.stored), doctype="URY Loyalty Settings", flags=frappe._dict())
		doc.__dict__.update(changes)
		cls = module.URYLoyaltySettings
		with patch.object(cls, "meta", meta, create=True), patch.object(
			cls, "get_latest", lambda self: frappe._dict(copy.deepcopy(TestRefusedByFrappe.stored)), create=False
		), patch.object(cls, "set", lambda self, key, value: self.__dict__.__setitem__(key, value)), patch.object(
			frappe, "get_roles", return_value=["URY Admin"]
		), patch.object(frappe, "get_meta", return_value=frappe._dict(get_high_permlevel_fields=lambda: [])), patch.object(
			frappe, "session", frappe._dict(user="admin@example.com")
		), patch.object(frappe, "flags", frappe._dict()), patch.object(
			module.frappe, "throw", side_effect=frappe.PermissionError
		), patch.object(module, "_", str):
			doc.validate_higher_perm_levels()
		return doc

	def test_a_change_the_removed_row_would_drop_is_refused(self):
		for change in ({"enabled": 0}, {"enabled": "0"}, {"min_redeem_points": 50}, {"earn_mode": "On Payment"}):
			with self.subTest(change), self.assertRaises(frappe.PermissionError):
				self.save(**change)

	def test_a_form_that_was_not_sent_those_fields_still_saves(self):
		# what a save of the Desk form holds for fields it never received
		doc = self.save(enabled=None, min_redeem_points=None, earn_mode=None, program_companies=[])
		self.assertEqual((doc.enabled, doc.earn_mode), (1, "On Submit"))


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
		added, log = self.run_patch([{"role": "URY Admin", "permlevel": 0, "write": 1}, {"role": "URY Admin", "permlevel": 2}], self.standard)
		self.assertEqual(sorted(added), [("System Manager", 1, 1), ("System Manager", 2, 1), ("URY Admin", 1, 1)])
		log.assert_called_once()

	def test_a_site_without_customised_permissions_is_left_alone(self):
		added, log = self.run_patch([], self.standard)
		self.assertEqual(added, [])
		log.assert_not_called()
