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
		out, inv, release = self._mark_paid(held=["K1"])
		inv.add_comment.assert_called_once_with("Info", fg.MARK_PAID_MARKER)
		self.assertEqual(out["fired"], ["K1"])
		# Only the gate opens: the bill itself is neither saved nor submitted.
		inv.save.assert_not_called()
		inv.submit.assert_not_called()
		release.assert_called_once_with("INV-1")

	def _mark_paid(self, held=(), paid=False, docstatus=0, permitted=True):
		"""Run mark_paid on a stubbed invoice; an exception carries the stubs' state in self.inv/self.release."""
		self.inv = MagicMock()
		with patch.object(frappe, "has_permission", return_value=permitted) as perm, \
			patch.object(frappe, "get_doc", return_value=self.inv), \
			patch.object(frappe.db, "commit"), \
			patch.object(frappe.db, "get_value", return_value=docstatus) as get_value, \
			patch.object(fg, "is_paid", return_value=paid), \
			patch.object(fg, "held_kots", return_value=list(held)), \
			patch.object(fg, "release", return_value=list(held)) as self.release:
			out = fg.mark_paid("INV-1")
		perm.assert_called_once_with("POS Invoice", "write", doc="INV-1")
		get_value.assert_called_once_with("POS Invoice", "INV-1", "docstatus", for_update=True)
		return out, self.inv, self.release

	def test_mark_paid_refusals(self):
		for case, error in (
			({"held": ["K1"], "permitted": False}, frappe.PermissionError),
			({"held": ["K1"], "docstatus": 2}, frappe.ValidationError),
			({"held": []}, frappe.ValidationError),
		):
			with self.subTest(case):
				self.assertRaises(error, self._mark_paid, **case)
				self.inv.add_comment.assert_not_called()
				self.release.assert_not_called()

	def test_mark_paid_twice_marks_and_fires_once(self):
		out, inv, _release = self._mark_paid(held=[], paid=True)
		inv.add_comment.assert_not_called()
		self.assertEqual(out["fired"], [])

	def test_mark_paid_is_post_only(self):
		self.assertEqual(frappe.allowed_http_methods_for_whitelisted_func[fg.mark_paid], ["POST"])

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


from frappe.tests import IntegrationTestCase


class TestFireGateRegistry(IntegrationTestCase):
	"""Real registry and a real ordering session: the gate activates with no
	``service_mode`` field, from the session's order type."""

	def setUp(self):
		if not frappe.db.count("URY Service Mode"):
			from ury.patches.v16_0 import seed_service_modes

			seed_service_modes.execute()
		self.profile = frappe.db.get_value("URY Self Ordering Profile", {}, "name")
		if not self.profile:
			self.skipTest("no URY Self Ordering Profile on this site")

	def _session(self, order_type, table=None):
		doc = frappe.get_doc(
			doctype="URY Ordering Session", ordering_profile=self.profile, source="Web",
			order_type=order_type, table=table, status="Active",
			token_hash=frappe.generate_hash(length=32),
		)
		doc.flags.ignore_links = True
		doc.insert(ignore_permissions=True, ignore_mandatory=True)
		return doc.name

	def _ticket(self, session):
		kot = _kot(invoice="FIRE-GATE-UNPAID")
		with patch.object(fg, "_session_of", return_value=session):
			mode = fg.invoice_mode(kot.invoice)
			fg.hold_kot(kot)
		return mode, kot.order_status

	def test_unpaid_pickup_held_by_registry(self):
		self.assertEqual(self._ticket(self._session("Take Away")), ("PICKUP", fg.HELD_STATUS))

	def test_unpaid_counter_held_by_registry(self):
		self.assertEqual(self._ticket(self._session("Dine In")), ("COUNTER", fg.HELD_STATUS))

	def test_table_order_fires(self):
		table = frappe.db.get_value("URY Table", {}, "name") or "T-FIRE-GATE"
		self.assertEqual(self._ticket(self._session("Dine In", table)), ("TABLE", None))
