"""The Tables page polls the reservation list, so reading it must not write."""

from datetime import timedelta
from unittest.mock import patch

import frappe
from frappe.tests.utils import FrappeTestCase
from frappe.utils import now_datetime

from ury.ury.api import table_reservation as tr
from ury.ury.api.reservation_scheduler import process_reservation_no_shows
from ury.ury.api.test_table_reservation_access import make_branch

BRANCH = "_Test Read Branch"
TABLE = "_Test Read Table"


class TestReservationListRead(FrappeTestCase):
	def setUp(self):
		make_branch(BRANCH)
		if not frappe.db.exists("URY Table", TABLE):
			frappe.get_doc({"doctype": "URY Table", "name": TABLE, "table_name": TABLE, "branch": BRANCH}).db_insert()
		frappe.db.set_value("URY Table", TABLE, "occupied", 1)
		self.reservation = frappe.get_doc(
			{"doctype": "URY Table Reservation", "name": frappe.generate_hash(), "branch": BRANCH,
			 "reserved_table": TABLE, "status": "Confirmed", "reserved_at": now_datetime() - timedelta(hours=2)}
		)
		self.reservation.db_insert()

	def test_read_reports_the_no_show_without_writing(self):
		real_sql = frappe.db.sql
		with patch.object(frappe.db, "set_value") as set_value, patch.object(frappe.db, "commit") as commit, \
			patch.object(frappe.db, "sql", side_effect=real_sql) as sql:
			rows = tr.get_active_reservations(BRANCH, str(self.reservation.reserved_at)[:10])

		row = next(r for r in rows if r.name == self.reservation.name)
		self.assertEqual(row.status, "No Show")
		self.assertFalse(row.is_lock_window_active)
		set_value.assert_not_called()
		commit.assert_not_called()
		for call in sql.call_args_list:
			query = str(call.args[0] if call.args else call.kwargs.get("query")).lstrip().lower()
			self.assertFalse(query.startswith(("update", "insert", "delete")), query)
		self.assertEqual(
			frappe.db.get_value("URY Table Reservation", self.reservation.name, "status"), "Confirmed"
		)
		self.assertEqual(frappe.db.get_value("URY Table", TABLE, "occupied"), 1)

	def test_the_scheduled_job_marks_the_no_show_and_leaves_the_table(self):
		process_reservation_no_shows()

		self.assertEqual(
			frappe.db.get_value("URY Table Reservation", self.reservation.name, "status"), "No Show"
		)
		# A table set occupied by hand, or for seated guests with no order yet, stays so.
		self.assertEqual(frappe.db.get_value("URY Table", TABLE, "occupied"), 1)

	def test_no_scheduled_job_frees_tables(self):
		scheduled = frappe.get_hooks("scheduler_events", app_name="ury")
		self.assertNotIn("occupancy", str(scheduled))
