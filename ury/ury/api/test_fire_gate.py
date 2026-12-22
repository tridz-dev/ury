from unittest.mock import MagicMock, patch

import frappe
from frappe.tests import UnitTestCase

from ury.ury.api import fire_gate as fg


def _kot(type_="New Order", invoice="INV-1"):
	return frappe._dict(type=type_, invoice=invoice, order_status=None)


class TestFireGate(UnitTestCase):
	def test_unpaid_counter_not_fired(self):
		kot = _kot()
		with patch.object(fg, "fire_before_paid", return_value=False), patch.object(fg, "is_paid", return_value=False):
			fg.hold_kot(kot)
		self.assertEqual(kot.order_status, fg.HELD_STATUS)

		held = fg.FireGateKOT.__new__(fg.FireGateKOT)
		held.order_status = fg.HELD_STATUS
		with patch.object(fg.URYKOT, "on_submit") as fired:
			held.on_submit()
		fired.assert_not_called()

	def test_paid_or_table_fires(self):
		for fbp, paid in ((True, False), (False, True)):
			kot = _kot()
			with patch.object(fg, "fire_before_paid", return_value=fbp), patch.object(fg, "is_paid", return_value=paid):
				fg.hold_kot(kot)
			self.assertIsNone(kot.order_status)

		live = fg.FireGateKOT.__new__(fg.FireGateKOT)
		live.order_status = fg.RELEASED_STATUS
		with patch.object(fg.URYKOT, "on_submit") as fired:
			live.on_submit()
		fired.assert_called_once()

	def test_cancel_ticket_never_held(self):
		kot = _kot("Cancelled")
		with patch.object(fg, "fire_before_paid", return_value=False), patch.object(fg, "is_paid", return_value=False):
			fg.hold_kot(kot)
		self.assertIsNone(kot.order_status)

	def test_release_fires_held(self):
		doc = MagicMock()
		with patch.object(fg, "held_kots", return_value=["K1", "K2"]), \
			patch.object(frappe.db, "set_value") as set_value, \
			patch("ury.ury.printing.kot_print_jobs.queue_kot_print") as printed, \
			patch.object(frappe, "get_doc", return_value=doc):
			self.assertEqual(fg.release("INV-1"), ["K1", "K2"])
		set_value.assert_any_call("URY KOT", "K1", "order_status", fg.RELEASED_STATUS)
		self.assertEqual(printed.call_count, 2)
		self.assertEqual(doc.kotDisplayRealtime.call_count, 2)

	def test_mark_paid_records_and_releases(self):
		inv = MagicMock(docstatus=0)
		with patch.object(frappe, "get_doc", return_value=inv), \
			patch.object(frappe, "has_permission", return_value=True), \
			patch.object(fg, "is_paid", return_value=False), \
			patch.object(fg, "release", return_value=["K1"]):
			out = fg.mark_paid("INV-1")
		inv.add_comment.assert_called_once_with("Info", fg.MARK_PAID_MARKER)
		self.assertEqual(out["fired"], ["K1"])

		with patch.object(frappe, "get_doc", return_value=inv), \
			patch.object(frappe, "has_permission", return_value=False):
			self.assertRaises(frappe.PermissionError, fg.mark_paid, "INV-1")

	def test_auto_cancel_only_stale_unpaid(self):
		with patch.object(frappe, "get_all", return_value=["A", "B", "C"]), \
			patch.object(frappe.db, "get_value", side_effect=lambda *a, **k: {"A": 0, "B": 0, "C": 1}.get(a[1] if len(a) > 1 else None)), \
			patch.object(fg, "is_paid", side_effect=lambda n: n == "B"):
			self.assertEqual(fg.stale_unpaid_invoices(), ["A"])
		with patch.object(fg, "stale_unpaid_invoices", return_value=["A"]), \
			patch("ury.ury.doctype.ury_order.ury_order.cancel_order") as cancel, \
			patch.object(frappe.db, "commit"):
			self.assertEqual(fg.auto_cancel_unpaid(), ["A"])
		cancel.assert_called_once_with("A", fg.AUTO_CANCEL_REASON)
