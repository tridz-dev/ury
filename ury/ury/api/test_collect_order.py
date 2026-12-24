"""Tests for collect_order (T-SM6). Database access is mocked."""

import json
import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.ury.api import collect_order as mod

MODULE = "ury.ury.api.collect_order"


class _Meta:
	def __init__(self, fields):
		self.fields = fields

	def has_field(self, name):
		return name in self.fields


class TestCollectOrder(unittest.TestCase):
	def _patch(self, state="called", fields=None, meta=("custom_mode_fields",)):
		fields = {"collection_code": "0427"} if fields is None else fields
		db = MagicMock()
		db.get_value.return_value = json.dumps(fields)
		self.patches = [
			patch(f"{MODULE}.frappe.db", db),
			patch(f"{MODULE}.frappe.get_meta", return_value=_Meta(meta)),
			patch(f"{MODULE}.frappe.has_permission", return_value=True),
			patch(f"{MODULE}._current_state", return_value=state),
			patch(f"{MODULE}._log_mismatch"),
		]
		mocks = [p.start() for p in self.patches]
		self.addCleanup(lambda: [p.stop() for p in self.patches])
		return db, mocks[4]

	def test_wrong_code_rejected(self):
		db, log = self._patch()
		with self.assertRaises(frappe.ValidationError):
			mod.collect_order("POS-INV-1", "1111")
		log.assert_called_once_with("POS-INV-1", "1111")
		db.set_value.assert_not_called()

	def test_right_code_collects(self):
		db, log = self._patch()
		self.assertEqual(mod.collect_order("POS-INV-1", " 0427 ")["state"], "collected")
		log.assert_not_called()
		_, _, field, value = db.set_value.call_args[0]
		self.assertEqual(field, "custom_mode_fields")
		self.assertEqual(json.loads(value), {"collection_code": "0427", "fulfilment_state": "collected"})

	def test_not_called_refused(self):
		db, _ = self._patch(state="preparing")
		with self.assertRaises(frappe.ValidationError):
			mod.collect_order("POS-INV-1", "0427")
		db.set_value.assert_not_called()

	def test_no_code_refused(self):
		self._patch(fields={})
		with self.assertRaises(frappe.ValidationError):
			mod.collect_order("POS-INV-1", "0427")

	def test_fulfilment_field_used_when_present(self):
		db, _ = self._patch(meta=("custom_mode_fields", "fulfilment_state"))
		mod.collect_order("POS-INV-1", "0427")
		self.assertIn(
			(("POS Invoice", "POS-INV-1", "fulfilment_state", "collected"), {"update_modified": False}),
			[(c.args, c.kwargs) for c in db.set_value.call_args_list])

	def test_no_show_at_shift_end(self):
		states = {"A": "called", "B": "collected", "C": "ready", "D": "preparing"}
		self._patch()
		with patch(f"{MODULE}.frappe.get_all", return_value=list(states)), \
			patch(f"{MODULE}._current_state", side_effect=states.get), \
			patch(f"{MODULE}._set_fulfilment") as setter:
			result = mod.mark_no_shows("Main POS", "2026-12-22")
		self.assertEqual(result["no_show"], ["A", "C"])
		self.assertEqual([c.args[1] for c in setter.call_args_list], ["no_show", "no_show"])


class TestNoShowHook(unittest.TestCase):
	def test_registered_on_pos_closing_submit(self):
		import ury.hooks as hooks

		self.assertIn(f"{MODULE}.mark_no_shows_on_closing", hooks.doc_events["POS Closing Entry"]["on_submit"])

	def test_closing_marks_no_shows(self):
		with patch(f"{MODULE}.self_ordering_in_use", return_value=True), \
			patch(f"{MODULE}._open_collect_invoices", return_value=["A"]) as waiting, \
			patch(f"{MODULE}._mark_no_show") as mark:
			mod.mark_no_shows_on_closing(frappe._dict(pos_profile="P1", posting_date="2026-12-22"))
		waiting.assert_called_once_with("P1", "2026-12-22")
		mark.assert_called_once_with("A")
