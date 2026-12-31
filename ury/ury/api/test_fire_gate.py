from unittest.mock import MagicMock, patch

import frappe
from frappe.tests import UnitTestCase
from frappe.utils import add_to_date, now_datetime

from ury.ury.api import fire_gate as fg
from ury.ury.tests.factories import make_branch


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

	def test_auto_cancel_cancels_stale_orders(self):
		with patch.object(fg, "stale_unpaid_invoices", return_value=["A"]), \
			patch("ury.ury.doctype.ury_order.ury_order.cancel_order") as cancel, \
			patch.object(fg, "is_paid", return_value=False), patch.object(fg, "held_kots", return_value=["K1"]), \
			patch.object(fg, "has_online_money", return_value=False), \
			patch.object(frappe.db, "get_value", return_value=0), patch.object(frappe.db, "commit"):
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
		self.addCleanup(frappe.db.rollback)
		self.profile = self._profile()

	def _profile(self, **fields):
		name = "FG-" + frappe.generate_hash(length=8)
		doc = frappe.get_doc({"doctype": "URY Self Ordering Profile", "name": name, "profile_name": name,
			"branch": make_branch().name, "enabled": 1, **fields})
		doc.insert(ignore_permissions=True, ignore_mandatory=True)
		return doc.name

	def _session(self, order_type, table=None, profile=None):
		doc = frappe.get_doc(
			doctype="URY Ordering Session", ordering_profile=profile or self.profile, source="Web",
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

	def test_profile_override_fires_at_once(self):
		profile = self._profile(service_modes=[
			{"service_mode": "PICKUP", "enabled": 1, "fire_before_paid": "Yes"}])
		self.assertEqual(self._ticket(self._session("Take Away", profile=profile)), ("PICKUP", None))

	# -- unpaid_order_cancel_minutes -----------------------------------------

	def _held_order(self, profile, minutes_ago, docstatus=0):
		"""A real invoice of a session of `profile` with a ticket held `minutes_ago`."""
		invoice = frappe.get_doc(doctype="POS Invoice", name="FG-INV-" + frappe.generate_hash(length=8),
			docstatus=docstatus, custom_ordering_session=self._session("Take Away", profile=profile))
		invoice.db_insert()
		kot = frappe.get_doc(doctype="URY KOT", name="FG-KOT-" + frappe.generate_hash(length=8),
			docstatus=1, invoice=invoice.name, type="New Order", order_status=fg.HELD_STATUS)
		kot.db_insert()
		frappe.db.set_value("URY KOT", kot.name, "creation",
			add_to_date(now_datetime(), minutes=-minutes_ago), update_modified=False)
		return invoice.name

	def test_each_profile_sets_its_own_cancel_time(self):
		short = self._profile(unpaid_order_cancel_minutes=10)
		long = self._profile(unpaid_order_cancel_minutes=45)
		due = self._held_order(short, 11)
		due_long = self._held_order(long, 46)
		not_due = self._held_order(short, 9)
		not_due_long = self._held_order(long, 30)
		submitted = self._held_order(short, 60, docstatus=1)
		paid = self._held_order(short, 60)
		frappe.get_doc("POS Invoice", paid).add_comment("Info", fg.MARK_PAID_MARKER)

		stale = fg.stale_unpaid_invoices()

		for invoice in (due, due_long):
			self.assertIn(invoice, stale)
		for invoice in (not_due, not_due_long, submitted, paid):
			self.assertNotIn(invoice, stale)

	def test_a_bill_with_nothing_left_to_pay_is_not_held(self):
		profile = self._profile(unpaid_order_cancel_minutes=10)
		free, owing = self._held_order(profile, 11), self._held_order(profile, 11)
		for invoice, total in ((free, 0), (owing, 12)):
			frappe.get_doc(doctype="POS Invoice Item", name="FG-ROW-" + frappe.generate_hash(length=8), parent=invoice,
				parenttype="POS Invoice", parentfield="items", item_code="X", qty=1).db_insert()
			frappe.db.set_value("POS Invoice", invoice, {"grand_total": total, "rounded_total": total}, update_modified=False)

		self.assertTrue(fg.is_paid(free))  # so it is sent to the kitchen and never cancelled as unpaid
		self.assertFalse(fg.is_paid(owing))
		stale = fg.stale_unpaid_invoices()
		self.assertEqual((free in stale, owing in stale), (False, True))

	def test_a_bill_with_food_in_the_kitchen_is_never_cancelled_as_unpaid(self):
		# a later round is held for payment, the first one is already cooked: staff settle it
		profile = self._profile(unpaid_order_cancel_minutes=10)
		later_round = self._held_order(profile, 11)
		kot = frappe.get_doc(doctype="URY KOT", name="FG-KOT-" + frappe.generate_hash(length=8), docstatus=1,
			invoice=later_round, type="Order Modified", order_status=fg.RELEASED_STATUS)
		kot.db_insert()

		self.assertNotIn(later_round, fg.stale_unpaid_invoices())
		with patch.object(fg, "stale_unpaid_invoices", return_value=[later_round]), patch(
				"ury.ury.doctype.ury_order.ury_order.cancel_order") as cancel, patch.object(frappe.db, "commit"):
			self.assertEqual(fg.auto_cancel_unpaid(), [])
		cancel.assert_not_called()

	def test_a_held_round_staff_removed_is_not_printed_when_the_bill_closes(self):
		invoice = self._held_order(self._profile(), 1)
		held = frappe.db.get_value("URY KOT", {"invoice": invoice}, "name")
		cancel = frappe.get_doc(doctype="URY KOT", name="FG-KOT-" + frappe.generate_hash(length=8), docstatus=1,
			invoice=invoice, type="Cancelled")
		cancel.db_insert()
		for parent, fields in ((held, {"quantity": 2}), (cancel.name, {"quantity": 0, "cancelled_qty": 2})):
			frappe.get_doc(doctype="URY KOT Items", name="FG-ROW-" + frappe.generate_hash(length=8), parent=parent,
				parenttype="URY KOT", parentfield="kot_items", item="ROUND-TWO", **fields).db_insert()
		frappe.db.set_value("URY KOT", cancel.name, "creation", add_to_date(now_datetime(), seconds=5), update_modified=False)

		with patch("ury.ury.printing.kot_print_jobs.queue_kot_print") as printed, patch.object(fg, "_notify_display"):
			fg.release(invoice)

		printed.assert_not_called()
		self.assertNotEqual(frappe.db.get_value("URY KOT", held, "order_status"), fg.HELD_STATUS)  # nothing waits for payment

	def test_zero_minutes_never_cancels(self):
		never = self._held_order(self._profile(unpaid_order_cancel_minutes=0), 60 * 24 * 30)
		self.assertNotIn(never, fg.stale_unpaid_invoices())
		# also when another profile does cancel
		self._profile(unpaid_order_cancel_minutes=5)
		self.assertNotIn(never, fg.stale_unpaid_invoices())
