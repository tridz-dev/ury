from datetime import datetime, timedelta
from unittest.mock import patch

import frappe
from frappe.tests import UnitTestCase

from ury.ury.api import order_state as sm
from ury.ury.api.order_state import COLLECT, DELIVERY, TABLE


class TestOrderState(UnitTestCase):
	def test_kot_rollup_states(self):
		self.assertIsNone(sm.kot_rollup([]))
		self.assertEqual(sm.kot_rollup(["QUEUED", "QUEUED"]), "accepted")
		self.assertEqual(sm.kot_rollup(["QUEUED", "IN_PREPARATION"]), "preparing")
		self.assertEqual(sm.kot_rollup(["QUEUED", "READY"]), "preparing")
		self.assertEqual(sm.kot_rollup(["READY", "SERVED"]), "ready")
		self.assertEqual(sm.kot_rollup(["SERVED", "SERVED"]), "served")

		self.assertEqual(sm.derive_state(TABLE, 0, []), "placed")
		self.assertEqual(sm.derive_state(TABLE, 0, ["IN_PREPARATION"]), "preparing")
		self.assertEqual(sm.derive_state(TABLE, 0, ["READY"]), "ready")
		self.assertEqual(sm.derive_state(TABLE, 0, ["SERVED"]), "served")
		self.assertEqual(sm.derive_state(TABLE, 1, ["SERVED"]), "closed")
		# COUNTER/PICKUP are called automatically on ready.
		self.assertEqual(sm.derive_state(COLLECT, 0, ["READY"]), "called")
		self.assertEqual(sm.derive_state(COLLECT, 0, ["SERVED"]), "called")
		self.assertEqual(sm.derive_state(COLLECT, 0, ["READY"], "collected"), "collected")
		self.assertEqual(sm.derive_state(COLLECT, 0, ["READY"], "no_show"), "no_show")
		self.assertEqual(sm.derive_state(COLLECT, 0, [], "rejected"), "rejected")
		self.assertEqual(sm.derive_state(DELIVERY, 0, ["READY"]), "ready")
		self.assertEqual(sm.derive_state(DELIVERY, 0, ["READY"], "delivery_failed"), "delivery_failed")
		# A fulfilment state foreign to the lifecycle is ignored.
		self.assertEqual(sm.derive_state(TABLE, 0, ["READY"], "collected"), "ready")
		self.assertEqual(sm.derive_state(COLLECT, 2, ["QUEUED"]), "cancelled")
		self.assertEqual(sm.derive_state(COLLECT, 2, [], "refunded"), "refunded")

	def test_transitions_per_lifecycle(self):
		self.assertTrue(sm.can_transition(TABLE, "ready", "served"))
		self.assertFalse(sm.can_transition(TABLE, "ready", "called"))
		self.assertTrue(sm.can_transition(COLLECT, "called", "collected"))
		self.assertTrue(sm.can_transition(DELIVERY, "out_for_delivery", "delivery_failed"))
		self.assertTrue(sm.can_transition(COLLECT, "cancelled", "refunded"))
		self.assertFalse(sm.can_transition(COLLECT, "closed", "placed"))
		self.assertEqual(sm.lifecycle_for("PICKUP"), COLLECT)
		self.assertEqual(sm.lifecycle_for(None, "Delivery"), DELIVERY)
		self.assertEqual(sm.lifecycle_for(None, None), TABLE)

	def test_eta(self):
		now = datetime(2026, 12, 22, 12, 0, 0)
		self.assertEqual(sm.eta_seconds("placed"), sm.DEFAULT_PREP_SECONDS)
		self.assertEqual(sm.eta_seconds("preparing", now - timedelta(seconds=300), now=now), 600)
		self.assertEqual(sm.eta_seconds("preparing", now - timedelta(hours=1), now=now), 0)
		self.assertEqual(sm.eta_seconds("called"), 0)
		self.assertIsNone(sm.eta_seconds("closed"))
		self.assertIsNone(sm.eta_seconds("cancelled"))

	def test_order_status_extras_rounds(self):
		rounds = [
			{"round": 1, "kot": "K1", "order_no": "A12", "placed_at": "2026-12-22 12:00:00", "item_states": ["SERVED"], "state": "served"},
			{"round": 2, "kot": "K2", "order_no": "A12", "placed_at": "2026-12-22 12:10:00", "item_states": ["IN_PREPARATION"], "state": "preparing"},
		]
		session = frappe._dict(invoice="INV-1", service_mode="TABLE")
		with patch.object(sm, "_kot_rounds", return_value=rounds), \
			patch.object(sm, "_field", return_value=None), \
			patch.object(sm, "now_datetime", return_value=datetime(2026, 12, 22, 12, 15, 0)), \
			patch.object(frappe.db, "get_value", return_value=frappe._dict(docstatus=0)):
			out = sm.order_status_extras(session, {})
		self.assertEqual(out["state"], "preparing")
		self.assertEqual(out["order_number"], "A12")
		self.assertEqual([r["state"] for r in out["rounds"]], ["served", "preparing"])
		self.assertNotIn("item_states", out["rounds"][0])

		empty = sm.order_status_extras(frappe._dict(invoice=None, service_mode="COUNTER"))
		self.assertEqual((empty["state"], empty["lifecycle"], empty["rounds"]), (None, COLLECT, []))

	def test_fulfilment_falls_back_to_mode_fields(self):
		"""No fulfilment_state column: collect_order's state in custom_mode_fields wins (SM06)."""
		fields = {
			"fulfilment_state": None,
			"custom_mode_fields": '{"collection_code": "0427", "fulfilment_state": "collected"}',
			"custom_service_mode": "COUNTER",
			"service_mode": None,
			"custom_ury_order_number": "C-7",
		}
		rounds = [{"round": 1, "kot": "K1", "order_no": "C-7", "placed_at": None, "item_states": ["READY"], "state": "ready"}]
		with patch.object(sm, "_kot_rounds", return_value=rounds), \
			patch.object(sm, "_field", side_effect=lambda dt, name, f: fields.get(f)), \
			patch.object(frappe.db, "get_value", return_value=frappe._dict(docstatus=0)):
			self.assertEqual(sm.order_state("INV-1", COLLECT)["state"], "collected")
			out = sm.order_status_extras(frappe._dict(invoice="INV-1", service_mode=None))
		self.assertEqual((out["lifecycle"], out["state"]), (COLLECT, "collected"))
