"""Tests for delivery_dispatch: staff advance through sm.delivery.v1 and the provider wrapper.
The invoice is an in-memory dict; database access is mocked."""

import json
import unittest
from unittest.mock import patch

import frappe

from ury.ury.api import delivery_dispatch as mod
from ury.ury.api import order_state as sm

MODULE = "ury.ury.api.delivery_dispatch"
_real_hooks = frappe.get_hooks


def _hooks(providers):
	"""get_hooks with only the delivery provider hook replaced."""
	return lambda hook=None, *a, **k: providers if hook == mod.PROVIDER_HOOK else _real_hooks(hook, *a, **k)


class _Echo(mod.DeliveryProvider):
	code = "echo"
	label = "Echo courier"

	def on_transition(self, invoice, dispatch, target, **details):
		return {"reference": f"ECHO-{invoice}"} if target == "out_for_delivery" else {}


class TestDeriveStaffAdvance(unittest.TestCase):
	def test_early_fulfilment_wins_only_ahead_of_kitchen(self):
		self.assertEqual(sm.derive_state(sm.DELIVERY, 0, [], "accepted"), "accepted")
		self.assertEqual(sm.derive_state(sm.DELIVERY, 0, ["QUEUED"], "preparing"), "preparing")
		# Kitchen ahead of the staff mark: kitchen decides.
		self.assertEqual(sm.derive_state(sm.DELIVERY, 0, ["READY"], "accepted"), "ready")
		self.assertEqual(sm.derive_state(sm.COLLECT, 0, [], "ready"), "called")
		self.assertEqual(sm.derive_state(sm.DELIVERY, 0, ["READY"], "out_for_delivery"), "out_for_delivery")
		self.assertEqual(sm.derive_state(sm.DELIVERY, 0, [], "cancelled"), "cancelled")


class TestAdvanceDelivery(unittest.TestCase):
	def setUp(self):
		self.store = {}
		self.kitchen = []
		self.events = []
		conf = frappe._dict()
		self.conf = conf
		patches = [
			patch(f"{MODULE}.frappe.has_permission", return_value=True),
			patch(f"{MODULE}._has_field", side_effect=lambda f: f == mod.MODE_FIELDS),
			patch(f"{MODULE}._is_delivery", side_effect=lambda inv: inv != "PICKUP-1"),
			patch(f"{MODULE}._lock"),
			patch(f"{MODULE}.mode_fields", side_effect=lambda inv: json.loads(json.dumps(self.store))),
			patch(f"{MODULE}._write", side_effect=lambda inv, f: self.store.update(f)),
			patch(f"{MODULE}.current_state", side_effect=lambda inv: sm.derive_state(
				sm.DELIVERY, 0, self.kitchen, self.store.get("fulfilment_state"))),
			patch(f"{MODULE}.frappe.publish_realtime", side_effect=lambda *a, **k: self.events.append(a[1])),
			patch(f"{MODULE}.frappe.get_roles", return_value=["URY Manager"]),
			patch(f"{MODULE}.frappe.conf", conf),
		]
		for p in patches:
			p.start()
			self.addCleanup(p.stop)

	def test_walks_the_full_path_with_events(self):
		seen = []
		for step in range(6):
			kwargs = {"rider": "Ali", "rider_phone": "+971500000000"} if step == 3 else {}
			seen.append(mod.advance_delivery_order("INV-1", **kwargs)["state"])
		self.assertEqual(seen, ["accepted", "preparing", "ready", "out_for_delivery", "delivered", "closed"])
		self.assertEqual([e["state"] for e in self.events], seen)
		dispatch = self.store["dispatch"]
		self.assertEqual((dispatch["provider"], dispatch["rider"]), ("in_house", "Ali"))
		self.assertEqual([h["state"] for h in dispatch["history"]], seen)
		self.assertIsNone(mod.next_state("closed"))

	def test_rider_required_before_out_for_delivery(self):
		self.store.update(fulfilment_state="ready")
		with self.assertRaises(frappe.ValidationError):
			mod.advance_delivery_order("INV-1")
		self.assertEqual(self.store["fulfilment_state"], "ready")
		self.assertEqual(mod.advance_delivery_order("INV-1", rider="Sam")["state"], "out_for_delivery")

	def test_illegal_jump_and_late_cancel_refused(self):
		with self.assertRaises(frappe.ValidationError):
			mod.advance_delivery_order("INV-1", target="delivered")
		self.store.update(fulfilment_state="preparing")
		with self.assertRaises(frappe.ValidationError):
			mod.advance_delivery_order("INV-1", target="cancelled")

	def test_cancel_while_placed(self):
		view = mod.advance_delivery_order("INV-1", target="cancelled")
		self.assertEqual((view["state"], view["next"], view["can_cancel"]), ("cancelled", None, False))

	def test_replay_with_same_target_is_a_noop(self):
		mod.advance_delivery_order("INV-1", target="accepted")
		history = len(self.store["dispatch"]["history"])
		view = mod.advance_delivery_order("INV-1", target="accepted")
		self.assertEqual(view["state"], "accepted")
		self.assertEqual(len(self.store["dispatch"]["history"]), history)

	def test_not_a_delivery_order(self):
		with self.assertRaises(frappe.ValidationError):
			mod.advance_delivery_order("PICKUP-1")

	def test_provider_from_configuration_and_hook(self):
		self.conf["ury_delivery_provider"] = "echo"
		with patch(f"{MODULE}.frappe.get_hooks", side_effect=_hooks({"echo": [f"{__name__}._Echo"]})):
			self.store.update(fulfilment_state="ready")
			view = mod.advance_delivery_order("INV-1")
			self.assertEqual(view["provider"], "echo")
			self.assertEqual(view["dispatch"]["reference"], "ECHO-INV-1")
			# The order keeps its provider even when configuration changes.
			self.conf["ury_delivery_provider"] = "in_house"
			self.assertEqual(mod.advance_delivery_order("INV-1")["provider"], "echo")

	def test_unknown_provider_refused(self):
		self.conf["ury_delivery_provider"] = "nope"
		with patch(f"{MODULE}.frappe.get_hooks", side_effect=_hooks({})), self.assertRaises(frappe.ValidationError):
			mod.advance_delivery_order("INV-1")

	def test_base_provider_is_abstract(self):
		with self.assertRaises(NotImplementedError):
			mod.DeliveryProvider().on_transition("X", {}, "accepted")
