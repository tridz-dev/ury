"""Actions on the same table at the same moment, in real parallel processes.

Each worker is its own process and database session. The first one is paused in
the middle of its work, holding what it holds, while the second one runs. Every
case runs with innodb_snapshot_isolation off (the live server) and on.
"""

import json
import os
import subprocess
import sys
import time
from unittest.mock import patch

import frappe

from ury.loyalty.tests.utils import FakeDoc
from ury.ury.doctype.ury_order import test_open_bill, ury_order
from ury.ury.doctype.ury_order.ury_order import merge_tables_batch

WORKER = """
import json, sys, time
from unittest.mock import patch
import frappe

args = json.loads(sys.argv[1])
frappe.init(site=args["site"], sites_path=args["sites_path"])
frappe.connect()
if frappe.db.sql("show variables like 'innodb_snapshot_isolation'"):
	frappe.db.sql("set session innodb_snapshot_isolation = %s", args["isolation"])
frappe.set_user("Guest" if args["action"] in ("guest", "guest_cancel") else "Administrator")

from ury.ury.api import fire_gate, self_ordering, ury_print
from ury.ury.api.test_self_ordering_session_endpoints import site_hooks_off
from ury.ury.doctype.ury_order import ury_order
from ury.ury.printing import finalizer

# Pause once, before or after the first write to a table.
real_set_value, paused = frappe.db.set_value, []

def set_value(doctype, *a, **k):
	first = doctype == "URY Table" and not paused and args["pause"]
	if first:
		paused.append(1)
	if first and args["pause"] == "before":
		time.sleep(3)
	out = real_set_value(doctype, *a, **k)
	if first and args["pause"] == "after":
		time.sleep(3)
	return out

# A real request reads before the endpoint runs, which fixes its snapshot.
frappe.db.get_value("System Settings", "System Settings", "time_zone")
time.sleep(max(0, args["start_at"] - time.time()))
p, result = args["params"], {}
try:
	with patch.object(frappe.db, "set_value", set_value), patch.object(ury_order, "kot_execute"), patch.object(
		self_ordering, "kot_execute"
	), patch.object(ury_order, "change_table_in_kot"), patch.object(ury_order, "cancel_kot"), patch.object(ury_order, "_require_open_cashier_session"), patch.object(
		ury_order, "getBranch", lambda: p.get("branch")
	), patch.object(ury_order, "_get_closing_user", return_value="Administrator"), site_hooks_off():
		action = args["action"]
		if action == "move":
			ury_order.table_transfer(p["table"], p["new"], p["invoice"])
		elif action == "merge":
			ury_order.merge_tables_batch(p["table"], [p["other"]])
		elif action == "unmerge":
			ury_order.unmerge_tables(p["table"])
		elif action == "settle":
			ury_order.make_invoice(
				p["customer"], [{"mode_of_payment": p["mode"], "amount": p["amount"]}], "Administrator",
				p["pos_profile"], "Administrator", None, p["table"], p["invoice"],
			)
		elif action == "cancel":
			# as the till's request arrives: only then may the cancel commit before it locks
			frappe.local.form_dict.cmd = "ury.ury.doctype.ury_order.ury_order.cancel_order"
			ury_order.cancel_order(p["invoice"], "test")
		elif action == "split":
			row = frappe.db.get_value("POS Invoice Item", {"parent": p["invoice"]}, "name")
			result["new"] = ury_order.split_bill(p["invoice"], [{"name": row, "qty": 1}])["new_invoice"]
		elif action == "print":
			ury_print.qz_print_update(p["invoice"])
		elif action == "print_job":
			with patch.object(finalizer, "publish_to_invoice_branch"):
				finalizer._finalize_bill(
					"job", finalizer.COMPLETED, {"invoice": p["invoice"], "restaurant_table": p["table"]}, None
				)
		elif action == "guest_cancel":
			self_ordering.cancel_customer_order(p["session"], p["invoice"])
		elif action == "unpaid_timer":
			with patch.object(fire_gate, "stale_unpaid_invoices", return_value=[p["invoice"]]), patch.object(
				fire_gate, "held_kots", return_value=["KOT"]
			), patch.object(fire_gate, "is_paid", return_value=False), patch.object(
				fire_gate, "food_sent", return_value=False
			), patch.object(fire_gate, "has_online_money", return_value=False):
				result["cancelled"] = fire_gate.auto_cancel_unpaid()
		elif action == "guest":
			out = self_ordering.add_customer_items(p["session"], [{"item": p["item"], "qty": 1}])
			result["invoice"] = out["invoice"]
		else:
			out = ury_order.sync_order(
				items=[{"item": p["item"], "item_name": p["item"], "qty": 1}], cashier="Administrator",
				owner="Administrator", mode_of_payment=p["mode"], customer=p["customer"], no_of_pax=2,
				last_invoice=None, waiter="Administrator", pos_profile=p["pos_profile"], table=p["table"],
				invoice=p.get("invoice"), order_type="Dine In",
			)
			result.update(invoice=out.get("name"), status=out.get("status"))
	frappe.db.commit()
except Exception as e:
	frappe.db.rollback()
	result = {"error": type(e).__name__, "message": str(e)}
print("RESULT " + json.dumps(result))
"""

# A guest's request_bill through the web application, deadlocked by a second database session: that one holds
# the session row and then asks for the table, which the request holds while it waits for the session.
HTTP_DEADLOCK = """
import json, sys, threading, time
import frappe
from werkzeug.test import Client

args = json.loads(sys.argv[1])
frappe.init(site=args["site"], sites_path=args["sites_path"])
frappe.connect()
# It has written more than the request, so InnoDB rolls the request back, not this one.
for _ in range(50):
	frappe.db.sql("update `tabURY Ordering Session` set modified = now(6) where name = %s", args["name"])
frappe.db.sql("select name from `tabURY Ordering Session` where name = %s for update", args["name"])

import frappe.app

frappe.app._sites_path = args["sites_path"]
answer = {}

def request():
	response = Client(frappe.app.application).post(
		"/api/method/ury.ury.api.self_ordering.request_bill", data={"session": args["session"]},
		headers={"Accept": "application/json", "X-Frappe-Site-Name": args["site"]},
	)
	answer.update(status=response.status_code, body=response.get_data(as_text=True))

thread = threading.Thread(target=request)
thread.start()
time.sleep(5)
try:
	frappe.db.sql("select name from `tabURY Table` where name = %s for update", args["table"])
	answer["other_side_won"] = True
except frappe.QueryDeadlockError:
	answer["other_side_won"] = False
frappe.db.rollback()
thread.join(120)
print("RESULT " + json.dumps(answer))
"""

DATABASE_ERRORS = ("QueryDeadlockError", "QueryTimeoutError", "OperationalError", "InternalError")


class TestTableLocks(test_open_bill.TestOpenBill):
	def params(self, **extra):
		return {
			"branch": self.a["branch"], "pos_profile": self.a["pos_profile"], "item": self.a["item"],
			"mode": self.mode_of_payment, "customer": self.customer(), **extra,
		}

	def customer(self):
		return frappe.db.get_value("Customer", {"disabled": 0}, "name")

	def run_pair(self, isolation, first, second):
		"""`first` = (action, params, pause); `second` starts a second later."""
		frappe.db.commit()
		start = time.time() + 6
		workers = []
		for offset, (action, params, pause) in ((0, first), (1, second)):
			args = {
				"site": frappe.local.site, "sites_path": os.path.abspath(frappe.local.sites_path),
				"isolation": isolation, "action": action, "params": params, "pause": pause, "start_at": start + offset,
			}
			workers.append(subprocess.Popen(
				[sys.executable, "-c", WORKER, json.dumps(args)],
				env=dict(os.environ, PYTHONPATH=os.pathsep.join(filter(None, sys.path))),
				stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
			))
		results = []
		for worker in workers:
			out, err = worker.communicate(timeout=120)
			lines = [line for line in out.splitlines() if line.startswith("RESULT ")]
			self.assertTrue(lines, err[-2000:])
			results.append(json.loads(lines[-1][7:]))
		frappe.db.commit()
		for result in results:
			self.assertNotIn(result.get("error"), DATABASE_ERRORS, results)
		return results

	def open_bills(self):
		tables = [self.table, self.other, self.third]
		return [
			row for row in frappe.get_all(
				"POS Invoice", filters={"docstatus": 0},
				fields=["name", "restaurant_table", "custom_merged_tables", "invoice_printed"],
			)
			if row.restaurant_table in tables
		]

	def assert_tables_right(self, results):
		"""No table holds two bills; occupied and the merge links agree with the bills."""
		bills = self.open_bills()
		for name in (self.table, self.other, self.third):
			table = frappe.db.get_value("URY Table", name, ["occupied", "merged_with"], as_dict=True)
			partners = [t for t in (table.merged_with or "").split(",") if t]
			holding = [
				b for b in bills
				if name == b.restaurant_table or name in (b.custom_merged_tables or "").split(",")
			]
			unprinted = [b for b in holding if not b.invoice_printed]
			self.assertLessEqual(len(holding), 1, (name, holding, results))
			# only a printed bill: moving one marks its table occupied, printing and settling free it
			if unprinted or not holding:
				self.assertEqual(table.occupied, int(bool(unprinted)), (name, holding, results))
			for bill in holding:
				self.assertEqual(
					sorted(t for t in (bill.custom_merged_tables or "").split(",") if t),
					sorted({bill.restaurant_table, name, *partners} - {bill.restaurant_table}),
					(name, bill, results),
				)
			for partner in partners:
				self.assertIn(name, frappe.db.get_value("URY Table", partner, "merged_with") or "", results)

	def both_isolations(self, case):
		for isolation in (0, 1):
			with self.subTest(innodb_snapshot_isolation=isolation):
				self.clear_tables()
				case(isolation)

	def move(self, invoice, new, table=None):
		return "move", self.params(table=table or self.table, new=new, invoice=invoice)

	def settle(self, invoice):
		doc = frappe.get_doc("POS Invoice", invoice)
		return "settle", self.params(
			table=doc.restaurant_table, invoice=invoice, customer=doc.customer,
			amount=doc.rounded_total or doc.grand_total,
		)

	def test_two_moves_to_one_table(self):
		def case(isolation):
			# in this order: an order placed while a bill sits on the first table would join it
			there = self.bill(self.third)
			here = self.bill()
			self.assertNotEqual(here, there)
			frappe.db.set_value("URY Table", self.third, "occupied", 1)  # bill() marks only the last one
			results = self.run_pair(
				isolation, (*self.move(here, self.other), "before"),
				(*self.move(there, self.other, self.third), None),
			)
			self.assertEqual([r.get("error") for r in results], [None, "ValidationError"], results)
			self.assertIn("already occupied", results[1]["message"])
			self.assert_tables_right(results)

		self.both_isolations(case)

	def test_move_and_settle_of_one_bill(self):
		def case(isolation):
			for first in ("settle", "move"):
				self.clear_tables()
				invoice = self.bill(printed=True)
				settle, move = self.settle(invoice), self.move(invoice, self.other)
				if first == "settle":
					results = self.run_pair(isolation, (*settle, "before"), (*move, None))
					self.assertEqual([r.get("error") for r in results], [None, "ValidationError"], results)
					self.assertEqual(self.on_table(invoice), self.table)
				else:
					results = self.run_pair(isolation, (*move, "after"), (*settle, None))
					self.assertEqual([r.get("error") for r in results], [None, "ValidationError"], results)
					self.assertEqual(self.on_table(invoice), self.other)
					self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "docstatus"), 0)
				self.assertEqual(len(self.open_bills()), 0 if first == "settle" else 1, results)
				self.assert_tables_right(results)

		self.both_isolations(case)

	def test_new_order_and_move_to_one_table(self):
		def case(isolation):
			for first in ("move", "order"):
				self.clear_tables()
				invoice = self.bill()
				move = self.move(invoice, self.other)
				order = "order", self.params(table=self.other)
				if first == "move":
					results = self.run_pair(isolation, (*move, "after"), (*order, None))
					self.assertEqual(results[0].get("error"), None, results)
					self.assertEqual(self.on_table(invoice), self.other)
				else:
					results = self.run_pair(isolation, (*order, "before"), (*move, None))
					self.assertEqual([r.get("error") for r in results], [None, "ValidationError"], results)
					self.assertEqual(self.on_table(invoice), self.table)
				self.assert_tables_right(results)

		self.both_isolations(case)

	def test_a_send_for_the_order_being_moved_opens_no_second_bill(self):
		def case(isolation):
			invoice = self.bill()
			results = self.run_pair(
				isolation, (*self.move(invoice, self.other), "after"),
				("order", self.params(table=self.table, invoice=invoice), None),
			)
			self.assertEqual([r.get("error") for r in results], [None, "ValidationError"], results)
			self.assertEqual([b.name for b in self.open_bills()], [invoice], results)
			self.assert_tables_right(results)

		self.both_isolations(case)

	def test_guest_order_and_move_to_one_table(self):
		def case(isolation):
			invoice = self.bill()
			session = self.open_real_session(table=True)[0]
			frappe.db.set_value("URY Ordering Session", {"table": self.table, "invoice": None}, "table", self.other)
			results = self.run_pair(
				isolation, ("guest", self.params(session=session), "before"), (*self.move(invoice, self.other), None),
			)
			self.assertEqual([r.get("error") for r in results], [None, "ValidationError"], results)
			self.assert_tables_right(results)

		self.both_isolations(case)

	def test_new_order_and_merge_of_one_table(self):
		def case(isolation):
			for first in ("merge", "order"):
				self.clear_tables()
				self.bill()
				merge = "merge", self.params(table=self.table, other=self.other)
				order = "order", self.params(table=self.other)
				if first == "merge":
					results = self.run_pair(isolation, (*merge, "after"), (*order, None))
					self.assertEqual(results[0].get("error"), None, results)
				else:
					results = self.run_pair(isolation, (*order, "before"), (*merge, None))
					self.assertEqual([r.get("error") for r in results], [None, "ValidationError"], results)
				self.assert_tables_right(results)

		self.both_isolations(case)

	def test_move_and_merge_of_one_table(self):
		def case(isolation):
			for first in ("move", "merge"):
				self.clear_tables()
				invoice = self.bill(self.third)
				move = self.move(invoice, self.other, self.third)
				merge = "merge", self.params(table=self.table, other=self.other)
				pair = (move, merge) if first == "move" else (merge, move)
				results = self.run_pair(isolation, (*pair[0], "before"), (*pair[1], None))
				self.assertEqual(results[0].get("error"), None, results)
				# the second one is refused, or (a move onto a merged free table) applies on top
				self.assert_tables_right(results)

		self.both_isolations(case)

	def test_unmerge_and_new_order(self):
		def case(isolation):
			merge_tables_batch(self.table, [self.other])
			results = self.run_pair(
				isolation, ("unmerge", self.params(table=self.table), "before"),
				("order", self.params(table=self.other), None),
			)
			self.assertEqual(results[0].get("error"), None, results)
			self.assert_tables_right(results)

		self.both_isolations(case)

	def assert_cancelled(self, invoice, results):
		self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "docstatus"), 2, results)

	def test_cancel_of_a_printed_bill_and_a_new_order_on_its_table(self):
		def case(isolation):
			for first in ("order", "cancel"):
				self.clear_tables()
				invoice = self.bill(printed=True)
				cancel = "cancel", self.params(invoice=invoice)
				order = "order", self.params(table=self.table)
				pair = (order, cancel) if first == "order" else (cancel, order)
				pause = "after" if first == "order" else "before"
				results = self.run_pair(isolation, (*pair[0], pause), (*pair[1], None))
				self.assertEqual([r.get("error") for r in results], [None, None], results)
				self.assert_cancelled(invoice, results)
				self.assertEqual(len(self.open_bills()), 1, results)
				self.assert_tables_right(results)

		self.both_isolations(case)

	def cancel_and_merge(self, action):
		def case(isolation):
			for first in ("merge", "cancel"):
				self.clear_tables()
				session = self.open_real_session(table=True)[0]
				invoice = self.place(session)["invoice"]
				cancel = action, self.params(invoice=invoice, session=session)
				merge = "merge", self.params(table=self.table, other=self.other)
				pair = (merge, cancel) if first == "merge" else (cancel, merge)
				pause = "after" if first == "merge" else "before"
				results = self.run_pair(isolation, (*pair[0], pause), (*pair[1], None))
				self.assertEqual([r.get("error") for r in results], [None, None], results)
				self.assert_cancelled(invoice, results)
				self.assert_tables_right(results)

		self.both_isolations(case)

	def test_staff_cancel_and_merge_of_its_table(self):
		self.cancel_and_merge("cancel")

	def test_guest_cancel_and_merge_of_its_table(self):
		self.cancel_and_merge("guest_cancel")

	def test_unpaid_timer_cancel_and_merge_of_its_table(self):
		self.cancel_and_merge("unpaid_timer")

	def assert_print_and(self, action):
		"""`action(invoice)` = a move or merge, against each way a bill is marked printed."""
		def case(isolation):
			for printing in ("print", "print_job"):
				for first in ("print", "other"):
					self.clear_tables()
					invoice = self.bill()
					pair = ((printing, self.params(table=self.table, invoice=invoice)), action(invoice))
					if first == "other":
						pair = (pair[1], pair[0])
					pause = "before" if first == "print" else "after"
					results = self.run_pair(isolation, (*pair[0], pause), (*pair[1], None))
					self.assertEqual([r.get("error") for r in results], [None, None], results)
					self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "invoice_printed"), 1, results)
					self.assert_tables_right(results)

		self.both_isolations(case)

	def test_print_and_move_of_one_bill(self):
		self.assert_print_and(lambda invoice: self.move(invoice, self.other))

	def test_print_and_merge_of_one_table(self):
		self.assert_print_and(lambda invoice: ("merge", self.params(table=self.table, other=self.other)))

	def test_guest_order_on_merged_tables_and_a_move(self):
		def case(isolation):
			# The bill's table sorts before the guest's, as the move locks them.
			main, partner = sorted([self.table, self.other])
			merge_tables_batch(main, [partner])
			invoice = self.bill(main)
			frappe.db.set_value("POS Invoice", invoice, "custom_merged_tables", partner)
			session = self.open_real_session(table=True)[0]
			frappe.db.set_value("URY Ordering Session", {"table": self.table, "invoice": None}, "table", partner)
			results = self.run_pair(
				isolation, ("guest", self.params(session=session), "before"),
				(*self.move(invoice, self.third, main), None),
			)
			self.assertEqual([r.get("error") for r in results], [None, "ValidationError"], results)
			self.assertEqual(results[0]["invoice"], invoice, results)
			self.assertIn("merged tables", results[1]["message"])
			self.assert_tables_right(results)

		self.both_isolations(case)

	def test_split_and_move_of_one_bill(self):
		def case(isolation):
			session = self.open_real_session(table=True)[0]
			self.place(session)
			invoice = self.place(session)["invoice"]  # a second line, to split off
			results = self.run_pair(
				isolation, (*self.move(invoice, self.other), "after"),
				("split", self.params(invoice=invoice), None),
			)
			self.assertEqual([r.get("error") for r in results], [None, None], results)
			self.assertEqual(
				(self.on_table(invoice), self.on_table(results[1]["new"])), (self.other, self.other), results
			)

		self.both_isolations(case)

	def test_a_real_deadlock_over_http_is_answered_with_a_sentence(self):
		session = self.open_real_session(table=True)[0]
		self.place(session)
		name = self.session_doc(session).name
		frappe.db.commit()
		args = json.dumps({
			"site": frappe.local.site, "sites_path": os.path.abspath(frappe.local.sites_path),
			"session": session, "name": name, "table": self.table,
		})
		done = subprocess.run(
			[sys.executable, "-c", HTTP_DEADLOCK, args], capture_output=True, text=True, timeout=180,
			env=dict(os.environ, PYTHONPATH=os.pathsep.join(filter(None, sys.path))),
		)
		lines = [line for line in done.stdout.splitlines() if line.startswith("RESULT ")]
		self.assertTrue(lines, done.stderr[-2000:])
		answer = json.loads(lines[-1][7:])
		self.assertTrue(answer["other_side_won"], answer)  # so it was the request the database gave up on
		self.assertEqual(answer["status"], 417, answer)
		self.assertIn("Someone else is changing this table. Try again.", answer["body"])
		for raw in ("Deadlock", "1213", "1020"):
			self.assertNotIn(raw, answer["body"])

	def busy(self, error, cmd):
		"""Unmerge as the request `cmd`, with the table lock failing with `error`."""
		frappe.db.commit()
		with patch.object(ury_order, "lock_tables", side_effect=error), patch.dict(frappe.local.form_dict, {"cmd": cmd}):
			ury_order.unmerge_tables(self.table)

	def test_a_busy_table_is_told_in_a_sentence(self):
		for error in (frappe.QueryDeadlockError("(1213, 'Deadlock found')"), frappe.QueryTimeoutError("(1205,)")):
			with self.assertRaises(frappe.ValidationError) as refusal:
				self.busy(error, "ury.ury.doctype.ury_order.ury_order.unmerge_tables")
			self.assertEqual(str(refusal.exception), "Someone else is changing this table. Try again.")
		self.assertTrue(frappe.translate.get_translations_from_csv("ar", "ury").get(str(refusal.exception)))

	def test_a_deadlock_while_settling_is_not_shown_as_database_text(self):
		# A bill paid in full, so it gets as far as the submit.
		bill = FakeDoc(grand_total=10.0, rounded_total=10.0, payments=[frappe._dict(amount=10.0)])
		bill.submit = lambda: (_ for _ in ()).throw(frappe.QueryDeadlockError("(1213,)"))
		with self.assertRaises(frappe.QueryDeadlockError):
			ury_order._submit_and_release_tables(bill)

	def test_code_that_calls_an_action_still_gets_the_database_error(self):
		# jobs and other apps retry on it
		with self.assertRaises(frappe.QueryDeadlockError):
			self.busy(frappe.QueryDeadlockError("(1213,)"), "urysquare.payments.closing.run")


# TestOpenBill is used for its fixtures; its tests run in test_open_bill.
for _name in dir(test_open_bill.TestOpenBill):
	if _name.startswith("test_") and _name not in TestTableLocks.__dict__:
		setattr(TestTableLocks, _name, None)
