"""T-SM11: the URY KOT Reprint format shows the CHANGED banner of a mode change."""

import json
import os
from unittest import TestCase

import frappe

from ury.ury.api import ury_kot_reprint as kr

FORMAT = os.path.join(os.path.dirname(__file__), "ury_kot_reprint.json")


def _invoice(**extra):
	doc = frappe.get_doc({
		"doctype": "POS Invoice", "name": "POS-INV-1", "customer_name": "Walk In",
		"custom_ury_order_number": "C-12", "restaurant_table": None,
		"items": [{"doctype": "POS Invoice Item", "item_code": "TEA", "item_name": "Tea", "qty": 2}],
	})
	doc.name = "POS-INV-1"
	for key, value in extra.items():
		setattr(doc, key, value)
	return doc


class TestKotReprintBanner(TestCase):
	def _render(self, doc):
		html = json.load(open(FORMAT))["html"]
		return frappe.render_template(html, {"doc": doc})

	def test_changed_banner_printed(self):
		doc = kr._build_reprint_doc(_invoice(kot_banner="CHANGED"), _invoice().items)
		out = self._render(doc)
		self.assertIn('data-kot-banner="CHANGED"', out)
		self.assertIn("#C-12", out)
		self.assertIn("Tea", out)

	def test_no_banner_without_change(self):
		doc = kr._build_reprint_doc(_invoice(), _invoice().items)
		self.assertNotIn("kot-banner\"", self._render(doc).split("</style>")[1])
