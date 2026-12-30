"""Order numbers per branch and day (opt-in), and the opt-in collection code.

The default numbering, per POS Opening Entry, is covered with mocks in
test_ury_kot_order_number; here it runs on real orders.
"""

import json
from unittest.mock import patch

import frappe
from frappe.database import get_db

from ury.ury.api import ury_kot_order_number as mod
from ury.ury.api.self_ordering_modes import ensure_pos_invoice_fields
from ury.ury.api.test_self_ordering_session_endpoints import SelfOrderPlacingFixtures, resolve_hooks

DAY = "2001-01-01"


class TestOrderNumberSetting(SelfOrderPlacingFixtures):
	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		ensure_pos_invoice_fields()

	def setUp(self):
		super().setUp()
		patcher = resolve_hooks("noop_resolver")
		patcher.start()
		self.addCleanup(patcher.stop)
		self.addCleanup(self.configure)

	def configure(self, daily=0, code=0):
		frappe.db.set_value("Branch", self.a["branch"], mod.DAILY_NUMBERS_FIELD, daily)
		frappe.db.set_value("POS Profile", self.a["pos_profile"], mod.PROFILE_CODE_FIELD, code)
		frappe.db.commit()

	def order(self):
		"""(invoice, statements run) of one guest order."""
		raw = self.open_real_session(table=False)[0]
		statements, run = [], type(frappe.local.db).sql

		def sql(db, query, *args, **kwargs):
			statements.append(str(query))
			return run(db, query, *args, **kwargs)

		with patch.object(type(frappe.local.db), "sql", sql):
			invoice = self.place(raw)["invoice"]
		return frappe.get_doc("POS Invoice", invoice), statements

	def test_setting_is_off_by_default(self):
		self.assertEqual(frappe.get_meta("Branch").get_field(mod.DAILY_NUMBERS_FIELD).default, "0")
		self.assertEqual(frappe.get_meta("POS Profile").get_field(mod.PROFILE_CODE_FIELD).default, "0")

	def test_off_counts_per_opening_entry_and_locks_nothing_extra(self):
		self.configure()
		first, _ = self.order()  # sets the shift's starting point when it has none
		start = frappe.db.get_value(
			"POS Opening Entry", {"pos_profile": self.a["pos_profile"], "status": "Open"}, "custom_ury_last_invoice")
		second, statements = self.order()
		self.assertEqual(second.custom_ury_order_number, str(int(second.name[-5:]) - int(start[-5:])))
		self.assertEqual(int(second.custom_ury_order_number), int(first.custom_ury_order_number) + 1)
		self.assertFalse([q for q in statements if "tabBranch" in q and "for update" in q.lower()])
		self.assertFalse([q for q in statements if "ON DUPLICATE KEY" in q])

	def test_off_without_an_opening_entry_is_number_one(self):
		self.configure()
		invoice, _ = self.order()
		with patch.object(mod.frappe, "get_value", return_value=None):  # no open entry
			mod.set_order_number(invoice, "after_insert")
		self.assertEqual(frappe.db.get_value("POS Invoice", invoice.name, "custom_ury_order_number"), "1")

	def test_on_counts_per_branch_and_day_with_the_channel_letter(self):
		self.configure(daily=1)
		first, second = self.order()[0], self.order()[0]
		self.assertRegex(first.custom_ury_order_number, r"^A\d+$")
		self.assertEqual(int(second.custom_ury_order_number[1:]), int(first.custom_ury_order_number[1:]) + 1)

	def test_guest_status_and_ticket_show_either_format(self):
		from ury.ury.api import order_state

		for daily, pattern in ((0, r"^\d+$"), (1, r"^A\d+$")):
			self.configure(daily=daily)
			invoice, _ = self.order()
			self.assertRegex(order_state.order_state(invoice.name, order_state.COLLECT)["order_number"], pattern)
			kot = frappe.get_doc({"doctype": "URY KOT", "invoice": invoice.name, "type": "New Order",
				"date": DAY, "naming_series": "KOT-.YYYY.-", "order_no": invoice.custom_ury_order_number})
			kot.insert(ignore_permissions=True, ignore_mandatory=True)
			self.assertRegex(frappe.db.get_value("URY KOT", kot.name, "order_no"), pattern)

	def test_copy_keeps_the_number_of_its_order(self):
		self.configure(daily=1, code=1)
		doc = frappe._dict(name="X", branch=self.a["branch"], custom_ury_order_number="A7")
		with patch.object(mod, "next_daily_number") as counted, patch.object(mod, "_set_collection_code") as code:
			mod.set_order_number(doc, "after_insert")
		counted.assert_not_called()
		code.assert_not_called()

	def test_channel_letters(self):
		for source, letter in {"Kiosk": "K", "Web": "A", "QR Table": "A", "POS": "P", "Captain": "P", None: "P"}.items():
			self.assertEqual(mod.channel_prefix(frappe._dict(custom_order_source=source)), letter)
		self.assertEqual(mod.channel_prefix(frappe._dict(order_type="Aggregators")), "G")

	def test_collection_code_is_opt_in(self):
		self.configure(code=0)
		self.assertNotIn("collection_code", json.loads(self.order()[0].custom_mode_fields or "{}"))
		self.configure(code=1)
		self.assertRegex(json.loads(self.order()[0].custom_mode_fields)["collection_code"], r"^\d{4}$")

	def test_no_collection_code_on_a_site_without_the_field(self):
		doc = frappe._dict(pos_profile=self.a["pos_profile"], custom_service_mode="PICKUP")
		with patch.object(mod.frappe, "get_meta") as meta:
			meta.return_value.has_field.return_value = False
			self.assertFalse(mod.collection_code_required(doc))


class TestNextDailyNumber(SelfOrderPlacingFixtures):
	def test_sequences_are_separate_per_branch_and_day(self):
		branch = "Seq " + frappe.generate_hash(length=8)
		self.assertEqual([mod.next_daily_number(branch, DAY) for _ in range(2)], [1, 2])
		self.assertEqual(mod.next_daily_number(branch, "2001-01-02"), 1)
		self.assertEqual(mod.next_daily_number("Other " + branch, DAY), 1)

	def test_long_branch_name(self):
		self.assertEqual(mod.next_daily_number(frappe.generate_hash(length=20) + "x" * 120, DAY), 1)

	def test_number_taken_by_an_order_committed_meanwhile_is_not_reused(self):
		"""This transaction's snapshot is older than the other order's commit. A
		counter that reads through the snapshot gives both the same number."""
		branch = "Race " + frappe.generate_hash(length=8)
		if frappe.db.sql("show variables like 'innodb_snapshot_isolation'"):
			# Newer MariaDB can refuse the write instead (error 1020); older versions never do.
			frappe.db.sql("set session innodb_snapshot_isolation = 0")
			self.addCleanup(frappe.db.sql, "set session innodb_snapshot_isolation = 1")
		mod.next_daily_number(branch, DAY)
		frappe.db.commit()
		frappe.db.sql("select count(*) from `tabSeries`")  # fixes the snapshot

		mine = frappe.local.db
		conf = frappe.conf
		other = get_db(socket=conf.db_socket, host=conf.db_host, port=conf.db_port,
			user=conf.db_user or conf.db_name, password=conf.db_password, cur_db_name=conf.db_name)
		try:
			frappe.local.db = other
			theirs = mod.next_daily_number(branch, DAY)
			other.commit()
		finally:
			frappe.local.db = mine
			other.close()
		self.assertEqual((theirs, mod.next_daily_number(branch, DAY)), (2, 3))
