from datetime import datetime, timedelta
from unittest.mock import MagicMock, patch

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
			patch.object(sm, "_collect_item_states", return_value=["READY"]), \
			patch.object(sm, "_field", side_effect=lambda dt, name, f: fields.get(f)), \
			patch.object(frappe.db, "get_value", return_value=frappe._dict(docstatus=0)):
			self.assertEqual(sm.order_state("INV-1", COLLECT)["state"], "collected")
			out = sm.order_status_extras(frappe._dict(invoice="INV-1", service_mode=None))
		self.assertEqual((out["lifecycle"], out["state"]), (COLLECT, "collected"))


class TestCollectReady(UnitTestCase):
	"""Same cases as urysquare tests/test_ready_state.py: the till offers Collect when the guest app says "ready"."""

	def setUp(self):
		self.kots, self.left = [], {}

		def get_all(doctype, filters=None, **_kw):
			if doctype == "URY KOT":
				kinds = filters["type"][1]
				if filters["type"][0] == "in":
					return [k for k in self.kots if k.type in kinds and k.docstatus == filters["docstatus"]]
				return [k for k in self.kots if k.type not in kinds and k.docstatus != 2]
			wanted = (filters.get("parent") or filters.get("kot"))
			names = wanted[1] if isinstance(wanted, list) else [wanted]
			dishes = [(k.name, d, state) for k in self.kots if k.name in names for d, state in k.dishes.items()]
			if doctype == "URY KOT Items":
				return [frappe._dict(name=d, parent=k) for k, d, _s in dishes]
			return [frappe._dict(kot_item=d, state=s) for _k, d, s in dishes]

		db = MagicMock()
		db.get_value.return_value = frappe._dict(docstatus=0)
		for p in (
			patch.object(sm.frappe, "db", db),
			patch.object(sm.frappe, "get_all", side_effect=get_all),
			patch.object(sm, "_field", return_value=None),
			patch.object(sm, "get_reduced_quantities", side_effect=lambda _names: self.left),
			patch.object(sm, "eta_seconds", return_value=0),
		):
			p.start()
			self.addCleanup(p.stop)

	def ticket(self, status, *states, type="New Order", docstatus=1):
		n = len(self.kots)
		self.kots.append(frappe._dict(name=f"K{n}", order_status=status, type=type, docstatus=docstatus, order_no=None,
			creation="2026-12-31 12:00:00", dishes={f"K{n}-{i}": s for i, s in enumerate(states)}))

	def state(self, lifecycle=COLLECT):
		return sm.order_state("INV-1", lifecycle)["state"]

	def test_a_dish_taken_off_does_not_hold_the_order_back(self):
		self.ticket("Ready For Prepare", "READY", "QUEUED")
		self.assertEqual(self.state(), "preparing")
		self.left = {"K0-1": 1}  # one of two taken off
		self.assertEqual(self.state(), "preparing")
		self.left = {"K0-1": 0}
		self.assertEqual(self.state(), "called")

	def test_a_ticket_taken_off_completely_does_not_hold_the_order_back(self):
		self.ticket("Served", "SERVED")
		self.ticket("Awaiting Payment", "QUEUED")
		self.assertEqual(self.state(), "preparing")
		self.left = {"K1-0": 0}
		self.assertEqual(self.state(), "called")

	def test_an_order_with_every_dish_taken_off_or_no_ticket_is_not_ready(self):
		self.assertEqual(self.state(), "placed")
		self.ticket("Ready For Prepare", "QUEUED")
		self.left = {"K0-0": 0}
		self.assertEqual(self.state(), "placed")

	def test_a_held_ticket_or_one_without_dishes_is_not_ready(self):
		self.ticket("Served", "SERVED")
		self.ticket("Awaiting Payment", "READY")
		self.assertEqual(self.state(), "preparing")
		self.kots.pop()
		self.ticket("Ready For Prepare")
		self.assertEqual(self.state(), "preparing")

	def test_only_sent_order_tickets_count(self):
		self.ticket("Served", "SERVED")
		self.ticket("Ready For Prepare", "QUEUED", docstatus=0)
		for kind in ("Duplicate", "Cancelled", "Partially cancelled"):
			self.ticket("Ready For Prepare", "QUEUED", type=kind)
		self.assertEqual(self.state(), "called")

	def test_dishes_cooked_before_they_were_taken_off_count(self):
		self.ticket("Ready For Prepare", "READY")
		self.left = {"K0-0": 0}
		self.assertEqual(self.state(), "called")

	def test_table_and_delivery_orders_are_unchanged(self):
		self.ticket("Ready For Prepare", "READY", "QUEUED")
		self.left = {"K0-1": 0}
		self.assertEqual((self.state(TABLE), self.state(DELIVERY)), ("preparing", "preparing"))
