"""Tests for collect_order. Database access is mocked."""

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
			patch(f"{MODULE}.frappe.get_doc", return_value=_Bill(docstatus=0, grand_total=0.0, payments=[])),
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


class _Bill(frappe._dict):
	def precision(self, _field):
		return 2


class TestCollectWithoutCode(unittest.TestCase):
	"""An order of a profile that does not ask for codes."""

	def _patch(self, state="called", fields=None, asks=False, **bill):
		doc = _Bill({"name": "INV-1", "docstatus": 0, "custom_service_mode": "PICKUP", "currency": "AED", "grand_total": 40.0,
			"payments": [frappe._dict(reference_no="PAY-1", amount=40.0)], "custom_mode_fields": json.dumps(fields or {}), **bill})
		self.db = MagicMock()
		self.db.get_value.return_value = doc.custom_mode_fields
		for p in (
			patch(f"{MODULE}.frappe.db", self.db),
			patch(f"{MODULE}.frappe.get_doc", return_value=doc),
			patch(f"{MODULE}.frappe.get_meta", return_value=_Meta(("custom_mode_fields",))),
			patch(f"{MODULE}.frappe.has_permission", return_value=True),
			patch(f"{MODULE}.fmt_money", side_effect=lambda amount, currency: f"{currency} {amount:.2f}"),
			patch(f"{MODULE}._current_state", return_value=state),
			patch(f"{MODULE}._log_mismatch"),
			patch(f"{MODULE}.collection_code_required", return_value=asks),
			patch(f"{MODULE}.fire_gate.invoice_mode", return_value="COUNTER"),
			patch("ury.ury.utils.online_payments.frappe.get_hooks", return_value=[]),
		):
			p.start()
			self.addCleanup(p.stop)

	def _refused(self, text, *args):
		with self.assertRaises(frappe.ValidationError) as refused:
			mod.collect_order("INV-1", *args)
		self.assertIn(text, str(refused.exception))
		self.db.set_value.assert_not_called()

	def _state_written(self):
		return json.loads(self.db.set_value.call_args[0][3])["fulfilment_state"]

	def test_paid_order_is_collected(self):
		self._patch()
		self.assertEqual(mod.collect_without_code("INV-1"), {"ready": True, "to_pay": 0.0})
		mod.collect_order("INV-1")
		self.assertEqual(self._state_written(), "collected")

	def test_mode_comes_from_the_order_when_the_bill_has_none(self):
		self._patch(custom_service_mode=None)
		mod.collect_order("INV-1")
		self.assertEqual(self._state_written(), "collected")

	def test_refused_when_the_profile_asks_for_a_code(self):
		self._patch(asks=True)
		self.assertFalse(mod.collect_without_code("INV-1")["ready"])
		self._refused("no collection code")

	def test_a_code_on_the_order_is_still_asked_for(self):
		self._patch(fields={"collection_code": "0427"})
		self.assertFalse(mod.collect_without_code("INV-1")["ready"])
		self._refused("Wrong collection code")

	def test_only_counter_and_pickup(self):
		for mode in ("TABLE", "DELIVERY"):
			with self.subTest(mode):
				self._patch(custom_service_mode=mode)
				self.assertFalse(mod.collect_without_code("INV-1")["ready"])
				self._refused("no collection code")

	def test_kitchen_must_be_done(self):
		for state in ("placed", "accepted", "preparing"):
			with self.subTest(state):
				self._patch(state=state)
				self.assertFalse(mod.collect_without_code("INV-1")["ready"])
				self._refused("kitchen has not finished")

	def test_not_twice(self):
		for state in ("collected", "no_show", "closed", "cancelled"):
			with self.subTest(state):
				self._patch(state=state)
				self.assertFalse(mod.collect_without_code("INV-1")["ready"])
				self._refused("already handed over")

	def test_money_left_is_refused_with_the_amount(self):
		for payments, left in (([], 40.0), ([frappe._dict(reference_no="PAY-1", amount=25.0)], 15.0),
				([frappe._dict(reference_no=None, amount=40.0)], 40.0)):
			with self.subTest(left):
				self._patch(payments=payments)
				self.assertEqual(mod.collect_without_code("INV-1"), {"ready": True, "to_pay": left})
				self._refused(f"AED {left:.2f} is still to pay")

	def test_money_left_is_refused_with_the_right_code_too(self):
		self._patch(fields={"collection_code": "0427"}, payments=[])
		self._refused("AED 40.00 is still to pay", "0427")
		self._refused("Wrong collection code", "1111")

	def test_paid_order_with_the_right_code_is_collected(self):
		self._patch(fields={"collection_code": "0427"}, asks=True)
		mod.collect_order("INV-1", "0427")
		self.assertEqual(self._state_written(), "collected")

	def test_refunded_online_payment_is_to_pay_again(self):
		self._patch()
		with patch("ury.ury.utils.online_payments.frappe.get_hooks", return_value=["app.held"]), \
			patch("ury.ury.utils.online_payments.frappe.get_attr", return_value=lambda refs: {"PAY-1": 0}):
			self._refused("AED 40.00 is still to pay")

	def test_points_count_as_paid(self):
		self._patch(payments=[], redeem_loyalty_points=1, loyalty_amount=40.0)
		mod.collect_order("INV-1")
		self.assertEqual(self._state_written(), "collected")

	def test_nothing_to_pay_on_a_bill_closed_at_the_till(self):
		self._patch(docstatus=1, payments=[frappe._dict(reference_no=None, amount=40.0)])
		self.assertEqual(mod.collect_without_code("INV-1")["to_pay"], 0.0)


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
