"""Tests for ury.patches.v3_55.add_web_order_source (needs a site where the
Order Source custom field exists)."""

import unittest

import frappe

from ury.patches.v3_55 import add_web_order_source as patch_module

FIELD = "POS Invoice-custom_order_source"


class AddWebOrderSourceTest(unittest.TestCase):
	def setUp(self):
		if not frappe.db.exists("Custom Field", FIELD):
			self.skipTest("Order Source custom field not installed on this site")
		self.original = frappe.db.get_value("Custom Field", FIELD, "options")
		self.addCleanup(self._restore)

	def _restore(self):
		frappe.db.set_value("Custom Field", FIELD, "options", self.original)
		frappe.clear_cache(doctype="POS Invoice")

	def _options(self):
		return frappe.db.get_value("Custom Field", FIELD, "options").split("\n")

	def _web_invoice(self):
		invoice = frappe.new_doc("POS Invoice")
		invoice.custom_order_source = "Web"
		return invoice

	def test_adds_web_where_missing(self):
		without_web = "\n".join(o for o in self.original.split("\n") if o != "Web")
		frappe.db.set_value("Custom Field", FIELD, "options", without_web)
		frappe.clear_cache(doctype="POS Invoice")
		self.assertNotIn("Web", self._options())
		with self.assertRaises(frappe.ValidationError):
			self._web_invoice()._validate_selects()

		patch_module.execute()

		# a Web order's invoice passes the Select validation save runs
		self._web_invoice()._validate_selects()

		self.assertIn("Web", self._options())
		options = frappe.get_meta("POS Invoice", cached=False).get_field("custom_order_source").options
		self.assertIn("Web", options.split("\n"))

	def test_is_idempotent(self):
		patch_module.execute()
		first = self._options()
		patch_module.execute()
		self.assertEqual(first, self._options())
