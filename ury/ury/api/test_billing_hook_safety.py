"""Self-ordering work hooked to POS Invoice and POS Closing Entry never stops
billing or closing, and does nothing on a site without self-ordering."""

from unittest.mock import patch

import frappe

from ury.ury.api import collect_order, fire_gate, self_ordering
from ury.ury.api.self_ordering_modes import ensure_pos_invoice_fields
from ury.ury.api.test_self_ordering_session_endpoints import SelfOrderPlacingFixtures, resolve_hooks
from ury.ury.utils import isolated

CANCEL_ORDER = "ury.ury.doctype.ury_order.ury_order.cancel_order"
CANCEL_KOT = "ury.ury.doctype.ury_order.ury_order.cancel_kot"
CLOSE_SESSIONS = "ury.ury.api.self_ordering.close_invoice_sessions"
KOT_PRINT = "ury.ury.printing.kot_print_jobs.queue_kot_print"


class HookFixtures(SelfOrderPlacingFixtures):
	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		ensure_pos_invoice_fields()

	def setUp(self):
		super().setUp()
		patcher = resolve_hooks("noop_resolver")
		patcher.start()
		self.addCleanup(patcher.stop)

	def bill(self):
		"""(session token, fully paid draft bill)"""
		raw = self.open_real_session(table=False)[0]
		doc = frappe.get_doc("POS Invoice", self.place(raw)["invoice"])
		doc.invoice_printed = 1
		doc.set("payments", [{"mode_of_payment": self.mode_of_payment, "amount": doc.rounded_total or doc.grand_total}])
		doc.save(ignore_permissions=True)
		frappe.db.commit()
		return raw, doc

	def held_ticket(self, invoice):
		kot = frappe.get_doc({"doctype": "URY KOT", "invoice": invoice, "type": "New Order",
			"date": frappe.utils.today(), "naming_series": "KOT-.YYYY.-", "pos_profile": self.a["pos_profile"]})
		kot.insert(ignore_permissions=True, ignore_mandatory=True)
		frappe.db.set_value("URY KOT", kot.name, {"docstatus": 1, "order_status": fire_gate.HELD_STATUS})
		frappe.db.commit()
		return kot.name

	def ticket_status(self, kot):
		return frappe.db.get_value("URY KOT", kot, "order_status")

	def logged(self, title):
		return frappe.db.count("Error Log", {"method": title})


class TestBillHooks(HookFixtures):
	def test_submit_closes_the_session_and_fires_the_ticket(self):
		raw, doc = self.bill()
		kot = self.held_ticket(doc.name)
		with patch(KOT_PRINT) as printed, patch.object(self_ordering.frappe, "enqueue") as enqueue:
			doc.submit()
			self.assertNotIn((CLOSE_SESSIONS,), [c.args for c in enqueue.call_args_list])
			frappe.db.commit()
		self.assertEqual(self.ticket_status(kot), fire_gate.RELEASED_STATUS)
		printed.assert_called_once_with(kot)
		job = next(c for c in enqueue.call_args_list if c.args == (CLOSE_SESSIONS,)).kwargs
		job.pop("queue")
		self.assertEqual(self.session_doc(raw).status, "Active")
		self_ordering.close_invoice_sessions(**job)
		self.assertEqual(self.session_doc(raw).status, "Closed")

	def test_guest_writing_to_the_session_does_not_undo_the_bill(self):
		"""The guest's request commits after the cashier's transaction began."""
		raw, doc = self.bill()
		doc.reload()  # fixes the snapshot of the cashier's transaction
		guest = frappe.db.get_connection()
		try:
			with guest.cursor() as cursor:
				cursor.execute("update `tabURY Ordering Session` set last_activity = now(6) where name = %s",
					(self.session_doc(raw).name,))
			guest.commit()
		finally:
			guest.close()
		with patch(KOT_PRINT):
			doc.submit()
		frappe.db.commit()
		self.assertEqual(frappe.db.get_value("POS Invoice", doc.name, "docstatus"), 1)

	def test_bill_is_saved_when_the_job_queue_is_down(self):
		_raw, doc = self.bill()
		title = "Self ordering: sessions of a bill not closed"
		before = self.logged(title)
		enqueue = frappe.enqueue

		def down(method, *args, **kwargs):
			if method == CLOSE_SESSIONS:
				frappe.throw("Too many queued background jobs")
			return enqueue(method, *args, **kwargs)

		with patch(KOT_PRINT), patch.object(self_ordering.frappe, "enqueue", down):
			doc.submit()
			frappe.db.commit()
		self.assertEqual(frappe.db.get_value("POS Invoice", doc.name, "docstatus"), 1)
		self.assertEqual(self.logged(title), before + 1)
		self.assertNotIn("Too many queued", str(frappe.local.message_log))

	def test_closing_is_tried_again_after_a_clash(self):
		raw, doc = self.bill()
		close, calls = self_ordering._close_sessions, []

		def clash_once(filters):
			calls.append(filters)
			if len(calls) == 1:
				raise frappe.QueryDeadlockError("1020")
			return close(filters)

		with patch.object(self_ordering, "_close_sessions", clash_once):
			self_ordering.close_invoice_sessions(doc.name)
		self.assertEqual(self.session_doc(raw).status, "Closed")

	def test_settled_bill_takes_no_more_items_before_its_session_closes(self):
		raw, doc = self.bill()
		with patch(KOT_PRINT):
			doc.submit()
		frappe.db.commit()
		self.assertEqual(self.session_doc(raw).status, "Active")
		bills = frappe.db.count("POS Invoice")
		with self.assertRaisesRegex(frappe.PermissionError, "closed"):
			self.place(raw)
		self.assertEqual(frappe.db.count("POS Invoice"), bills)

	def test_a_guest_who_cancels_keeps_the_session(self):
		raw, doc = self.bill()
		session = self.session_doc(raw).name
		self_ordering.close_invoice_sessions(doc.name, keep_session=session)
		self.assertEqual(self.session_doc(raw).status, "Active")

	def test_auto_cancel_leaves_a_bill_settled_meanwhile(self):
		_raw, doc = self.bill()
		self.held_ticket(doc.name)
		with patch.object(fire_gate, "stale_unpaid_invoices", return_value=[doc.name]), patch(KOT_PRINT), \
			patch(CANCEL_ORDER) as cancel:
			doc.submit()
			self.assertEqual(fire_gate.auto_cancel_unpaid(), [])
		cancel.assert_not_called()
		self.assertEqual(frappe.db.get_value("POS Invoice", doc.name, "docstatus"), 1)

	def test_auto_cancel_cancels_an_order_still_held(self):
		_raw, doc = self.bill()
		self.held_ticket(doc.name)
		# The fixture branch has no kitchen routing, so the cancel ticket is left out.
		with patch.object(fire_gate, "stale_unpaid_invoices", return_value=[doc.name]), patch(CANCEL_KOT):
			self.assertEqual(fire_gate.auto_cancel_unpaid(), [doc.name])
		self.assertEqual(frappe.db.get_value("POS Invoice", doc.name, "docstatus"), 2)

	def test_auto_cancel_leaves_an_order_staff_sent_to_the_kitchen(self):
		_raw, doc = self.bill()
		self.held_ticket(doc.name)
		with patch.object(fire_gate, "stale_unpaid_invoices", return_value=[doc.name]), patch(KOT_PRINT), \
			patch(CANCEL_ORDER) as cancel:
			fire_gate.mark_paid(doc.name)
			self.assertEqual(fire_gate.auto_cancel_unpaid(), [])
		cancel.assert_not_called()
		self.assertEqual(frappe.db.get_value("POS Invoice", doc.name, "docstatus"), 0)

	def test_failures_do_not_stop_the_bill_and_the_ticket_is_retried(self):
		raw, doc = self.bill()
		kot = self.held_ticket(doc.name)
		set_value = frappe.db.set_value

		def broken(doctype, name, field, *args, **kwargs):
			set_value(doctype, name, field, *args, **kwargs)
			if doctype == "URY KOT":
				frappe.db.sql("select * from `tabNo Such Table`")

		before = self.logged(fire_gate.RELEASE_FAILED)
		frappe.clear_messages()
		with patch.object(frappe.db, "set_value", broken), patch(KOT_PRINT) as printed:
			doc.submit()
		frappe.db.commit()

		self.assertEqual(frappe.db.get_value("POS Invoice", doc.name, "docstatus"), 1)
		self.assertEqual(self.ticket_status(kot), fire_gate.HELD_STATUS)
		printed.assert_not_called()  # or it would print twice after the retry
		self.assertEqual(self.logged(fire_gate.RELEASE_FAILED), before + 1)
		shown = " ".join(str(m) for m in frappe.local.message_log)
		self.assertIn("kitchen ticket", shown)

		with patch(KOT_PRINT) as printed:
			self.assertIn(kot, fire_gate.release_paid_held())
			self.assertNotIn(kot, fire_gate.release_paid_held())
		self.assertEqual(self.ticket_status(kot), fire_gate.RELEASED_STATUS)
		self.assertEqual([c.args[0] for c in printed.call_args_list].count(kot), 1)

	def test_kitchen_screen_failure_does_not_hold_the_ticket(self):
		_raw, doc = self.bill()
		kot = self.held_ticket(doc.name)
		with patch.object(fire_gate, "_notify_display", side_effect=RuntimeError("socket down")), \
			patch(KOT_PRINT) as printed:
			self.assertEqual(fire_gate.release(doc.name), [kot])
		self.assertEqual(self.ticket_status(kot), fire_gate.RELEASED_STATUS)
		printed.assert_called_once_with(kot)

	def test_retry_leaves_unpaid_and_cancelled_orders_alone(self):
		_raw, doc = self.bill()
		kot = self.held_ticket(doc.name)
		self.assertNotIn(kot, fire_gate.release_paid_held())
		frappe.db.set_value("POS Invoice", doc.name, "docstatus", 2)
		with patch.object(fire_gate, "is_paid", return_value=True):
			self.assertNotIn(kot, fire_gate.release_paid_held())
		self.assertEqual(self.ticket_status(kot), fire_gate.HELD_STATUS)

	def test_retry_is_scheduled(self):
		import ury.hooks as hooks

		self.assertIn("ury.ury.api.fire_gate.release_paid_held",
			[job for jobs in hooks.scheduler_events["cron"].values() for job in jobs])

	def test_nothing_runs_without_self_ordering(self):
		self.assertTrue(isolated.self_ordering_in_use())
		doc = frappe._dict(name="INV", pos_profile="P", restaurant_table="T")
		with patch.object(frappe.db, "exists", return_value=None), \
			patch.object(frappe.db, "sql") as sql, patch.object(frappe, "get_all") as get_all:
			self_ordering.close_sessions_for_invoice(doc)
			fire_gate.on_invoice_submit(doc)
			fire_gate.release_paid_held()
			collect_order.mark_no_shows_on_closing(doc)
		sql.assert_not_called()
		get_all.assert_not_called()

	def test_a_lost_transaction_is_not_hidden(self):
		"""After a deadlock the bill's own rows are gone: success would be a lie."""
		def deadlock():
			frappe.db.sql("rollback")
			raise frappe.QueryDeadlockError("deadlock")

		with self.assertRaises(frappe.QueryDeadlockError):
			isolated.run_isolated("lost", deadlock)


class TestClosingHook(HookFixtures):
	def close(self):
		collect_order.mark_no_shows_on_closing(
			frappe._dict(pos_profile=self.a["pos_profile"], posting_date=frappe.utils.today()))

	def test_cashier_without_invoice_write_permission_can_close(self):
		_raw, doc = self.bill()
		frappe.db.set_value("POS Invoice", doc.name, "custom_service_mode", "PICKUP")
		frappe.set_user("Guest")
		self.addCleanup(frappe.set_user, "Administrator")
		self.assertFalse(frappe.has_permission("POS Invoice", "write"))
		with patch.object(collect_order, "_current_state", return_value="called"):
			self.close()
		self.assertEqual(collect_order._invoice_fields(doc.name)["fulfilment_state"], "no_show")
		with self.assertRaises(frappe.PermissionError):
			collect_order.mark_no_shows(self.a["pos_profile"])

	def test_one_bad_order_stops_neither_the_closing_nor_the_others(self):
		bills = [self.bill()[1].name for _ in range(2)]
		for name in bills:
			frappe.db.set_value("POS Invoice", name, "custom_service_mode", "PICKUP")

		def state(invoice):
			if invoice == bills[0]:
				frappe.throw("bad order")
			return "called" if invoice == bills[1] else "preparing"

		before = self.logged(collect_order.NO_SHOW_FAILED)
		with patch.object(collect_order, "_current_state", side_effect=state):
			self.close()
		self.assertEqual(self.logged(collect_order.NO_SHOW_FAILED), before + 1)
		self.assertNotIn("fulfilment_state", collect_order._invoice_fields(bills[0]))
		self.assertEqual(collect_order._invoice_fields(bills[1])["fulfilment_state"], "no_show")

	def test_failing_lookup_does_not_stop_the_closing(self):
		with patch.object(collect_order, "_open_collect_invoices", side_effect=RuntimeError("down")):
			self.close()
