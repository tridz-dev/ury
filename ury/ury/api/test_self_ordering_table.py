# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# See license.txt
#
# Table extensions (U01): assistance calls, pack-leftovers requests and the
# take-away-from-table toggle. Unit tests against mocked frappe calls, like
# test_self_ordering.py, so they need no URY Order Profile table on the site.

import unittest
from contextlib import nullcontext
from datetime import datetime
from unittest.mock import MagicMock, patch

import frappe

from ury.ury.api import self_ordering_table as table_api
from ury.ury.api.self_ordering import UryError

MOD = "ury.ury.api.self_ordering_table"


def _settings(**overrides):
	out = frappe._dict(
		enable_request_assistance=1, enable_pack_leftovers=1, allow_takeaway_from_table=0, assistance_cooldown_seconds=60
	)
	out.update(overrides)
	return out


def _session(table="Table 7", invoice=None):
	return frappe._dict(name="SESS-1", table=table, invoice=invoice, ordering_profile="Profile A")


class _TableCase(unittest.TestCase):
	def setUp(self):
		self.session = _session()
		self.settings = _settings()
		patches = [
			patch(f"{MOD}._resolve_session", side_effect=lambda token: self.session),
			patch(f"{MOD}.settings_for", side_effect=lambda profile: self.settings),
			patch(f"{MOD}._elevated", return_value=nullcontext()),
			patch(f"{MOD}.now_datetime", return_value=datetime(2026, 12, 22, 20, 0)),
		]
		for p in patches:
			p.start()
			self.addCleanup(p.stop)

	def assertCode(self, ctx, code):
		self.assertIsInstance(ctx.exception, UryError)
		self.assertEqual(ctx.exception.code, code)


class TestRequestAssistance(_TableCase):
	@patch(f"{MOD}.frappe.get_doc")
	@patch(f"{MOD}.frappe.db.exists", return_value=None)
	@patch(f"{MOD}.frappe.db.get_value")
	def test_request_assistance_dedup(self, get_value, exists, get_doc):
		"""A second call while the first is open returns the first request."""
		get_value.return_value = None
		req = MagicMock()
		req.name = "SR-1"
		get_doc.return_value = req

		first = table_api.request_assistance("token")
		self.assertEqual(first, {"status": "Requested", "request": "SR-1"})
		values = get_doc.call_args.args[0]
		self.assertEqual(values["request_type"], "Assistance")
		self.assertEqual(values["table"], "Table 7")
		self.assertEqual(values["status"], "Open")
		req.insert.assert_called_once_with(ignore_permissions=True)

		get_value.return_value = "SR-1"
		second = table_api.request_assistance("token")
		self.assertEqual(second, {"status": "Already Requested", "request": "SR-1"})
		self.assertEqual(get_doc.call_count, 1)
		filters = get_value.call_args.args[1]
		self.assertEqual(filters["status"], ["in", ["Open", "Acknowledged"]])
		self.assertEqual(filters["table"], "Table 7")
		self.assertEqual(filters["request_type"], "Assistance")

	@patch(f"{MOD}.frappe.get_doc")
	@patch(f"{MOD}.frappe.db.exists", return_value="SR-OLD")
	@patch(f"{MOD}.frappe.db.get_value", return_value=None)
	def test_recently_resolved_call_is_rate_limited(self, get_value, exists, get_doc):
		with self.assertRaises(frappe.RateLimitExceededError) as ctx:
			table_api.request_assistance("token")
		self.assertCode(ctx, "RATE_LIMITED")
		get_doc.assert_not_called()

	def test_disabled(self):
		self.settings = _settings(enable_request_assistance=0)
		with self.assertRaises(frappe.ValidationError) as ctx:
			table_api.request_assistance("token")
		self.assertCode(ctx, "FEATURE_DISABLED")

	def test_needs_a_table(self):
		self.session = _session(table=None)
		with self.assertRaises(frappe.PermissionError) as ctx:
			table_api.request_assistance("token")
		self.assertCode(ctx, "SM_LOCATION_UNPROVEN")


class TestPackLeftovers(_TableCase):
	def test_needs_an_order(self):
		with self.assertRaises(frappe.ValidationError) as ctx:
			table_api.request_pack_leftovers("token")
		self.assertCode(ctx, "NO_ACTIVE_ORDER")

	def test_disabled(self):
		self.settings = _settings(enable_pack_leftovers=0)
		self.session = _session(invoice="POS-1")
		with self.assertRaises(frappe.ValidationError) as ctx:
			table_api.request_pack_leftovers("token")
		self.assertCode(ctx, "FEATURE_DISABLED")

	@patch(f"{MOD}.frappe.get_doc")
	@patch(f"{MOD}.frappe.db.get_value", return_value=None)
	@patch(f"{MOD}._pack_request_type", return_value="Pack Leftovers")
	def test_creates_request_without_cooldown(self, _type, get_value, get_doc):
		self.session = _session(invoice="POS-1")
		req = MagicMock()
		req.name = "SR-2"
		get_doc.return_value = req
		with patch(f"{MOD}.frappe.db.exists") as exists:
			out = table_api.request_pack_leftovers("token")
			exists.assert_not_called()
		self.assertEqual(out, {"status": "Requested", "request": "SR-2"})
		values = get_doc.call_args.args[0]
		self.assertEqual(values["request_type"], "Pack Leftovers")
		self.assertEqual(values["invoice"], "POS-1")

	@patch(f"{MOD}.frappe.get_meta")
	def test_falls_back_to_assistance_without_option(self, get_meta):
		get_meta.return_value.get_options.return_value = "\nBill\nAssistance"
		self.assertEqual(table_api._pack_request_type(), "Assistance")
		get_meta.return_value.get_options.return_value = "\nBill\nAssistance\nPack Leftovers"
		self.assertEqual(table_api._pack_request_type(), "Pack Leftovers")


class TestTakeawayFromTable(_TableCase):
	def test_options(self):
		self.settings = _settings(allow_takeaway_from_table=1)
		self.assertEqual(
			table_api.get_table_options("token"),
			{"request_assistance": True, "pack_leftovers": True, "allow_takeaway_from_table": True},
		)

	def test_switch_refused_when_off(self):
		with self.assertRaises(frappe.ValidationError) as ctx:
			table_api.check_takeaway_from_table(self.session, "PICKUP")
		self.assertCode(ctx, "SM_MODE_DISABLED")

	def test_switch_allowed_when_on_or_not_takeaway(self):
		table_api.check_takeaway_from_table(self.session, "TABLE")
		table_api.check_takeaway_from_table(_session(table=None), "PICKUP")
		self.settings = _settings(allow_takeaway_from_table=1)
		table_api.check_takeaway_from_table(self.session, "PICKUP")
