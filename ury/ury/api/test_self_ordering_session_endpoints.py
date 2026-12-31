# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# See license.txt
#
# sa-comprehensive-test-strategy, Phase 2 — session-token-based customer
# endpoints of `ury/ury/api/self_ordering.py`:
#
#   get_ordering_context / get_customer_menu / get_customer_product /
#   get_order_status
#
# Why this file is an INTEGRATION test (real records) rather than the mocked
# `unittest.TestCase` style of the sibling `test_self_ordering.py`:
#
# every one of these four functions is gated by `_resolve_session()`, whose
# whole security value lives in real DB state — a sha256 token-hash lookup
# filtered on `status == "Active"`, an `expires_at` comparison that FLIPS the
# stored row to "Expired" on read, and a sliding-window `expires_at` rewrite
# on every successful call. Mocking `frappe.db.get_value`/`frappe.get_doc`
# around that turns the gate into a tautology: you end up asserting that a
# MagicMock returned what you told it to. A previous round of this track
# explicitly deferred these four functions for exactly that reason ("need a
# simulated verified URY Ordering Session"). This file builds the real thing.
#
# How a session is really established (read off the module source):
#   1. `get_ordering_context(token=...)` verifies an HMAC-signed QR token
#      (`_verify_qr_token`) or a device credential (`_resolve_device`), then
#   2. `_open_session()` mints `frappe.generate_hash(length=64)` as the RAW
#      token, persists ONLY `sha256(raw).hexdigest()` as `token_hash` on a
#      new `URY Ordering Session` (status "Active", `expires_at = now +
#      profile.session_idle_timeout_minutes`), commits, and returns the raw
#      token to the client.
#   There is no separate "verified" flag: a session is verified iff a row
#   exists whose `token_hash` matches AND `status == "Active"` AND
#   `expires_at` is in the future. That tri-state IS the verification state.
#
# So the happy-path sessions here are minted by driving the REAL entry point
# (`get_ordering_context` with a real `generate_qr_token()` token) — no
# shortcut. The *negative* states (already-Expired, Closed, past-`expires_at`)
# are produced by inserting/updating a session row directly at that state via
# the frappe API, because the only supported way to reach them through the
# public API is to wait out a wall-clock idle timeout, which a test cannot do.
# That is a deliberate, narrow shortcut on the CLOCK, not on the auth check:
# the token hashing, the status filter and the expiry comparison under test
# all still run for real against a real row.

import base64
import hashlib
import json
import os
import subprocess
import sys
import time
import unittest
from unittest.mock import MagicMock, patch

import frappe
from frappe.tests.utils import FrappeTestCase
from frappe.utils import add_to_date, getdate, now_datetime

from ury.ury.api.self_ordering import (
	WEB_ORDER_TYPES,
	add_customer_items,
	create_payment_request,
	enroll_device,
	_lock_session,
	_sign,
	generate_qr_token,
	get_customer_menu,
	approve_join,
	get_customer_order,
	request_bill,
	get_customer_product,
	get_order_status,
	get_ordering_context,
	get_payment_status,
	open_web_session,
)
from ury.ury.api.self_ordering_table import request_assistance, request_pack_leftovers
from ury.ury.api.ury_order_kot_status import get_customer_order_status, get_order_kot_status
from ury.ury.tests.factories import make_branch, make_customer, make_item, make_pos_profile
from ury.ury.utils.online_payments import HELD_HOOK


SELF_ORDER_HOOKS = ("self_ordering_resolve_order", "self_ordering_context_extras")


def site_hooks_off():
	"""Hide the self-ordering hooks other installed apps register (a
	resolver may demand a phone number, for example), so the suite means the
	same on a site with or without them. Tests that want a hook patch
	frappe.get_hooks again on top of this."""
	real = frappe.get_hooks

	def get_hooks(hook=None, *args, **kwargs):
		if hook in SELF_ORDER_HOOKS:
			return []
		return real(hook, *args, **kwargs)

	return patch("frappe.get_hooks", get_hooks)


def resolve_hooks(*names):
	"""Make frappe.get_hooks() report these functions of this module as the
	registered self_ordering_resolve_order hooks, as if apps had registered
	them (Delivery is refused without any)."""
	real = frappe.get_hooks
	paths = [f"{__name__}.{name}" for name in names]

	def get_hooks(hook=None, *args, **kwargs):
		if hook == "self_ordering_resolve_order":
			return paths
		return real(hook, *args, **kwargs)

	return patch("frappe.get_hooks", get_hooks)


def delivery_hook():
	return resolve_hooks("noop_resolver")


def noop_resolver(session, profile, payload, stage):
	return None


def customer_creating_resolver(session, profile, payload, stage):
	"""A resolver that writes a Customer, as a real one may, without committing."""
	if stage != "order":
		return None
	customer = frappe.get_doc({
		"doctype": "Customer", "customer_name": "Hook Race " + frappe.generate_hash(length=8),
		"customer_type": "Individual",
	}).insert(ignore_permissions=True)
	return {"customer": customer.name}


def hooks_for(hook_name, *names):
	"""Make frappe.get_hooks(hook_name) report these functions of this module."""
	real = frappe.get_hooks
	paths = [f"{__name__}.{name}" for name in names]

	def get_hooks(hook=None, *args, **kwargs):
		if hook == hook_name:
			return paths
		return real(hook, *args, **kwargs)

	return patch("frappe.get_hooks", get_hooks)


EXTRAS = {"fn": None, "calls": []}


def extras_under_test(session, profile):
	EXTRAS["calls"].append((session, profile))
	return EXTRAS["fn"](session, profile)


def extras_other(session, profile):
	return {"from": "other"}


# What hook_under_test does, set per test, and the calls it received.
HOOK = {"fn": None, "calls": []}


def hook_under_test(session, profile, payload, stage):
	HOOK["calls"].append({"session": session, "profile": profile, "payload": payload, "stage": stage})
	return HOOK["fn"](session, profile, payload, stage) if HOOK["fn"] else None


def _forge_qr_token(profile, table):
	"""Build a correctly-signed QR token for (profile, table) using the
	profile's own secret — used to test the *server-side* branch-membership
	check independently of `generate_qr_token()`'s own caller-side one."""
	secret = frappe.db.get_value("URY Self Ordering Profile", profile, "qr_signing_secret")
	payload = f"{profile}|{table or 'PICKUP'}|1"
	raw = f"{payload}|{_sign(payload, secret)}"
	return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


def _fixture_company():
	"""The company the fixtures build on: the site default when it can host a
	restaurant (leaf cost center and an Income account), else the first
	company that can. Never just "the first Company": a test site seeded with
	many unrelated test companies must not change which one is used."""
	default = frappe.defaults.get_global_default("company")
	candidates = ([default] if default else []) + frappe.get_all("Company", pluck="name", order_by="creation")
	for name in candidates:
		if frappe.db.exists("Cost Center", {"company": name, "is_group": 0}) and frappe.db.exists(
			"Account", {"company": name, "is_group": 0, "root_type": "Income"}
		):
			return name
	return frappe.db.get_value("Company", {}, "name")


def _ensure_fiscal_year():
	"""A fresh test site only has the setup wizard's fixed-year Fiscal Year;
	invoices dated today need one that covers today."""
	today = frappe.utils.today()
	if frappe.db.exists("Fiscal Year", {"year_start_date": ["<=", today], "year_end_date": [">=", today]}):
		return
	year = getdate(today).year
	name = f"{year}-selford"
	if not frappe.db.exists("Fiscal Year", name):
		frappe.get_doc({
			"doctype": "Fiscal Year",
			"year": name,
			"year_start_date": f"{year}-01-01",
			"year_end_date": f"{year}-12-31",
		}).insert(ignore_permissions=True)
		frappe.db.commit()


class SelfOrderingSessionFixtures(FrappeTestCase):
	"""Two complete, independent self-ordering restaurants (branch A and
	branch B) so cross-branch/cross-table token misuse can be tested for
	real rather than asserted against a mock."""

	def setUp(self):
		super().setUp()
		hooks = site_hooks_off()
		hooks.start()
		self.addCleanup(hooks.stop)
		self.addCleanup(self._close_fixture_sessions)

	@classmethod
	def _close_fixture_sessions(cls):
		"""Close the sessions a test opened on the fixture tables, so the
		per-table open-session cap never carries over between tests."""
		tables = [r["table"] for r in (getattr(cls, "a", None), getattr(cls, "b", None)) if r]
		if tables:
			frappe.db.set_value(
				"URY Ordering Session",
				{"table": ["in", tables], "status": "Active"},
				"status", "Closed", update_modified=False,
			)
			frappe.db.commit()

	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		frappe.set_user("Administrator")
		# Branch restaurant settings (company, prefix, active menu, default
		# room) are custom fields on Branch since the restaurant-to-branch
		# change; they only exist after `bench migrate`.
		if not frappe.get_meta("Branch").has_field("custom_active_menu"):
			raise unittest.SkipTest("Branch restaurant-setting fields not migrated on this site")
		_ensure_fiscal_year()
		cls.company = _fixture_company()
		cls.cost_center = frappe.db.get_value(
			"Cost Center", {"company": cls.company, "is_group": 0}, "name"
		)
		cls.mode_of_payment = (
			"Cash" if frappe.db.exists("Mode of Payment", "Cash")
			else frappe.db.get_value("Mode of Payment", {}, "name")
		)

		cls.a = cls._make_restaurant("SelfOrdA")
		cls.b = cls._make_restaurant("SelfOrdB")

	@classmethod
	def _make_restaurant(cls, tag):
		"""One branch (carrying the restaurant settings) + room + menu(+1 item)
		+ table + self ordering profile. Returns a dict of the created names."""
		branch = make_branch(branch=f"{tag} Branch").name

		room = frappe.db.get_value("URY Room", {"branch": branch}, "name")
		if not room:
			room = frappe.get_doc({
				"doctype": "URY Room",
				"name": f"{tag} Room",
				"branch": branch,
				"room_type": "AC",
			}).insert(ignore_permissions=True, ignore_mandatory=True).name

		item = make_item(
			item_code=f"{tag}-DISH",
			item_name=f"{tag} Dish",
			description=f"{tag} dish description",
			image=f"/files/{tag}.png",
			is_stock_item=0,
		)

		price_list = f"{tag} Price List"
		if not frappe.db.exists("Price List", price_list):
			frappe.get_doc({
				"doctype": "Price List",
				"price_list_name": price_list,
				"selling": 1,
				"enabled": 1,
				"currency": "INR",
			}).insert(ignore_permissions=True, ignore_mandatory=True)

		menu_name = f"{tag} Menu"
		if not frappe.db.exists("URY Menu", menu_name):
			frappe.get_doc({
				"doctype": "URY Menu",
				"name": menu_name,
				"enabled": 1,
				"branch": branch,
				"price_list": price_list,
				"items": [{
					"item": item.name,
					"item_name": item.item_name,
					"rate": 120,
				}],
			}).insert(ignore_permissions=True, ignore_mandatory=True)

		# Restaurant settings live on the Branch itself.
		frappe.db.set_value("Branch", branch, {
			"company": cls.company,
			"custom_invoice_series_prefix": tag.upper(),
			"custom_default_room": room,
			"custom_active_menu": menu_name,
		})

		table = f"{tag} Table 1"
		if not frappe.db.exists("URY Table", table):
			frappe.get_doc({
				"doctype": "URY Table",
				"name": table,
				"restaurant_room": room,
				"branch": branch,
				"no_of_seats": 4,
			}).insert(ignore_permissions=True, ignore_mandatory=True)

		# ERPNext's POS Profile.validate() requires at least one payment
		# method — the factory's `ignore_mandatory` does not bypass validate().
		pos_profile = make_pos_profile(
			name=f"{tag} POS Profile",
			company=cls.company,
			payments=[{"mode_of_payment": cls.mode_of_payment, "default": 1}],
			cost_center=cls.cost_center,
		).name
		customer = make_customer(customer_name=f"{tag} Walkin").name

		profile = f"{tag} Ordering Profile"
		if not frappe.db.exists("URY Self Ordering Profile", profile):
			frappe.get_doc({
				"doctype": "URY Self Ordering Profile",
				"name": profile,
				"profile_name": profile,
				"branch": branch,
				"pos_profile": pos_profile,
				"default_customer": customer,
				"enabled": 1,
				"enable_qr_table_ordering": 1,
				"enable_qr_pickup_ordering": 1,
				"enable_product_detail_page": 1,
				"show_item_images": 1,
				"show_item_descriptions": 1,
				"enable_request_bill": 1,
				"session_idle_timeout_minutes": 30,
				"qr_signing_secret": f"{tag}-signing-secret",
			}).insert(ignore_permissions=True, ignore_mandatory=True)

		return {
			"branch": branch, "room": room, "item": item.name, "menu": menu_name,
			"table": table, "profile": profile,
			"pos_profile": pos_profile, "customer": customer, "price_list": price_list,
		}

	# -- session helpers ---------------------------------------------------

	def open_real_session(self, ctx=None, table=True):
		"""Mint a session the way a real customer does: a real staff-issued
		QR token -> get_ordering_context(). Returns (raw_session_token,
		context_dict)."""
		ctx = ctx or self.a
		token = generate_qr_token(ctx["profile"], ctx["table"] if table else None)
		response = get_ordering_context(token=token)
		return response["session"], response

	def session_doc(self, raw_token):
		token_hash = hashlib.sha256(raw_token.encode()).hexdigest()
		name = frappe.db.get_value("URY Ordering Session", {"token_hash": token_hash}, "name")
		self.assertIsNotNone(name, "no URY Ordering Session row for this token")
		return frappe.get_doc("URY Ordering Session", name)

	def insert_session_at_state(
		self, ctx=None, status="Active", expires_in_minutes=30, table=True, invoice=None,
		source=None, order_type=None,
	):
		"""Insert a session row directly at a given verification state.

		Used only for states unreachable through the public API inside a
		test's lifetime (already-Expired / Closed / past `expires_at`); the
		row is otherwise byte-identical in shape to what `_open_session()`
		writes, including the sha256-of-raw token hash.
		"""
		ctx = ctx or self.a
		raw = frappe.generate_hash(length=64)
		doc = frappe.get_doc({
			"doctype": "URY Ordering Session",
			"ordering_profile": ctx["profile"],
			"source": source or ("QR Table" if table else "QR Pickup"),
			"order_type": order_type,
			"table": ctx["table"] if table else None,
			"token_hash": hashlib.sha256(raw.encode()).hexdigest(),
			"status": status,
			"opened_at": now_datetime(),
			"expires_at": add_to_date(now_datetime(), minutes=expires_in_minutes),
			"last_activity": now_datetime(),
			"invoice": invoice,
		}).insert(ignore_permissions=True)
		return raw, doc


# ---------------------------------------------------------------------------
# get_ordering_context — the function that CREATES the session
# ---------------------------------------------------------------------------

class TestGetOrderingContext(SelfOrderingSessionFixtures):
	def test_qr_table_token_opens_a_real_active_session(self):
		token = generate_qr_token(self.a["profile"], self.a["table"])
		response = get_ordering_context(token=token)

		self.assertTrue(response["session"])
		self.assertEqual(response["source"], "QR Table")
		self.assertEqual(response["table"], self.a["table"])
		self.assertEqual(response["branch"], self.a["branch"])
		# Deprecated alias of `branch` kept for one release.
		self.assertEqual(response["restaurant"], self.a["branch"])
		self.assertEqual(response["company"], frappe.db.get_value("Branch", self.a["branch"], "company"))
		self.assertEqual(response["layout"], "Mobile")
		self.assertEqual(response["session_idle_timeout_minutes"], 30)

		# The raw token is never persisted — only its sha256.
		session = self.session_doc(response["session"])
		self.assertEqual(session.status, "Active")
		self.assertEqual(session.source, "QR Table")
		self.assertEqual(session.table, self.a["table"])
		self.assertEqual(session.ordering_profile, self.a["profile"])
		self.assertIsNone(session.invoice)
		self.assertNotEqual(session.token_hash, response["session"])
		self.assertEqual(
			session.token_hash,
			hashlib.sha256(response["session"].encode()).hexdigest(),
		)
		self.assertGreater(session.expires_at, now_datetime())

	def test_capabilities_reflect_profile_flags(self):
		_, response = self.open_real_session()
		caps = response["capabilities"]
		self.assertTrue(caps["product_detail_enabled"])
		self.assertTrue(caps["show_item_images"])
		self.assertTrue(caps["show_item_descriptions"])
		# enable_request_bill is on AND this is a table session
		self.assertTrue(caps["request_bill_enabled"])
		# defaults that are off on the profile doctype
		self.assertFalse(caps["customer_payment_enabled"])
		self.assertFalse(caps["payment_link_enabled"])

	def test_pickup_token_opens_a_tableless_session(self):
		token = generate_qr_token(self.a["profile"], None)
		response = get_ordering_context(token=token)

		self.assertEqual(response["source"], "QR Pickup")
		self.assertIsNone(response["table"])
		# request_bill_enabled is AND-ed with `bool(table)` -> False for pickup
		self.assertFalse(response["capabilities"]["request_bill_enabled"])

		session = self.session_doc(response["session"])
		self.assertEqual(session.source, "QR Pickup")
		self.assertFalse(session.table)

	def test_no_token_and_no_device_credentials_rejected(self):
		with self.assertRaises(frappe.PermissionError):
			get_ordering_context()

	def test_device_id_without_credential_rejected(self):
		# Only `device_id AND device_credential` takes the device branch;
		# a half-supplied pair must fall through to the same rejection.
		with self.assertRaises(frappe.PermissionError):
			get_ordering_context(device_id="kiosk-1")

	def test_garbage_token_rejected(self):
		with self.assertRaises(frappe.PermissionError):
			get_ordering_context(token="not-a-real-token")

	def test_tampered_signature_rejected(self):
		token = generate_qr_token(self.a["profile"], self.a["table"])
		raw = base64.urlsafe_b64decode((token + "=" * (-len(token) % 4)).encode()).decode()
		payload, _signature = raw.rsplit("|", 1)
		forged = base64.urlsafe_b64encode(
			f"{payload}|{'0' * 64}".encode()
		).decode().rstrip("=")
		with self.assertRaises(frappe.PermissionError):
			get_ordering_context(token=forged)

	def test_token_signed_with_another_restaurants_secret_rejected(self):
		"""Cross-restaurant misuse: branch B's secret cannot authorize a
		branch A profile/table pair."""
		payload = f"{self.a['profile']}|{self.a['table']}"
		b_secret = frappe.db.get_value("URY Self Ordering Profile", self.b["profile"], "qr_signing_secret")
		forged = base64.urlsafe_b64encode(
			f"{payload}|{_sign(payload, b_secret)}".encode()
		).decode().rstrip("=")
		with self.assertRaises(frappe.PermissionError):
			get_ordering_context(token=forged)

	def test_cross_branch_table_token_rejected(self):
		"""A *correctly signed* profile-A token naming branch B's table must
		still be rejected by `_verify_qr_token`'s own branch-membership
		re-check — the defense that does not depend on whoever minted it."""
		forged = _forge_qr_token(self.a["profile"], self.b["table"])
		with self.assertRaises(frappe.ValidationError):
			get_ordering_context(token=forged)

	def test_nonexistent_table_token_rejected(self):
		forged = _forge_qr_token(self.a["profile"], "No Such Table 999")
		with self.assertRaises(frappe.ValidationError):
			get_ordering_context(token=forged)

	def test_disabled_profile_rejected(self):
		token = generate_qr_token(self.a["profile"], self.a["table"])
		frappe.db.set_value("URY Self Ordering Profile", self.a["profile"], "enabled", 0)
		try:
			with self.assertRaises(frappe.ValidationError):
				get_ordering_context(token=token)
		finally:
			frappe.db.set_value("URY Self Ordering Profile", self.a["profile"], "enabled", 1)

	def test_table_ordering_disabled_rejects_table_token(self):
		token = generate_qr_token(self.a["profile"], self.a["table"])
		frappe.db.set_value("URY Self Ordering Profile", self.a["profile"], "enable_qr_table_ordering", 0)
		try:
			with self.assertRaises(frappe.ValidationError):
				get_ordering_context(token=token)
		finally:
			frappe.db.set_value("URY Self Ordering Profile", self.a["profile"], "enable_qr_table_ordering", 1)

	def test_pickup_ordering_disabled_rejects_pickup_token(self):
		token = generate_qr_token(self.a["profile"], None)
		frappe.db.set_value("URY Self Ordering Profile", self.a["profile"], "enable_qr_pickup_ordering", 0)
		try:
			with self.assertRaises(frappe.ValidationError):
				get_ordering_context(token=token)
		finally:
			frappe.db.set_value("URY Self Ordering Profile", self.a["profile"], "enable_qr_pickup_ordering", 1)

	def test_each_scan_opens_a_distinct_session(self):
		first, _ = self.open_real_session()
		second, _ = self.open_real_session()
		self.assertNotEqual(first, second)
		self.assertNotEqual(self.session_doc(first).name, self.session_doc(second).name)


# ---------------------------------------------------------------------------
# The shared `_resolve_session()` gate, exercised through every endpoint
# ---------------------------------------------------------------------------

class TestSessionGate(SelfOrderingSessionFixtures):
	ENDPOINTS = (get_customer_menu, get_order_status)

	def test_missing_session_token_rejected_on_every_endpoint(self):
		for fn in self.ENDPOINTS:
			with self.subTest(endpoint=fn.__name__):
				with self.assertRaises(frappe.PermissionError):
					fn(None)
		with self.assertRaises(frappe.PermissionError):
			get_customer_product(None, self.a["item"])

	def test_unknown_session_token_rejected_on_every_endpoint(self):
		bogus = frappe.generate_hash(length=64)
		for fn in self.ENDPOINTS:
			with self.subTest(endpoint=fn.__name__):
				with self.assertRaises(frappe.PermissionError):
					fn(bogus)
		with self.assertRaises(frappe.PermissionError):
			get_customer_product(bogus, self.a["item"])

	def test_token_hash_is_not_accepted_as_the_token(self):
		"""Handing back the STORED hash must not authenticate — the lookup
		hashes whatever it is given, so only the raw pre-image works."""
		raw, _response = self.open_real_session()
		stored_hash = hashlib.sha256(raw.encode()).hexdigest()
		with self.assertRaises(frappe.PermissionError):
			get_order_status(stored_hash)

	def test_expired_status_session_rejected(self):
		raw, _doc = self.insert_session_at_state(status="Expired")
		with self.assertRaises(frappe.PermissionError):
			get_order_status(raw)

	def test_closed_status_session_rejected(self):
		raw, _doc = self.insert_session_at_state(status="Closed")
		with self.assertRaises(frappe.PermissionError):
			get_order_status(raw)

	def test_past_expiry_session_rejected_and_flipped_to_expired(self):
		"""An Active row whose `expires_at` has passed is rejected AND the
		stored row is durably marked Expired, so it can never be replayed."""
		raw, doc = self.insert_session_at_state(status="Active", expires_in_minutes=-5)
		self.assertEqual(doc.status, "Active")

		with self.assertRaises(frappe.PermissionError):
			get_order_status(raw)

		self.assertEqual(
			frappe.db.get_value("URY Ordering Session", doc.name, "status"), "Expired"
		)
		# and it stays rejected on a retry, now via the status filter
		with self.assertRaises(frappe.PermissionError):
			get_order_status(raw)

	def test_expired_status_survives_the_request_rollback(self):
		"""The request that finds a session expired is rolled back when it
		throws; the Expired flag must already be committed by then."""
		raw, doc = self.insert_session_at_state(status="Active", expires_in_minutes=-5)
		frappe.db.commit()

		with self.assertRaises(frappe.PermissionError):
			get_order_status(raw)
		frappe.db.rollback()

		self.assertEqual(frappe.db.get_value("URY Ordering Session", doc.name, "status"), "Expired")

	def test_activity_writes_are_throttled(self):
		raw, doc = self.insert_session_at_state(status="Active", expires_in_minutes=10)
		frappe.db.set_value("URY Ordering Session", doc.name, "last_activity", add_to_date(now_datetime(), minutes=-5))

		get_order_status(raw)
		first = frappe.db.get_value("URY Ordering Session", doc.name, ["last_activity", "expires_at", "modified"])
		get_order_status(raw)
		get_order_status(raw)
		second = frappe.db.get_value("URY Ordering Session", doc.name, ["last_activity", "expires_at", "modified"])

		self.assertEqual(first, second, "calls within a minute must not write the session again")
		self.assertGreater(first[1], add_to_date(now_datetime(), minutes=25))

	def test_successful_call_slides_the_expiry_window(self):
		raw, doc = self.insert_session_at_state(status="Active", expires_in_minutes=1)
		# last activity long enough ago for the window to be written again
		frappe.db.set_value("URY Ordering Session", doc.name, "last_activity", add_to_date(now_datetime(), minutes=-5))
		before = frappe.db.get_value("URY Ordering Session", self.session_doc(raw).name, "expires_at")

		get_order_status(raw)

		after = frappe.db.get_value("URY Ordering Session", self.session_doc(raw).name, "expires_at")
		self.assertGreater(after, before)
		# extended to the profile's configured idle timeout, not the old value
		self.assertGreater(after, add_to_date(now_datetime(), minutes=25))

	def test_a_refusal_says_whether_the_session_expired_or_was_closed(self):
		"""The page opens a new session for the first and never for the second."""
		for state, minutes, code in (
			("Active", -5, "SESSION_EXPIRED"), ("Expired", -5, "SESSION_EXPIRED"), ("Closed", 10, "SESSION_CLOSED"),
		):
			with self.subTest(state=state):
				raw, _doc = self.insert_session_at_state(status=state, expires_in_minutes=minutes)
				frappe.local.response.pop("error_code", None)
				with self.assertRaises(frappe.PermissionError):
					get_order_status(raw)
				self.assertEqual(frappe.local.response.get("error_code"), code)


# ---------------------------------------------------------------------------
# get_customer_menu
# ---------------------------------------------------------------------------

class TestGetCustomerMenu(SelfOrderingSessionFixtures):
	def test_table_session_returns_its_own_branch_menu(self):
		raw, _response = self.open_real_session(self.a)
		menu = get_customer_menu(raw)

		self.assertEqual(menu["name"], self.a["menu"])
		codes = {row["item"] for row in menu["items"]}
		self.assertIn(self.a["item"], codes)
		self.assertNotIn(self.b["item"], codes)

	def test_cross_branch_session_cannot_see_the_other_branchs_menu(self):
		"""Branch B's session token must resolve to branch B's menu — a
		session is scoped by the profile recorded on the session row, never
		by anything the caller supplies."""
		raw_b, _response = self.open_real_session(self.b)
		menu = get_customer_menu(raw_b)

		self.assertEqual(menu["name"], self.b["menu"])
		codes = {row["item"] for row in menu["items"]}
		self.assertIn(self.b["item"], codes)
		self.assertNotIn(self.a["item"], codes)

	def test_pickup_session_also_resolves_a_menu(self):
		raw, response = self.open_real_session(self.a, table=False)
		self.assertIsNone(response["table"])
		menu = get_customer_menu(raw)
		self.assertEqual(menu["name"], self.a["menu"])

	def test_menu_rows_carry_only_customer_safe_fields(self):
		raw, _response = self.open_real_session()
		row = next(r for r in get_customer_menu(raw)["items"] if r["item"] == self.a["item"])
		self.assertEqual(
			set(row),
			{"item", "item_name", "rate", "special_dish", "disabled", "item_image", "course", "course_label", "option_only"},
		)

	def test_expired_session_cannot_read_the_menu(self):
		raw, _doc = self.insert_session_at_state(status="Active", expires_in_minutes=-1)
		with self.assertRaises(frappe.PermissionError):
			get_customer_menu(raw)

	def test_guest_user_is_restored_after_the_elevated_block(self):
		"""`_elevated()` must never leak Administrator into the caller's
		session — the whole module's trust model depends on that."""
		raw, _response = self.open_real_session()
		frappe.set_user("Guest")
		try:
			get_customer_menu(raw)
			self.assertEqual(frappe.session.user, "Guest")
		finally:
			frappe.set_user("Administrator")

	def test_logged_in_caller_keeps_sid_data_and_form_dict(self):
		"""frappe.set_user() resets session.sid, session.data and form_dict;
		a logged-in Website User must get all of them back, otherwise the
		response would carry a wrong sid cookie and end their login."""
		raw, _response = self.open_real_session()
		user = "self-order-website-user@example.com"
		if not frappe.db.exists("User", user):
			frappe.get_doc({
				"doctype": "User", "email": user, "first_name": "Web",
				"user_type": "Website User", "send_welcome_email": 0,
			}).insert(ignore_permissions=True)

		frappe.set_user(user)
		try:
			frappe.session.sid = "caller-sid-cookie"
			frappe.session.data = frappe._dict(marker="kept")
			frappe.local.form_dict = frappe._dict(session=raw, cmd="x")
			for call in (
				lambda: get_customer_menu(raw),
				lambda: get_customer_order(raw),
				lambda: get_order_status(raw),
			):
				call()
				self.assertEqual(frappe.session.user, user)
				self.assertEqual(frappe.session.sid, "caller-sid-cookie")
				self.assertEqual(frappe.session.data.marker, "kept")
				self.assertEqual(frappe.local.form_dict.session, raw)
		finally:
			frappe.set_user("Administrator")


# ---------------------------------------------------------------------------
# get_customer_product
# ---------------------------------------------------------------------------

class TestGetCustomerProduct(SelfOrderingSessionFixtures):
	def test_on_menu_item_returned_with_metadata(self):
		raw, _response = self.open_real_session()
		product = get_customer_product(raw, self.a["item"])

		self.assertEqual(product["item_code"], self.a["item"])
		self.assertEqual(product["item_name"], frappe.db.get_value("Item", self.a["item"], "item_name"))
		self.assertEqual(product["description"], frappe.db.get_value("Item", self.a["item"], "description"))
		self.assertEqual(product["image"], frappe.db.get_value("Item", self.a["item"], "image"))
		self.assertEqual(product["variants"], [])
		self.assertEqual(product["addons"], [])

	def test_description_and_image_suppressed_when_profile_hides_them(self):
		raw, _response = self.open_real_session()
		frappe.db.set_value(
			"URY Self Ordering Profile", self.a["profile"],
			{"show_item_descriptions": 0, "show_item_images": 0},
		)
		try:
			product = get_customer_product(raw, self.a["item"])
			self.assertIsNone(product["description"])
			self.assertIsNone(product["image"])
			# the item itself is still resolvable, only the fields are gated
			self.assertEqual(product["item_code"], self.a["item"])
		finally:
			frappe.db.set_value(
				"URY Self Ordering Profile", self.a["profile"],
				{"show_item_descriptions": 1, "show_item_images": 1},
			)

	def test_item_not_on_this_menu_rejected(self):
		"""U12: a guest session must not be able to read metadata for an
		arbitrary Item that simply exists in the system."""
		off_menu = make_item(item_code="SELFORD-OFF-MENU", item_name="Off Menu", is_stock_item=0).name
		raw, _response = self.open_real_session()
		with self.assertRaises(frappe.DoesNotExistError):
			get_customer_product(raw, off_menu)

	def test_other_branchs_item_rejected_for_this_session(self):
		"""Cross-branch read attempt: branch B's real, on-a-menu item is
		still off THIS session's menu and must be refused."""
		raw, _response = self.open_real_session(self.a)
		with self.assertRaises(frappe.DoesNotExistError):
			get_customer_product(raw, self.b["item"])

	def test_nonexistent_item_code_rejected(self):
		raw, _response = self.open_real_session()
		with self.assertRaises(frappe.DoesNotExistError):
			get_customer_product(raw, "NO-SUCH-ITEM-CODE")

	def test_expired_session_cannot_read_a_product(self):
		raw, _doc = self.insert_session_at_state(status="Active", expires_in_minutes=-1)
		with self.assertRaises(frappe.PermissionError):
			get_customer_product(raw, self.a["item"])


# ---------------------------------------------------------------------------
# get_order_status
# ---------------------------------------------------------------------------

class TestGetOrderStatus(SelfOrderingSessionFixtures):
	def _make_invoice(self, ctx, **overrides):
		"""A minimal real POS Invoice row.

		`get_order_status()` reads exactly two fields off it
		(`docstatus`, `invoice_printed`) via `frappe.db.get_value` — it never
		runs ERPNext's invoice logic — so the fixture deliberately skips
		ERPNext's full POS Invoice validate()/before_save chain
		(`flags.ignore_validate`), which would otherwise demand a configured
		payment mode, tax template, warehouse stock and an open POS Opening
		Entry that have nothing to do with the behaviour under test.
		"""
		invoice = frappe.get_doc({
			"doctype": "POS Invoice",
			"naming_series": "ACC-PSINV-.YYYY.-",
			"company": self.company,
			"customer": ctx["customer"],
			"pos_profile": ctx["pos_profile"],
			"items": [{"item_code": ctx["item"], "qty": 1, "rate": 120}],
			**overrides,
		})
		invoice.flags.ignore_validate = True
		invoice.flags.ignore_mandatory = True
		invoice.insert(ignore_permissions=True, ignore_mandatory=True, ignore_links=True)
		return invoice

	def test_session_without_invoice_reports_no_order(self):
		raw, _response = self.open_real_session()
		status = get_order_status(raw)

		self.assertEqual(status["session_status"], "Active")
		self.assertIsNone(status["invoice"])
		# the invoice-dependent keys are only present once there IS an order
		self.assertNotIn("billed", status)
		self.assertNotIn("submitted", status)
		self.assertNotIn("open_requests", status)

	def test_session_with_unbilled_invoice(self):
		invoice = self._make_invoice(self.a)
		raw, _doc = self.insert_session_at_state(invoice=invoice.name)

		status = get_order_status(raw)
		self.assertEqual(status["session_status"], "Active")
		self.assertEqual(status["invoice"], invoice.name)
		self.assertFalse(status["billed"])
		self.assertFalse(status["submitted"])
		self.assertEqual(status["open_requests"], [])

	def test_billed_flag_follows_invoice_printed(self):
		invoice = self._make_invoice(self.a)
		raw, _doc = self.insert_session_at_state(invoice=invoice.name)
		frappe.db.set_value("POS Invoice", invoice.name, "invoice_printed", 1)

		status = get_order_status(raw)
		self.assertTrue(status["billed"])
		self.assertFalse(status["submitted"])

	def test_open_service_requests_are_surfaced_and_resolved_ones_are_not(self):
		invoice = self._make_invoice(self.a)
		raw, session = self.insert_session_at_state(invoice=invoice.name)

		open_req = frappe.get_doc({
			"doctype": "URY Service Request",
			"request_type": "Bill",
			"table": self.a["table"],
			"invoice": invoice.name,
			"session": session.name,
			"status": "Open",
			"requested_at": now_datetime(),
		}).insert(ignore_permissions=True)
		resolved_req = frappe.get_doc({
			"doctype": "URY Service Request",
			"request_type": "Assistance",
			"table": self.a["table"],
			"invoice": invoice.name,
			"session": session.name,
			"status": "Resolved",
			"requested_at": now_datetime(),
		}).insert(ignore_permissions=True)

		status = get_order_status(raw)
		names = {r["name"] for r in status["open_requests"]}
		self.assertIn(open_req.name, names)
		self.assertNotIn(resolved_req.name, names)
		self.assertEqual(
			{r["request_type"] for r in status["open_requests"] if r["name"] == open_req.name},
			{"Bill"},
		)

	def test_status_does_not_leak_another_sessions_order(self):
		"""Two live sessions on the same profile: each sees only the invoice
		recorded on its OWN session row."""
		invoice = self._make_invoice(self.a)
		raw_with, _s1 = self.insert_session_at_state(invoice=invoice.name)
		raw_without, _s2 = self.insert_session_at_state()

		self.assertEqual(get_order_status(raw_with)["invoice"], invoice.name)
		self.assertIsNone(get_order_status(raw_without)["invoice"])

	def test_expired_session_cannot_read_status(self):
		raw, _doc = self.insert_session_at_state(status="Active", expires_in_minutes=-1)
		with self.assertRaises(frappe.PermissionError):
			get_order_status(raw)


# ---------------------------------------------------------------------------
# Order types and Web sessions
# ---------------------------------------------------------------------------

class TestOrderTypes(SelfOrderingSessionFixtures):
	def setUp(self):
		super().setUp()
		self.profile = self.a["profile"]
		self.addCleanup(self._reset_profile)

	def _reset_profile(self):
		doc = frappe.get_doc("URY Self Ordering Profile", self.profile)
		doc.set("order_types", [])
		doc.enable_web_ordering = 0
		doc.max_open_web_orders = 100000
		doc.save(ignore_permissions=True)
		# add_customer_items commits, so the profile settings a test made
		# would otherwise outlive it.
		frappe.db.commit()

	def _configure(self, web=False, order_types=None):
		doc = frappe.get_doc("URY Self Ordering Profile", self.profile)
		doc.enable_web_ordering = 1 if web else 0
		doc.set("order_types", [
			{"order_type": name, "enabled": enabled} for name, enabled in (order_types or {}).items()
		])
		doc.save(ignore_permissions=True)

	def test_web_branches_list_only_web_profiles(self):
		from ury.ury.api.self_ordering import get_web_branches
		branch = frappe.db.get_value("URY Self Ordering Profile", self.profile, "branch")
		self.assertNotIn(branch, [b["branch"] for b in get_web_branches()])
		self._configure(web=True, order_types={"Dine In": 1, "Take Away": 1})
		with patch("frappe.get_hooks", return_value=[]):
			row = next(b for b in get_web_branches() if b["branch"] == branch)
		# Dine In is not a web order type; Delivery needs a resolver app.
		self.assertEqual(row, {"branch": branch, "order_types": ["Take Away"]})

	def test_default_profile_keeps_dine_in_and_take_away(self):
		table_raw, table_ctx = self.open_real_session(table=True)
		pickup_raw, pickup_ctx = self.open_real_session(table=False)
		self.assertEqual(table_ctx["order_type"], "Dine In")
		self.assertEqual(pickup_ctx["order_type"], "Take Away")
		self.assertEqual(self.session_doc(table_raw).order_type, "Dine In")
		self.assertEqual(self.session_doc(pickup_raw).order_type, "Take Away")

	def test_session_without_stored_order_type_falls_back_to_table_rule(self):
		raw, doc = self.insert_session_at_state(table=True)
		self.assertFalse(doc.order_type)
		self.assertEqual(get_customer_menu(raw)["name"], self.a["menu"])
		raw, doc = self.insert_session_at_state(table=False)
		self.assertEqual(get_customer_menu(raw)["name"], self.a["menu"])

	def test_disabled_order_type_blocks_qr_sessions_of_that_type(self):
		self._configure(order_types={"Dine In": 0, "Take Away": 1})
		with self.assertRaises(frappe.ValidationError):
			self.open_real_session(table=True)
		_raw, ctx = self.open_real_session(table=False)
		self.assertEqual(ctx["order_type"], "Take Away")

	def test_duplicate_order_type_rows_rejected(self):
		with self.assertRaises(frappe.ValidationError):
			self._configure(order_types={"Delivery": 1})
			doc = frappe.get_doc("URY Self Ordering Profile", self.profile)
			doc.append("order_types", {"order_type": "Delivery", "enabled": 1})
			doc.save(ignore_permissions=True)

	def test_web_session_refused_unless_web_ordering_enabled(self):
		with self.assertRaises(frappe.ValidationError):
			open_web_session(self.profile, "Take Away")

	def test_web_take_away_session(self):
		self._configure(web=True)
		ctx = open_web_session(self.profile, "Take Away")
		self.assertEqual(ctx["source"], "Web")
		self.assertEqual(ctx["order_type"], "Take Away")
		self.assertIsNone(ctx["table"])
		doc = self.session_doc(ctx["session"])
		self.assertEqual((doc.source, doc.order_type, doc.table), ("Web", "Take Away", None))
		self.assertEqual(get_customer_menu(ctx["session"])["name"], self.a["menu"])

	def test_web_delivery_needs_the_order_type_enabled(self):
		self._configure(web=True)
		with self.assertRaises(frappe.ValidationError):
			open_web_session(self.profile, "Delivery")

		self._configure(web=True, order_types={"Take Away": 1, "Delivery": 1})
		with delivery_hook():
			ctx = open_web_session(self.profile, "Delivery")
		self.assertEqual(self.session_doc(ctx["session"]).order_type, "Delivery")
		# Delivery uses the branch's default menu, same as Take Away.
		self.assertEqual(get_customer_menu(ctx["session"])["name"], self.a["menu"])
		self.assertEqual(
			get_customer_product(ctx["session"], self.a["item"])["item_code"], self.a["item"]
		)

	def test_delivery_refused_without_a_resolve_hook(self):
		self._configure(web=True, order_types={"Take Away": 1, "Delivery": 1})
		with self.assertRaisesRegex(frappe.ValidationError, "Delivery ordering is not available"):
			open_web_session(self.profile, "Delivery")
		# a Delivery session that already exists cannot order either
		raw, _doc = self.insert_session_at_state(table=False, source="Web", order_type="Delivery")
		with self.assertRaisesRegex(frappe.ValidationError, "Delivery ordering is not available"):
			add_customer_items(raw, [{"item": self.a["item"], "qty": 1}])
		with delivery_hook():
			with self.assertRaises(frappe.ValidationError) as ctx:
				add_customer_items(raw, [])
			self.assertNotIn("not available", str(ctx.exception))

	def test_order_type_disabled_after_session_opened_is_refused(self):
		self._configure(web=True)
		ctx = open_web_session(self.profile, "Take Away")
		self._configure(web=True, order_types={"Dine In": 1})
		with self.assertRaisesRegex(frappe.ValidationError, "not enabled"):
			add_customer_items(ctx["session"], [{"item": self.a["item"], "qty": 1}])

	def test_context_reports_the_stored_order_type(self):
		raw, _doc = self.insert_session_at_state(table=False, source="Web", order_type="Take Away")
		self.assertEqual(self.session_doc(raw).order_type, "Take Away")
		_raw, ctx = self.open_real_session(table=False)
		self.assertEqual(ctx["order_type"], "Take Away")

	def test_web_session_cannot_be_dine_in(self):
		self._configure(web=True, order_types={"Dine In": 1, "Take Away": 1})
		with self.assertRaises(frappe.ValidationError):
			open_web_session(self.profile, "Dine In")

	def test_web_session_resolves_by_branch(self):
		self._configure(web=True)
		ctx = open_web_session(self.a["branch"], "Take Away")
		self.assertEqual(self.session_doc(ctx["session"]).ordering_profile, self.profile)

	def test_web_session_unknown_target_refused(self):
		with self.assertRaises(frappe.ValidationError):
			open_web_session("No Such Profile", "Take Away")

	def test_web_session_token_is_not_a_qr_token(self):
		"""The session token is random, not derived from the QR signing
		secret, so it cannot open a session through get_ordering_context."""
		self._configure(web=True)
		ctx = open_web_session(self.profile, "Take Away")
		with self.assertRaises(frappe.PermissionError):
			get_ordering_context(token=ctx["session"])

	def test_open_web_session_is_rate_limited(self):
		self._configure(web=True)
		target = f"rate-limit-{frappe.generate_hash(length=8)}"
		frappe.conf.ury_web_session_rate_limit = 2
		previous_request = getattr(frappe.local, "request", None)
		frappe.local.request = MagicMock(method="POST")
		frappe.local.request_ip = "203.0.113.7"
		frappe.local.form_dict = frappe._dict(profile_or_branch=target)
		try:
			for _i in range(2):
				with self.assertRaises(frappe.ValidationError):
					open_web_session(target, "Take Away")  # unknown target, but counted
			with self.assertRaises(frappe.RateLimitExceededError):
				open_web_session(target, "Take Away")
		finally:
			frappe.local.request = previous_request
			frappe.conf.pop("ury_web_session_rate_limit", None)
			frappe.local.form_dict = frappe._dict()

	def test_rate_limit_is_keyed_on_the_resolved_profile(self):
		"""The profile name and its branch name reach one profile, so they
		share one counter and cannot be alternated to double the limit."""
		self._configure(web=True)
		frappe.conf.ury_web_session_rate_limit = 2
		previous_request = getattr(frappe.local, "request", None)
		frappe.local.request = MagicMock(method="POST")
		frappe.local.request_ip = f"2001:db8::{frappe.generate_hash(length=6)}"  # fresh counter each run
		try:
			for target in (self.profile, self.a["branch"]):
				frappe.local.form_dict = frappe._dict(profile_or_branch=target)
				open_web_session(target, "Take Away")
			frappe.local.form_dict = frappe._dict(profile_or_branch=self.profile)
			with self.assertRaises(frappe.RateLimitExceededError):
				open_web_session(self.profile, "Take Away")
		finally:
			frappe.local.request = previous_request
			frappe.conf.pop("ury_web_session_rate_limit", None)
			frappe.local.form_dict = frappe._dict()


# ---------------------------------------------------------------------------
# add_customer_items: session lock, idempotency key, rate limit
# ---------------------------------------------------------------------------

# Run in a separate process (own DB connection, own transaction) so two calls
# really overlap. Waits for a shared start time, then places the order.
_ORDER_WORKER = """
import contextlib, json, sys, time
from unittest.mock import patch
import frappe
from ury.ury.api.self_ordering import add_customer_items

site, sites_path, session, item, key, start_at = sys.argv[1:7]
no_lock = "nolock" in sys.argv[7:]
with_hook = "hook" in sys.argv[7:]
frappe.init(site=site, sites_path=sites_path)
frappe.connect()
frappe.set_user("Guest")
# A plain read, as every real request makes (site settings, user) before the
# endpoint runs: it fixes this transaction's snapshot at the start time, long
# before the call waits on the other worker's lock.
frappe.db.get_value("System Settings", "System Settings", "time_zone")
time.sleep(max(0, float(start_at) - time.time()))
try:
	# KOT routing needs kitchen setup these fixtures do not have; it is not
	# what is under test.
	from ury.ury.api.test_self_ordering_session_endpoints import site_hooks_off
	patches = [patch("ury.ury.api.self_ordering.kot_execute"), site_hooks_off()]
	if no_lock:
		patches.append(patch("ury.ury.api.self_ordering._lock_session", lambda token: None))
	with contextlib.ExitStack() as stack:
		for p in patches:
			stack.enter_context(p)
		if with_hook:
			from ury.ury.api.test_self_ordering_session_endpoints import resolve_hooks
			stack.enter_context(resolve_hooks("customer_creating_resolver"))
		out = add_customer_items(session, [{"item": item, "qty": 1}], idempotency_key=key or None)
	frappe.db.commit()
	print("RESULT " + json.dumps({"invoice": out["invoice"], "rows": len(out["items"])}))
except Exception as e:
	frappe.db.rollback()
	print("RESULT " + json.dumps({"error": type(e).__name__ + ": " + str(e)}))
"""


# Holds the lock of one session until it is told to stop.
_LOCK_WORKER = """
import sys
import frappe
from ury.ury.api.self_ordering import _lock_session
frappe.init(site=sys.argv[1], sites_path=sys.argv[2])
frappe.connect()
_lock_session(sys.argv[3])
print("LOCKED", flush=True)
sys.stdin.readline()
"""


class SelfOrderPlacingFixtures(SelfOrderingSessionFixtures):
	"""Adds an open POS shift for restaurant A and a place() helper that
	orders its dish."""

	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		# Invoices can only be saved while the POS Profile has an open shift,
		# and ERPNext rejects a shift that started on an earlier day, so a
		# shift left over from a previous day is re-dated to now.
		stale = frappe.get_all(
			"POS Opening Entry",
			filters={"pos_profile": cls.a["pos_profile"], "status": "Open", "docstatus": 1},
			fields=["name", "period_start_date"],
		)
		for old in stale:
			if getdate(old.period_start_date) != getdate():
				frappe.db.set_value(
					"POS Opening Entry",
					old.name,
					{"period_start_date": now_datetime(), "posting_date": frappe.utils.today()},
				)
				frappe.db.commit()
		if not frappe.db.exists(
			"POS Opening Entry", {"pos_profile": cls.a["pos_profile"], "status": "Open", "docstatus": 1}
		):
			entry = frappe.get_doc({
				"doctype": "POS Opening Entry",
				"pos_profile": cls.a["pos_profile"],
				"company": cls.company,
				"branch": cls.a["branch"],
				"user": "Administrator",
				"period_start_date": now_datetime(),
				"posting_date": frappe.utils.today(),
				"balance_details": [{"mode_of_payment": cls.mode_of_payment, "opening_amount": 0}],
			})
			# The branch comes from the session user's branch mapping, which
			# Administrator does not have; the shift is looked up by profile.
			entry.flags.ignore_mandatory = True
			entry.insert(ignore_permissions=True)
			entry.submit()
			frappe.db.commit()

	def place(self, raw, key=None):
		with patch("ury.ury.api.self_ordering.kot_execute"):
			return add_customer_items(raw, [{"item": self.a["item"], "qty": 1}], idempotency_key=key)


class TestAddCustomerItemsConcurrency(SelfOrderPlacingFixtures):
	def run_in_parallel(self, raw, keys, extra_args=()):
		start_at = time.time() + 6
		env = dict(os.environ, PYTHONPATH=os.pathsep.join(sys.path))
		procs = [
			subprocess.Popen(
				[sys.executable, "-c", _ORDER_WORKER, frappe.local.site, frappe.local.sites_path,
				 raw, self.a["item"], key, str(start_at), *extra_args],
				stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
			)
			for key in keys
		]
		results = []
		for proc in procs:
			out, err = proc.communicate(timeout=180)
			lines = [line for line in out.splitlines() if line.startswith("RESULT ")]
			self.assertTrue(lines, f"worker gave no result: {err[-2000:]}")
			results.append(json.loads(lines[-1][len("RESULT "):]))
		return results

	def test_same_idempotency_key_returns_the_same_order(self):
		raw, _ctx = self.open_real_session(table=False)
		first = self.place(raw, key="tap-1")
		again = self.place(raw, key="tap-1")
		self.assertEqual(first["invoice"], again["invoice"])
		self.assertEqual(len(again["items"]), 1, "the repeated call must not add items")

	def test_new_idempotency_key_adds_to_the_running_order(self):
		raw, _ctx = self.open_real_session(table=False)
		first = self.place(raw, key="tap-1")
		second = self.place(raw, key="tap-2")
		self.assertEqual(first["invoice"], second["invoice"])
		self.assertEqual(len(second["items"]), 2)

	def test_parallel_calls_on_one_session_create_one_invoice(self):
		raw, _ctx = self.open_real_session(table=False)
		frappe.db.commit()
		results = self.run_in_parallel(raw, keys=["", ""])
		self.assertTrue(all("invoice" in r for r in results), results)
		self.assertEqual(len({r["invoice"] for r in results}), 1, results)
		self.assertEqual(
			frappe.db.count("POS Invoice", {"custom_ordering_session": self.session_doc(raw).name}), 1
		)

	def test_parallel_calls_with_the_same_key_and_a_hook_that_writes_place_the_order_once(self):
		raw, _ctx = self.open_real_session(table=False)
		frappe.db.commit()
		before = frappe.db.count("Customer", {"customer_name": ["like", "Hook Race %"]})
		results = self.run_in_parallel(raw, keys=["double-tap", "double-tap"], extra_args=("hook",))
		self.assertTrue(all("invoice" in r for r in results), results)
		self.assertEqual(len({r["invoice"] for r in results}), 1, results)
		self.assertEqual({r["rows"] for r in results}, {1}, results)
		frappe.db.commit()  # a fresh snapshot: the workers committed after `before` was read
		self.assertEqual(
			frappe.db.count("POS Invoice", {"custom_ordering_session": self.session_doc(raw).name}), 1
		)
		# the second tap returns the first order before the hook runs again
		self.assertEqual(frappe.db.count("Customer", {"customer_name": ["like", "Hook Race %"]}), before + 1)

	def test_parallel_calls_without_the_lock_create_two_invoices(self):
		"""Negative check: the parallel test above only proves something if
		the calls really race, which they do once the lock is removed."""
		raw, _ctx = self.open_real_session(table=False)
		frappe.db.commit()
		results = self.run_in_parallel(raw, keys=["", ""], extra_args=("nolock",))
		invoices = frappe.db.count("POS Invoice", {"custom_ordering_session": self.session_doc(raw).name})
		self.assertTrue(invoices > 1 or any("error" in r for r in results), results)

	def test_lock_session_refuses_an_unknown_token(self):
		with self.assertRaises(frappe.PermissionError):
			_lock_session("no-such-token")
		with self.assertRaises(frappe.PermissionError):
			_lock_session(None)
		raw, _ctx = self.open_real_session(table=False)
		self.assertEqual(_lock_session(raw), self.session_doc(raw).name)

	def test_one_guests_lock_does_not_hold_up_another_guest(self):
		first, second = self.open_real_session(table=False)[0], self.open_real_session(table=False)[0]
		env = dict(os.environ, PYTHONPATH=os.pathsep.join(sys.path))
		worker = subprocess.Popen(
			[sys.executable, "-c", _LOCK_WORKER, frappe.local.site, frappe.local.sites_path, first],
			stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
		)
		try:
			self.assertEqual(worker.stdout.readline().strip(), "LOCKED")
			frappe.db.sql("set session innodb_lock_wait_timeout = 2")
			self.assertEqual(_lock_session(second), self.session_doc(second).name)
			with self.assertRaises(frappe.QueryTimeoutError):
				_lock_session(first)
		finally:
			frappe.db.rollback()
			frappe.db.sql("set session innodb_lock_wait_timeout = default")
			worker.communicate("done\n", timeout=60)

	def test_same_key_with_different_items_is_refused(self):
		raw, _ctx = self.open_real_session(table=False)
		self.place(raw, key="tap-1")
		with self.assertRaises(frappe.ValidationError):
			add_customer_items(raw, [{"item": self.a["item"], "qty": 2}], idempotency_key="tap-1")
		self.assertEqual(len(get_customer_order(raw)["items"]), 1)

	def test_a_lost_reply_can_be_looked_up_by_its_key(self):
		raw, _ctx = self.open_real_session(table=False)
		sent, other = [[{"item": self.a["item"], "qty": qty}] for qty in (1, 2)]
		self.assertIsNone(get_customer_order(raw, idempotency_key="tap-1", items=sent)["received"])
		placed = self.place(raw, key="tap-1")
		found = get_customer_order(raw, idempotency_key="tap-1", items=json.dumps(sent))
		self.assertEqual((found["received"], found["invoice"]), ("same", placed["invoice"]))
		self.assertEqual(found["charges"], placed["charges"])
		self.assertEqual(get_customer_order(raw, idempotency_key="tap-1", items=other)["received"], "different")
		self.assertIsNone(get_customer_order(raw, idempotency_key="tap-2", items=sent)["received"])
		self.assertNotIn("received", get_customer_order(raw))
		self.assertEqual(len(get_customer_order(raw)["items"]), 1, "looking up must not order")

	def test_a_session_given_up_after_a_lost_reply_takes_no_late_order(self):
		sent = [{"item": self.a["item"], "qty": 1}]
		for earlier_round in (False, True):
			with self.subTest(earlier_round=earlier_round):
				raw, _ctx = self.open_real_session(table=False)
				placed = self.place(raw, key="round-1") if earlier_round else None
				# an ordinary look-up, before sending again, leaves the session open
				self.assertIsNone(get_customer_order(raw, idempotency_key="late", items=sent)["received"])
				self.assertEqual(self.session_doc(raw).status, "Active")
				given_up = get_customer_order(raw, idempotency_key="late", items=sent, close_if_missing=1)
				self.assertIsNone(given_up["received"])
				self.assertEqual(self.session_doc(raw).status, "Closed")
				with self.assertRaises(frappe.PermissionError):
					self.place(raw, key="late")
				self.assertEqual(self.session_doc(raw).invoice, placed and placed["invoice"])
		# an order that did arrive keeps its session
		raw, _ctx = self.open_real_session(table=False)
		self.place(raw, key="tap-1")
		for qty, received in ((1, "same"), (2, "different")):
			items = [{"item": self.a["item"], "qty": qty}]
			found = get_customer_order(raw, idempotency_key="tap-1", items=items, close_if_missing=1)
			self.assertEqual((found["received"], self.session_doc(raw).status), (received, "Active"))

	def test_the_lookup_waits_for_an_order_in_progress(self):
		raw, _ctx = self.open_real_session(table=False)
		frappe.db.commit()
		env = dict(os.environ, PYTHONPATH=os.pathsep.join(sys.path))
		worker = subprocess.Popen(
			[sys.executable, "-c", _LOCK_WORKER, frappe.local.site, frappe.local.sites_path, raw],
			stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
		)
		try:
			self.assertEqual(worker.stdout.readline().strip(), "LOCKED")
			frappe.db.sql("set session innodb_lock_wait_timeout = 2")
			with self.assertRaises(frappe.QueryTimeoutError):
				get_customer_order(raw, idempotency_key="tap-1", items=[])
		finally:
			frappe.db.rollback()
			frappe.db.sql("set session innodb_lock_wait_timeout = default")
			worker.communicate("done\n", timeout=60)

	def test_same_key_with_the_lines_in_another_order_is_the_same_order(self):
		raw, _ctx = self.open_real_session(table=False)
		lines = [{"item": self.a["item"], "qty": 1}, {"item": self.a["item"], "qty": 2, "comment": "no ice"}]
		with patch("ury.ury.api.self_ordering.kot_execute"):
			add_customer_items(raw, lines, idempotency_key="tap-1")
			again = add_customer_items(raw, lines[::-1], idempotency_key="tap-1")
		self.assertEqual(len(again["items"]), 2)

	def test_key_longer_than_the_limit_is_refused_not_truncated(self):
		raw, _ctx = self.open_real_session(table=False)
		with self.assertRaises(frappe.ValidationError):
			self.place(raw, key="k" * 141)
		self.place(raw, key="k" * 140)

	def test_only_the_last_key_is_remembered(self):
		raw, _ctx = self.open_real_session(table=False)
		self.place(raw, key="tap-1")
		self.place(raw, key="tap-2")
		again = self.place(raw, key="tap-1")  # no longer the last key: a new order
		self.assertEqual(len(again["items"]), 3)

	def test_parallel_calls_with_the_same_key_place_the_order_once(self):
		raw, _ctx = self.open_real_session(table=False)
		frappe.db.commit()
		results = self.run_in_parallel(raw, keys=["double-tap", "double-tap"])
		self.assertTrue(all("invoice" in r for r in results), results)
		self.assertEqual({r["rows"] for r in results}, {1}, results)
		self.assertEqual(len({r["invoice"] for r in results}), 1, results)

	def test_orders_are_rate_limited_per_session(self):
		raw, _ctx = self.open_real_session(table=False)
		frappe.conf.ury_self_order_rate_limit = 3
		previous_request = getattr(frappe.local, "request", None)
		frappe.local.request = MagicMock(method="POST")
		frappe.local.request_ip = f"2001:db8::{frappe.generate_hash(length=6)}"
		frappe.local.form_dict = frappe._dict(session=raw)
		try:
			for n in range(3):
				self.place(raw, key=f"k{n}")
			with self.assertRaises(frappe.RateLimitExceededError):
				self.place(raw, key="k3")
			token_hash = hashlib.sha256(raw.encode()).hexdigest()
			self.assertEqual(frappe.form_dict["_session_hash"], token_hash[:32])
			self.assertFalse([k for k in frappe.cache.keys("*rl:*") if raw.encode() in k])
		finally:
			frappe.local.request = previous_request
			frappe.conf.pop("ury_self_order_rate_limit", None)
			frappe.local.form_dict = frappe._dict()


# ---------------------------------------------------------------------------
# get_customer_order_status
# ---------------------------------------------------------------------------

# One sender on a table, in its own process and connection. The pause after the
# open-invoice lookup makes the two sends overlap every time.
_TABLE_WORKER = """
import json, sys, time
from unittest.mock import patch
import frappe
from ury.ury.api import self_ordering
from ury.ury.api.test_self_ordering_session_endpoints import site_hooks_off
from ury.ury.doctype.ury_order import ury_order

site, sites_path, who, args = sys.argv[1:5]
args = json.loads(args)
frappe.init(site=site, sites_path=sites_path)
frappe.connect()
frappe.set_user("Administrator" if who == "staff" else "Guest")
if args.get("no_snapshot_isolation"):
	frappe.db.sql("set session innodb_snapshot_isolation = OFF")
frappe.db.get_value("System Settings", "System Settings", "time_zone")
real = ury_order._resolve_or_create_pos_invoice

def slow_lookup(*a, **kw):
	found = real(*a, **kw)
	time.sleep(2)
	return found

print("READY", flush=True)
sys.stdin.readline()
try:
	with patch.object(ury_order, "_resolve_or_create_pos_invoice", slow_lookup), patch.object(
		self_ordering, "_resolve_or_create_pos_invoice", slow_lookup
	), patch.object(ury_order, "kot_execute"), patch.object(self_ordering, "kot_execute"), patch.object(
		ury_order, "getBranch", lambda: args["branch"]
	), patch.object(ury_order, "_require_open_cashier_session"), site_hooks_off():
		line = [{"item": args["item"], "item_name": args["item"], "qty": 1}]
		if who == "staff":
			out = ury_order.sync_order(
				items=line, cashier="Administrator", owner="Administrator", mode_of_payment=args["mode"],
				customer=args["customer"], no_of_pax=2, last_invoice=None, waiter="Administrator",
				pos_profile=args["pos_profile"], table=args["table"], order_type="Dine In",
			)
			result = {"invoice": out.get("name"), "status": out.get("status")}
		else:
			line = [{"item": args["item"], "qty": 1}]
			result = {"invoice": self_ordering.add_customer_items(args["session"], line)["invoice"]}
	frappe.db.commit()
except Exception as e:
	frappe.db.rollback()
	result = {"error": type(e).__name__ + ": " + str(e)}
print("RESULT " + json.dumps(result))
"""


class TableFixtures(SelfOrderPlacingFixtures):
	def setUp(self):
		super().setUp()
		self.clear_table()
		self.addCleanup(self.clear_table)

	def clear_table(self):
		frappe.db.rollback()
		for name in self.open_invoices():
			frappe.delete_doc("POS Invoice", name, force=True, ignore_permissions=True)
		frappe.db.set_value("URY Table", self.a["table"], {"occupied": 0, "latest_invoice_time": None})
		frappe.db.commit()

	def open_invoices(self):
		return frappe.get_all("POS Invoice", {"restaurant_table": self.a["table"], "docstatus": 0}, pluck="name")


class TestGuestsAndStaffOnOneTable(TableFixtures):
	def send_together(self, *senders, **extra):
		"""Run the senders ("staff" or a guest's session token) at one moment."""
		frappe.db.commit()
		env = dict(os.environ, PYTHONPATH=os.pathsep.join(sys.path))
		procs = []
		for sender in senders:
			args = dict(self.a, mode=self.mode_of_payment, session=sender, **extra)
			procs.append(subprocess.Popen(
				[sys.executable, "-c", _TABLE_WORKER, frappe.local.site, frappe.local.sites_path,
				 "staff" if sender == "staff" else "guest", json.dumps(args)],
				stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
			))
		for proc in procs:
			self.assertEqual(proc.stdout.readline().strip(), "READY")
		for proc in procs:
			proc.stdin.write("go\n")
			proc.stdin.flush()
		results = []
		for proc in procs:
			out, err = proc.communicate(timeout=180)
			lines = [line for line in out.splitlines() if line.startswith("RESULT ")]
			self.assertTrue(lines, f"worker gave no result: {err[-2000:]}")
			results.append(json.loads(lines[-1][len("RESULT "):]))
		frappe.db.commit()
		return results

	def assert_one_order(self, results):
		self.assertEqual(len(self.open_invoices()), 1, results)
		self.assertTrue(any(r.get("invoice") for r in results), results)
		for result in results:
			if "error" in result:
				# The later guest is told about the running order, never a database error.
				self.assertRegex(result["error"], "already has an order in progress|Enter the table code", results)

	def test_guest_and_staff_create_one_invoice(self):
		for isolation_off in (False, True):
			with self.subTest(no_snapshot_isolation=isolation_off):
				self.clear_table()
				raw = self.open_real_session()[0]
				self.assert_one_order(self.send_together(raw, "staff", no_snapshot_isolation=isolation_off))

	def test_two_guests_create_one_invoice(self):
		for isolation_off in (False, True):
			with self.subTest(no_snapshot_isolation=isolation_off):
				self.clear_table()
				first, second = self.open_real_session()[0], self.open_real_session()[0]
				self.assert_one_order(self.send_together(first, second, no_snapshot_isolation=isolation_off))


class TestAskingForTheTablesBill(TableFixtures):
	"""A guest without an order of their own asks for the bill, or to pack the leftovers."""

	def setUp(self):
		super().setUp()
		settings = patch("ury.ury.api.self_ordering_table.settings_for",
			return_value=frappe._dict(enable_pack_leftovers=1, enable_request_assistance=1))
		settings.start()
		self.addCleanup(settings.stop)

	def clear_table(self):
		super().clear_table()
		frappe.db.delete("URY Service Request", {"table": self.a["table"]})
		frappe.db.set_value("URY Self Ordering Profile", self.a["profile"], "table_join_policy", "Open")
		frappe.db.commit()

	def asks(self):
		return request_bill, request_pack_leftovers

	def requests(self):
		return frappe.get_all("URY Service Request", {"table": self.a["table"]}, ["name", "invoice", "session"])

	def assert_refused(self, raw, text, code="NO_ACTIVE_ORDER"):
		for ask in self.asks():
			with self.subTest(ask=ask.__name__):
				with self.assertRaisesRegex(frappe.ValidationError, text) as refusal:
					ask(raw)
				self.assertEqual(refusal.exception.code, code)
				if code != "JOIN_APPROVAL_REQUIRED":
					self.assertEqual(frappe.local.response.pop("error_code"), code)
		self.assertEqual(self.requests(), [])
		translations = frappe.translate.get_translations_from_csv("ar", "ury")
		if code != "JOIN_APPROVAL_REQUIRED":
			self.assertTrue(translations.get(str(refusal.exception)), "no Arabic text")

	def test_a_guest_who_joined_again_and_one_who_has_not_ordered(self):
		bill = self.place(self.open_real_session()[0])["invoice"]
		for ask in self.asks():
			with self.subTest(ask=ask.__name__):
				frappe.db.delete("URY Service Request", {"table": self.a["table"]})
				first, second = self.open_real_session()[0], self.open_real_session()[0]
				answer = ask(first)
				self.assertEqual(set(answer), {"status", "request"})
				self.assertEqual(answer["status"], "Requested")
				self.assertEqual(ask(second), {"status": "Already Requested", "request": answer["request"]})
				self.assertEqual([row.invoice for row in self.requests()], [bill])
				# They learn nothing of the order.
				self.assertIsNone(get_customer_order(first)["invoice"])
				self.assertEqual(get_customer_order(first)["items"], [])
				self.assertIsNone(get_order_status(first)["invoice"])

	def test_two_guests_at_the_same_moment_make_one_request(self):
		self.place(self.open_real_session()[0])
		guests = [self.open_real_session()[0], self.open_real_session()[0]]
		frappe.db.commit()
		start_at = str(time.time() + 6)
		env = dict(os.environ, PYTHONPATH=os.pathsep.join(sys.path))
		procs = [subprocess.Popen(
			[sys.executable, "-c", _BILL_WORKER, frappe.local.site, frappe.local.sites_path, raw, start_at],
			stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env) for raw in guests]
		out = [proc.communicate(timeout=120) for proc in procs]
		frappe.db.commit()
		self.assertEqual(len(self.requests()), 1, out)

	def test_no_open_bill(self):
		self.assert_refused(self.open_real_session()[0], "No active order for this table")

	def test_a_session_from_before_the_bill(self):
		leftover = self.open_real_session()[0]
		self.place(self.open_real_session()[0])
		self.assert_refused(leftover, "scan the table code again", "TABLE_SCAN_AGAIN")

	def test_a_session_from_before_the_bill_was_moved_here(self):
		bill = self.place(self.open_real_session()[0])["invoice"]
		other = frappe.get_all("URY Table", {"name": ["!=", self.a["table"]]}, pluck="name", limit=1)[0]
		doc = frappe.get_doc("POS Invoice", bill)
		doc.restaurant_table = other
		doc.save(ignore_permissions=True, ignore_version=False)
		leftover = self.open_real_session()[0]
		self.assert_refused(leftover, "No active order for this table")  # the bill of another table
		doc.restaurant_table = self.a["table"]
		doc.save(ignore_permissions=True, ignore_version=False)
		self.assert_refused(leftover, "scan the table code again", "TABLE_SCAN_AGAIN")
		self.assertEqual(request_bill(self.open_real_session()[0])["status"], "Requested")

	def merge(self, guests_at, bill_at):
		"""The till's own merge of a free table into the one with the bill."""
		from ury.ury.doctype.ury_order.ury_order import merge_tables_batch

		frappe.db.set_value("URY Table", guests_at, "occupied", 0)
		merge_tables_batch(bill_at, [guests_at])

	def second_table(self, where="next door"):
		name = f"{self.a['table']} {where}"
		if not frappe.db.exists("URY Table", name):
			doc = frappe.copy_doc(frappe.get_doc("URY Table", self.a["table"]))
			doc.name = name
			doc.table_name = name
			doc.insert(ignore_permissions=True, set_name=name)
		self.addCleanup(self.remove_table, name)
		return name

	def remove_table(self, name):
		frappe.db.set_value("URY Table", self.a["table"], {"merged_with": None, "merged_at": None})
		frappe.db.delete("URY Service Request", {"table": name})
		frappe.db.delete("URY Ordering Session", {"table": name})
		frappe.db.delete("POS Invoice", {"restaurant_table": name, "docstatus": 0})
		frappe.db.delete("URY Table", {"name": name})
		frappe.db.commit()

	def test_a_table_merged_into_the_bills_table(self):
		other = self.second_table()
		guest = get_ordering_context(token=generate_qr_token(self.a["profile"], other))["session"]
		bill = self.place(self.open_real_session()[0])["invoice"]
		later = get_ordering_context(token=generate_qr_token(self.a["profile"], other))["session"]
		self.merge(other, self.a["table"])
		self.assertEqual(frappe.db.get_value("POS Invoice", bill, "custom_merged_tables"), other)
		for raw in (guest, later):
			self.assert_refused(raw, "scan the table code again", "TABLE_SCAN_AGAIN")
		# A new scan after the merge works, for a guest who has not ordered.
		again = get_ordering_context(token=generate_qr_token(self.a["profile"], other))["session"]
		asked = request_bill(again)
		self.assertEqual(asked["status"], "Requested")
		self.assertEqual(frappe.db.get_value("URY Service Request", asked["request"], "table"), other)
		# Guests at the bill's own table are not affected.
		self.assertEqual(request_bill(self.open_real_session()[0])["request"], asked["request"])

	def test_unmerging_forgets_the_time_of_the_merge(self):
		from ury.ury.doctype.ury_order.ury_order import unmerge_tables

		other = self.second_table()
		self.merge(other, self.a["table"])
		times = lambda: [frappe.db.get_value("URY Table", t, "merged_at") for t in (self.a["table"], other)]
		self.assertTrue(all(times()))
		unmerge_tables(other)
		self.assertEqual(times(), [None, None])

	def test_a_third_table_joining_a_merged_pair(self):
		second, third = self.second_table(), self.second_table("by the window")
		scan = lambda table: get_ordering_context(token=generate_qr_token(self.a["profile"], table))["session"]
		self.place(self.open_real_session()[0])
		self.merge(second, self.a["table"])
		first_time = frappe.db.get_value("URY Table", second, "merged_at")
		at_second, at_third = scan(second), scan(third)
		self.merge(third, self.a["table"])

		# The pair keeps its time, so a guest who scanned between the two merges is not asked again.
		self.assertEqual(frappe.db.get_value("URY Table", second, "merged_at"), first_time)
		self.assertEqual(request_bill(at_second)["status"], "Requested")
		frappe.db.delete("URY Service Request", {"table": second})
		self.assert_refused(at_third, "scan the table code again", "TABLE_SCAN_AGAIN")
		self.assertEqual(request_bill(scan(third))["status"], "Requested")

	def test_tables_merged_before_the_time_was_recorded_get_the_migrate_time(self):
		from ury.patches.v16_0.set_merged_at import execute

		other = self.second_table()
		self.place(self.open_real_session()[0])
		self.merge(other, self.a["table"])
		frappe.db.set_value("URY Table", {"name": ["in", [other, self.a["table"]]]}, "merged_at", None)
		scan = lambda: get_ordering_context(token=generate_qr_token(self.a["profile"], other))["session"]
		before = scan()
		self.assert_refused(before, "scan the table code again", "TABLE_SCAN_AGAIN")

		execute()

		times = [frappe.db.get_value("URY Table", t, "merged_at") for t in (other, self.a["table"])]
		self.assertTrue(all(times))
		self.assert_refused(before, "scan the table code again", "TABLE_SCAN_AGAIN")
		self.assertEqual(request_bill(scan())["status"], "Requested")
		# A second run, and tables that are not merged, are left alone.
		execute()
		self.assertEqual(frappe.db.get_value("URY Table", other, "merged_at"), times[0])
		free = self.second_table("by the window")
		self.assertIsNone(frappe.db.get_value("URY Table", free, "merged_at"))

	def move_bill(self, bill, to):
		"""The till's own move of a bill to a free table."""
		from ury.ury.doctype.ury_order import ury_order

		frappe.db.set_value("URY Table", to, "occupied", 0)
		with patch.object(ury_order, "_has_role", return_value=True), patch.object(ury_order, "change_table_in_kot"):
			ury_order.table_transfer(self.a["table"], to, bill)

	def test_a_move_takes_the_open_requests_along(self):
		other = self.second_table()
		called_first = request_assistance(self.open_real_session()[0])["request"]
		raw = self.open_real_session()[0]
		bill = self.place(raw)["invoice"]
		asked = [called_first] + [ask(raw)["request"] for ask in self.asks()]
		self.move_bill(bill, other)
		for name in asked:
			self.assertEqual(frappe.db.get_value("URY Service Request", name, "table"), other)
		# New guests at the table that was left are not told they already called.
		self.assertEqual(request_assistance(self.open_real_session()[0])["status"], "Requested")

	def test_a_move_leaves_the_calls_of_guests_who_stay(self):
		other = self.second_table()
		raw = self.open_real_session()[0]
		bill = self.place(raw)["invoice"]
		asked = request_bill(raw)["request"]
		# New guests ordered on the table after this bill was printed.
		frappe.db.set_value("POS Invoice", bill, "invoice_printed", 1)
		second = frappe.copy_doc(frappe.get_doc("POS Invoice", bill))
		second.invoice_printed = 0
		second.insert(ignore_permissions=True)
		stays = request_assistance(self.open_real_session()[0])["request"]
		self.move_bill(bill, other)
		table = lambda name: frappe.db.get_value("URY Service Request", name, "table")
		self.assertEqual((table(asked), table(stays)), (other, self.a["table"]))

	def test_a_request_names_the_table_the_guests_were_moved_to(self):
		raw = self.open_real_session()[0]
		bill = self.place(raw)["invoice"]
		other = self.second_table()
		asked_before = request_bill(raw)["request"]
		frappe.db.set_value("POS Invoice", bill, "restaurant_table", other)
		self.assertEqual(request_bill(raw), {"status": "Already Requested", "request": asked_before})
		table = lambda name: frappe.db.get_value("URY Service Request", name, "table")
		self.assertEqual(table(asked_before), other)
		frappe.db.delete("URY Service Request", {"name": asked_before})
		for ask in (*self.asks(), request_assistance):
			with self.subTest(ask=ask.__name__):
				self.assertEqual(table(ask(raw)["request"]), other)

	def test_guests_at_a_merged_table_are_found_at_their_own(self):
		other = self.second_table()
		raw = get_ordering_context(token=generate_qr_token(self.a["profile"], other))["session"]
		bill = self.place(self.open_real_session()[0])["invoice"]
		self.merge(other, self.a["table"])
		frappe.db.set_value("URY Ordering Session", self.session_doc(raw).name, "invoice", bill)
		self.assertEqual(frappe.db.get_value("URY Service Request", request_bill(raw)["request"], "table"), other)

	def test_two_bills_on_the_table(self):
		first = self.place(self.open_real_session()[0])["invoice"]
		# As when new guests order while the bill of the party before is printed and unpaid.
		frappe.db.set_value("POS Invoice", first, "invoice_printed", 1)
		second = frappe.copy_doc(frappe.get_doc("POS Invoice", first))
		second.invoice_printed = 0
		second.insert(ignore_permissions=True)
		self.assertEqual(len(self.open_invoices()), 2)
		self.assert_refused(self.open_real_session()[0], "more than one open bill", "TABLE_SEVERAL_BILLS")
		frappe.db.set_value("POS Invoice", first, "invoice_printed", 0)
		self.assert_refused(self.open_real_session()[0], "more than one open bill", "TABLE_SEVERAL_BILLS")

	def test_a_printed_bill(self):
		bill = self.place(self.open_real_session()[0])["invoice"]
		frappe.db.set_value("POS Invoice", bill, "invoice_printed", 1)
		self.assert_refused(self.open_real_session()[0], "already printed", "TABLE_BILL_PRINTED")

	def test_only_a_session_opened_with_the_table_code(self):
		self.place(self.open_real_session()[0])
		for source in ("Kiosk", "Table Tablet", "Web"):
			raw = self.open_real_session()[0]
			frappe.db.set_value("URY Ordering Session", self.session_doc(raw).name, "source", source)
			with self.subTest(source=source):
				self.assert_refused(raw, "No active order for this table")
		pickup = self.open_real_session(table=False)[0]
		for ask in self.asks():
			with self.assertRaises((frappe.ValidationError, frappe.PermissionError)):
				ask(pickup)
		self.assertEqual(self.requests(), [])

	def test_a_table_that_asks_for_proof_to_join(self):
		self.place(self.open_real_session()[0])
		frappe.db.set_value("URY Self Ordering Profile", self.a["profile"], "table_join_policy", "Staff Approval")
		raw = self.open_real_session()[0]
		self.assert_refused(raw, "ask staff", "JOIN_APPROVAL_REQUIRED")
		approve_join(self.session_doc(raw).name)
		self.assertEqual(request_bill(raw)["status"], "Requested")

	def test_a_settled_order_whose_session_is_still_open(self):
		raw = self.open_real_session()[0]
		bill = self.place(raw)["invoice"]
		frappe.db.set_value("POS Invoice", bill, "docstatus", 1)
		self.addCleanup(frappe.db.set_value, "POS Invoice", bill, "docstatus", 0)
		for ask in self.asks():
			with self.subTest(ask=ask.__name__), self.assertRaises(frappe.PermissionError):
				ask(raw)
		self.assertEqual(self.requests(), [])


class TestGetCustomerOrderStatus(SelfOrderPlacingFixtures):
	def status_as_guest(self, raw):
		"""The endpoint is for guests: read it as one, so a pass cannot
		depend on Administrator's permissions."""
		frappe.set_user("Guest")
		try:
			return get_customer_order_status(raw)
		finally:
			frappe.set_user("Administrator")

	def make_kot(self, invoice, order_status="Ready For Prepare", kot_type="New Order", item=None):
		kot = frappe.get_doc({
			"doctype": "URY KOT",
			"naming_series": "KOT-TEST-.#####",
			"invoice": invoice,
			"type": kot_type,
			"order_status": order_status,
			"date": frappe.utils.today(),
			"kot_items": [{"item": item or self.a["item"], "quantity": 1}],
		})
		kot.flags.ignore_mandatory = True
		kot.flags.ignore_links = True
		kot.insert(ignore_permissions=True)
		return kot

	def test_session_without_order_has_no_stage(self):
		raw, _ctx = self.open_real_session(table=False)
		self.assertEqual(
			self.status_as_guest(raw), {"invoice": None, "stage": None, "items": {}}
		)

	def test_kot_stage_follows_the_kitchen(self):
		raw, _ctx = self.open_real_session(table=False)
		invoice = self.place(raw)["invoice"]
		self.assertEqual(self.status_as_guest(raw)["stage"], "QUEUED")

		kot = self.make_kot(invoice)
		status = self.status_as_guest(raw)
		self.assertEqual(status["invoice"], invoice)
		self.assertEqual(status["items"], {self.a["item"]: "QUEUED"})

		frappe.db.set_value("URY KOT", kot.name, "order_status", "Served")
		status = self.status_as_guest(raw)
		self.assertEqual((status["stage"], status["items"]), ("SERVED", {self.a["item"]: "SERVED"}))

	def test_cancelled_kots_are_ignored(self):
		raw, _ctx = self.open_real_session(table=False)
		invoice = self.place(raw)["invoice"]
		self.make_kot(invoice, kot_type="Cancelled")
		self.assertEqual(self.status_as_guest(raw)["items"], {})
		self.make_kot(invoice, kot_type="Partially cancelled")
		self.assertEqual(self.status_as_guest(raw)["items"], {})

	def test_another_session_cannot_see_this_order(self):
		raw, _ctx = self.open_real_session(table=False)
		self.make_kot(self.place(raw)["invoice"])
		other, _ctx = self.open_real_session(table=False)
		self.assertIsNone(self.status_as_guest(other)["invoice"])

	def test_invalid_session_refused(self):
		with self.assertRaises(frappe.PermissionError):
			self.status_as_guest(frappe.generate_hash(length=64))
		with self.assertRaises(frappe.PermissionError):
			self.status_as_guest(None)

	def test_staff_endpoint_still_refuses_guests(self):
		raw, _ctx = self.open_real_session(table=False)
		invoice = self.place(raw)["invoice"]
		frappe.set_user("Guest")
		try:
			with self.assertRaises(frappe.PermissionError):
				get_order_kot_status(invoice)
		finally:
			frappe.set_user("Administrator")


# ---------------------------------------------------------------------------
# self_ordering_resolve_order hook
# ---------------------------------------------------------------------------

class TestStatusAfterTheBillIsClosed(SelfOrderPlacingFixtures):
	"""Billing an order closes its session. The guest can still follow the
	order until the session expires, but not change it."""

	def test_closed_session_can_be_read_but_not_ordered_on(self):
		raw, _ctx = self.open_real_session(table=False)
		self.place(raw)
		doc = self.session_doc(raw)
		frappe.db.set_value("URY Ordering Session", doc.name, "status", "Closed")
		with self.assertRaises(frappe.PermissionError):  # closed by a new QR code, order still open
			get_order_status(raw)
		frappe.db.set_value("POS Invoice", doc.invoice, "docstatus", 1)
		self.assertEqual(get_order_status(raw)["invoice"], doc.invoice)
		self.assertEqual(get_customer_order_status(raw)["invoice"], doc.invoice)
		self.assertTrue(get_customer_order(raw)["items"])
		with self.assertRaisesRegex(frappe.PermissionError, "closed"):
			self.place(raw)

		frappe.db.set_value("URY Ordering Session", doc.name, "expires_at", "2020-01-01 00:00:00")
		with self.assertRaises(frappe.PermissionError):
			get_order_status(raw)

	def test_a_paid_order_is_never_extended_or_replaced(self):
		raw, _ctx = self.open_real_session(table=False)
		self.place(raw)
		doc = self.session_doc(raw)
		soon = add_to_date(now_datetime(), minutes=3, as_datetime=True).replace(microsecond=0)
		frappe.db.set_value("POS Invoice", doc.invoice, "docstatus", 1)
		frappe.db.set_value("URY Ordering Session", doc.name, {
			"last_activity": add_to_date(now_datetime(), minutes=-20), "expires_at": soon,
		})
		get_order_status(raw)  # the job that closes the session has not run yet
		self.assertEqual(frappe.db.get_value("URY Ordering Session", doc.name, "expires_at"), soon)

		frappe.db.set_value("URY Ordering Session", doc.name, "expires_at", add_to_date(now_datetime(), minutes=-1))
		frappe.local.response.pop("error_code", None)
		with self.assertRaises(frappe.PermissionError):
			self.place(raw)
		self.assertEqual(frappe.local.response.get("error_code"), "SESSION_CLOSED")

	def test_an_expired_session_still_says_whether_an_order_arrived(self):
		"""Asked before the page sends the same cart in a new session."""
		sent = [{"item": self.a["item"], "qty": 1}]
		for status in ("Active", "Expired"):
			with self.subTest(status=status):
				raw, _ctx = self.open_real_session(table=False)
				self.place(raw, key="tap-1")
				frappe.db.set_value("URY Ordering Session", self.session_doc(raw).name, {
					"status": status, "expires_at": add_to_date(now_datetime(), minutes=-1),
				})
				found = get_customer_order(raw, idempotency_key="tap-1", items=sent)
				self.assertEqual((found["received"], found["session_expired"]), ("same", True))
				self.assertTrue(found["items"])
				# Any other key learns nothing about the order, and without one it stays refused.
				other = get_customer_order(raw, idempotency_key="tap-2", items=sent)
				self.assertEqual((other["received"], other["invoice"], other["items"]), (None, None, []))
				with self.assertRaises(frappe.PermissionError):
					get_customer_order(raw)
				with self.assertRaises(frappe.PermissionError):
					self.place(raw, key="tap-2")

	def test_closed_session_without_an_order_is_refused(self):
		raw, _ctx = self.open_real_session(table=False)
		frappe.db.set_value("URY Ordering Session", self.session_doc(raw).name, "status", "Closed")
		with self.assertRaises(frappe.PermissionError):
			get_order_status(raw)


class HookFixtures(SelfOrderPlacingFixtures):
	GENERIC = "Ordering is currently unavailable"

	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		cls.fee_account = frappe.db.get_value(
			"Account", {"company": cls.company, "is_group": 0, "root_type": "Income"}, "name"
		)
		cls.other_account = frappe.db.get_value(
			"Account",
			{"company": cls.company, "is_group": 0, "root_type": "Income", "name": ["!=", cls.fee_account]},
			"name",
		)
		cls.customer_one = make_customer(customer_name="Hook Customer One").name
		cls.customer_two = make_customer(customer_name="Hook Customer Two").name

	def setUp(self):
		super().setUp()
		HOOK.update(fn=None, calls=[])
		self.addCleanup(HOOK.update, fn=None, calls=[])
		self.addCleanup(self._reset_profile)
		doc = frappe.get_doc("URY Self Ordering Profile", self.a["profile"])
		doc.enable_web_ordering = 1
		# earlier tests leave open Web drafts behind: keep the cap out of the way
		doc.max_open_web_orders = 100000
		doc.set("order_types", [
			{"order_type": "Dine In", "enabled": 1},
			{"order_type": "Take Away", "enabled": 1},
			{"order_type": "Delivery", "enabled": 1},
		])
		doc.save(ignore_permissions=True)

	def _reset_profile(self):
		doc = frappe.get_doc("URY Self Ordering Profile", self.a["profile"])
		doc.set("order_types", [])
		doc.enable_web_ordering = 0
		doc.save(ignore_permissions=True)
		# add_customer_items commits, so the profile settings a test made
		# would otherwise outlive it.
		frappe.db.commit()

	def hook(self, fn):
		HOOK["fn"] = fn
		return resolve_hooks("hook_under_test")

	def web_session(self, mode="Take Away"):
		with resolve_hooks("noop_resolver"):
			return open_web_session(self.a["profile"], mode)["session"]

	def order(self, raw, key=None, qty=1):
		with patch("ury.ury.api.self_ordering.kot_execute") as kot:
			out = add_customer_items(raw, [{"item": self.a["item"], "qty": qty}], idempotency_key=key)
		return out, kot

	def invoice(self, out):
		return frappe.get_doc("POS Invoice", out["invoice"])

class TestResolveHook(HookFixtures):
	# -- no hook / which hook ------------------------------------------------

	def test_no_hook_leaves_orders_as_they_are(self):
		raw = self.web_session()
		invoice = self.invoice(self.order(raw)[0])
		self.assertEqual(invoice.order_type, "Take Away")
		self.assertEqual(len([t for t in invoice.taxes if t.charge_type == "Actual"]), 0)
		self.assertEqual(invoice.customer, self.a["customer"])

	def test_hook_returning_none_changes_nothing(self):
		raw = self.web_session()
		with self.hook(lambda *a: None):
			invoice = self.invoice(self.order(raw)[0])
		self.assertEqual(invoice.customer, self.a["customer"])
		self.assertEqual(HOOK["calls"][0]["stage"], "order")

	def test_last_registered_hook_wins(self):
		raw = self.web_session()
		HOOK["fn"] = lambda *a: {"customer": self.customer_one}
		with resolve_hooks("hook_under_test", "noop_resolver"):
			self.assertEqual(self.invoice(self.order(raw)[0]).customer, self.a["customer"])
		raw = self.web_session()
		with resolve_hooks("noop_resolver", "hook_under_test"):
			self.assertEqual(self.invoice(self.order(raw)[0]).customer, self.customer_one)

	def test_hook_receives_session_profile_payload_and_stage(self):
		raw = self.web_session()
		frappe.local.form_dict = frappe._dict(
			cmd="x", session=raw, items="[]", idempotency_key="k", address="12 Road", _session_hash="h",
		)
		try:
			with self.hook(lambda *a: None):
				self.order(raw, key="k")
		finally:
			frappe.local.form_dict = frappe._dict()
		call = HOOK["calls"][0]
		self.assertEqual(call["stage"], "order")
		self.assertEqual(call["payload"], {"address": "12 Road"})
		self.assertEqual(call["session"].name, self.session_doc(raw).name)
		self.assertEqual(call["profile"].name, self.a["profile"])

	# -- open stage ----------------------------------------------------------

	def test_open_stage_may_set_the_order_type(self):
		with self.hook(lambda *a: {"order_type": "Delivery", "customer": self.customer_one}):
			ctx = open_web_session(self.a["profile"], "Take Away")
		self.assertEqual(HOOK["calls"][0]["stage"], "open")
		self.assertIsNone(HOOK["calls"][0]["session"])
		self.assertEqual(ctx["order_type"], "Delivery")
		self.assertEqual(self.session_doc(ctx["session"]).order_type, "Delivery")

	def test_open_stage_order_type_must_be_enabled(self):
		doc = frappe.get_doc("URY Self Ordering Profile", self.a["profile"])
		doc.set("order_types", [{"order_type": "Take Away", "enabled": 1}])
		doc.save(ignore_permissions=True)
		with self.hook(lambda *a: {"order_type": "Delivery"}):
			with self.assertRaises(frappe.ValidationError):
				open_web_session(self.a["profile"], "Take Away")

	def test_open_stage_may_refuse(self):
		def refuse(*a):
			frappe.throw("We are closed for delivery today", frappe.ValidationError)

		with self.hook(refuse):
			with self.assertRaisesRegex(frappe.ValidationError, "closed for delivery today"):
				open_web_session(self.a["profile"], "Take Away")

	def test_qr_and_device_opens_do_not_call_the_hook(self):
		with self.hook(lambda *a: None):
			self.open_real_session(table=True)
			self.open_real_session(table=False)
		self.assertEqual(HOOK["calls"], [])

	# -- errors --------------------------------------------------------------

	def test_validation_and_permission_errors_reach_the_customer(self):
		raw = self.web_session()

		def refuse(*a):
			frappe.throw("Outside our delivery area", frappe.ValidationError)

		with self.hook(refuse):
			with self.assertRaisesRegex(frappe.ValidationError, "Outside our delivery area"):
				self.order(raw)

		def deny(*a):
			frappe.throw("Sign in first", frappe.PermissionError)

		with self.hook(deny):
			with self.assertRaisesRegex(frappe.PermissionError, "Sign in first"):
				self.order(raw)

	def test_other_failures_are_logged_and_hidden(self):
		raw = self.web_session()

		def broken(*a):
			raise RuntimeError("secret internals")

		with self.hook(broken), patch("frappe.log_error") as log_error:
			with self.assertRaises(frappe.ValidationError) as ctx:
				self.order(raw)
		self.assertIn(self.GENERIC, str(ctx.exception))
		self.assertNotIn("secret internals", str(ctx.exception))
		log_error.assert_called_once()

	def test_bad_results_are_hook_errors(self):
		bad_results = [
			{"surprise": 1},
			"text",
			{"order_type": "Dine In"},
			{"min_total": "ten"},
			{"charges": [{"account_head": self.fee_account, "amount": 1}]},
			{"charges": [{"account_head": self.fee_account, "amount": "1", "description": "x"}]},
			{"charges": [{"account_head": self.fee_account, "amount": 1, "description": "x", "extra": 1}]},
			{"charges": [{"account_head": "No Such Account", "amount": 1, "description": "x"}]},
			{"customer": "No Such Customer"},
			{"contact": "Ann"},
			{"contact": {"name": "Ann", "email": "a@b.c"}},
			{"contact": {"name": 5}},
		]
		for result in bad_results:
			raw = self.web_session()
			with self.subTest(result=result), self.hook(lambda *a, r=result: r), patch("frappe.log_error"):
				with self.assertRaisesRegex(frappe.ValidationError, self.GENERIC):
					self.order(raw)

	# -- customer ------------------------------------------------------------

	def test_customer_applies_only_while_the_invoice_has_none(self):
		raw = self.web_session()
		with self.hook(lambda *a: {"customer": self.customer_one}):
			first = self.order(raw)[0]
		self.assertEqual(self.invoice(first).customer, self.customer_one)
		with self.hook(lambda *a: {"customer": self.customer_two}):
			second = self.order(raw)[0]
		self.assertEqual(self.invoice(second).customer, self.customer_one)

	def test_empty_items_never_reach_the_hook_or_create_a_customer(self):
		raw = self.web_session()
		made = []

		def writing_hook(session, profile, payload, stage):
			made.append(frappe.get_doc({"doctype": "Customer", "customer_name": "Hook Empty " + frappe.generate_hash(length=8),
				"customer_type": "Individual"}).insert(ignore_permissions=True).name)
			return None

		for items in ([], None, "[]", [{"item": "No Such Item", "qty": 1}], [{"item": self.a["item"], "qty": 0}], ["x"]):
			with self.subTest(items=items), self.hook(writing_hook):
				with self.assertRaises(frappe.ValidationError):
					with patch("ury.ury.api.self_ordering.kot_execute"):
						add_customer_items(raw, items)
		self.assertEqual(made, [])
		self.assertEqual(HOOK["calls"], [])
		self.assertFalse(frappe.db.exists("Customer", {"customer_name": ["like", "Hook Empty %"]}))

	def test_contact_is_kept_on_the_invoice_contact_fields_only(self):
		raw = self.web_session()
		with self.hook(lambda *a: {"contact": {"name": "  Ann Lee ", "mobile": "+971500000099"}}):
			out = self.order(raw)[0]
		invoice = self.invoice(out)
		self.assertEqual((invoice.contact_display, invoice.contact_mobile), ("Ann Lee", "+971500000099"))
		self.assertEqual(invoice.customer, self.a["customer"])

	def test_hook_sees_the_session_verified_flag_unset_by_default(self):
		raw = self.web_session()
		with self.hook(lambda *a: None):
			self.order(raw)
		session = HOOK["calls"][0]["session"]
		self.assertEqual(frappe.utils.cint(session.phone_verified), 0)
		self.assertFalse(session.verified_phone)

	def test_request_cannot_set_the_session_verified_flag(self):
		raw = self.web_session()
		payload_seen = {}

		def spy(session, profile, payload, stage):
			payload_seen.update(payload)
			return None

		frappe.form_dict["phone_verified"] = 1
		try:
			with self.hook(spy):
				self.order(raw)
		finally:
			frappe.form_dict.pop("phone_verified", None)
		session = HOOK["calls"][0]["session"]
		self.assertEqual(frappe.utils.cint(session.phone_verified), 0)
		self.assertEqual(frappe.db.get_value("URY Ordering Session", session.name, "phone_verified"), 0)

	# -- order type ----------------------------------------------------------

	def test_order_stage_order_type_sets_the_invoice_type(self):
		raw = self.web_session("Take Away")
		with self.hook(lambda *a: {"order_type": "Delivery"}):
			out, _kot = self.order(raw)
		self.assertEqual(self.invoice(out).order_type, "Delivery")

	def test_order_stage_order_type_must_be_enabled(self):
		raw = self.web_session("Take Away")
		doc = frappe.get_doc("URY Self Ordering Profile", self.a["profile"])
		doc.set("order_types", [{"order_type": "Take Away", "enabled": 1}])
		doc.save(ignore_permissions=True)
		with self.hook(lambda *a: {"order_type": "Delivery"}):
			with self.assertRaisesRegex(frappe.ValidationError, "not enabled"):
				self.order(raw)

	def test_order_type_cannot_change_a_table_session(self):
		raw, _ctx = self.open_real_session(table=True)
		with self.hook(lambda *a: {"order_type": "Delivery"}):
			with self.assertRaises(frappe.ValidationError):
				self.order(raw)
		self.assertIsNone(self.session_doc(raw).invoice)

	def test_delivery_session_orders_with_a_hook(self):
		raw = self.web_session("Delivery")
		with self.hook(lambda *a: None):
			out, _kot = self.order(raw)
		self.assertEqual(self.invoice(out).order_type, "Delivery")

	# -- charges -------------------------------------------------------------

	def fee(self, amount=30, account=None):
		return {"account_head": account or self.fee_account, "amount": amount, "description": "Delivery fee"}

	def test_charge_becomes_an_actual_tax_row_and_not_a_kot_line(self):
		raw = self.web_session("Delivery")
		before_total = None
		with self.hook(lambda *a: {"charges": []}):
			before_total = self.invoice(self.order(self.web_session("Delivery"))[0]).grand_total
		with self.hook(lambda *a: {"charges": [self.fee()]}):
			out, kot = self.order(raw)
		invoice = self.invoice(out)
		rows = [t for t in invoice.taxes if t.account_head == self.fee_account]
		self.assertEqual(len(rows), 1)
		self.assertEqual((rows[0].charge_type, rows[0].tax_amount), ("Actual", 30))
		self.assertEqual(rows[0].description, "Delivery fee")
		self.assertAlmostEqual(invoice.grand_total, before_total + 30)
		# the kitchen only sees dishes
		sent = kot.call_args[0][3]
		self.assertEqual([row["item_code"] for row in sent], [self.a["item"]])

	def test_same_account_charge_replaces_the_earlier_row(self):
		raw = self.web_session("Delivery")
		with self.hook(lambda *a: {"charges": [self.fee(30)]}):
			self.order(raw)
		with self.hook(lambda *a: {"charges": [self.fee(45)]}):
			out, _kot = self.order(raw)
		rows = [t for t in self.invoice(out).taxes if t.account_head == self.fee_account]
		self.assertEqual([(r.charge_type, r.tax_amount) for r in rows], [("Actual", 45)])

	def test_charges_sharing_an_account_are_all_kept_and_replaced_together(self):
		raw = self.web_session("Delivery")

		def charges(tip):
			return {"charges": [
				self.fee(10),
				{"account_head": self.fee_account, "amount": 2, "description": "Packaging"},
				{"account_head": self.fee_account, "amount": tip, "description": "Tip"},
			]}

		for tip in (5, 7):
			with self.subTest(tip=tip):
				with self.hook(lambda *a: charges(tip)):
					out, _kot = self.order(raw)
				invoice = self.invoice(out)
				rows = [(t.description, t.tax_amount) for t in invoice.taxes if t.charge_type == "Actual"]
				self.assertEqual(rows, [("Delivery fee", 10), ("Packaging", 2), ("Tip", tip)])
				self.assertEqual(out["charges_total"], 12 + tip)
				self.assertEqual(invoice.grand_total, invoice.total + 12 + tip)

	def test_charges_with_different_accounts_are_kept_side_by_side(self):
		if not self.other_account:
			self.skipTest("needs a second income account")
		raw = self.web_session("Delivery")
		charges = [self.fee(30), self.fee(5, account=self.other_account)]
		with self.hook(lambda *a: {"charges": charges}):
			out, _kot = self.order(raw)
		heads = sorted(t.account_head for t in self.invoice(out).taxes if t.charge_type == "Actual")
		self.assertEqual(heads, sorted([self.fee_account, self.other_account]))

	# -- tax template ----------------------------------------------------------

	def tax_template(self, included=0):
		title = f"SelfOrd VAT 5 {'included' if included else 'on top'}"
		name = frappe.db.get_value("Sales Taxes and Charges Template", {"title": title, "company": self.company})
		return name or frappe.get_doc({
			"doctype": "Sales Taxes and Charges Template", "title": title, "company": self.company,
			"taxes": [{
				"charge_type": "On Net Total", "account_head": self.other_account, "rate": 5,
				"description": "VAT", "included_in_print_rate": included,
			}],
		}).insert(ignore_permissions=True).name

	def use_tax_template(self, branch=None, pos_profile=None):
		def apply(on_branch, on_profile):
			frappe.db.set_value("Branch", self.a["branch"], "custom_default_tax_template", on_branch)
			frappe.db.set_value("POS Profile", self.a["pos_profile"], "taxes_and_charges", on_profile)
			frappe.clear_document_cache("POS Profile", self.a["pos_profile"])
			frappe.db.commit()

		self.addCleanup(apply, None, None)
		apply(branch, pos_profile)

	def assert_taxed(self, out, vat, total):
		invoice = self.invoice(out)
		rows = [t for t in invoice.taxes if t.account_head == self.other_account]
		self.assertEqual([(t.charge_type, t.tax_amount) for t in rows], [("On Net Total", vat)])
		self.assertEqual((invoice.grand_total, out["grand_total"]), (total, total))

	def test_tax_stays_on_a_bill_with_charges(self):
		if not self.other_account:
			self.skipTest("needs a second income account")
		vat = self.tax_template()
		for where in ({"branch": vat}, {"pos_profile": vat}, {"branch": vat, "pos_profile": vat}):
			for charges, extra in (([], 0), ([self.fee(10)], 10)):
				with self.subTest(where=sorted(where), charges=extra):
					self.use_tax_template(**where)
					raw = self.web_session("Delivery")
					with self.hook(lambda *a: {"charges": charges}):
						self.assert_taxed(self.order(raw)[0], 6, 126 + extra)
						self.assert_taxed(self.order(raw)[0], 12, 252 + extra)

	def test_fees_on_one_account_leave_the_tax_right_in_every_round(self):
		"""Three fees on one account, sent apart or already added up by the app:
		each row stays, and the tax and the total are the same either way, also
		with a discount spread over the fees."""
		if not self.other_account:
			self.skipTest("needs a second income account")

		def fees(tip, apart):
			rows = [("Delivery fee", 10), ("Packaging", 2), ("Tip", tip)]
			if not apart:
				rows = [(", ".join(name for name, _ in rows), 12 + tip)]
			return [{"account_head": self.fee_account, "amount": amount, "description": name} for name, amount in rows]

		for included, taxes in ((0, (6, 12)), (1, (5.71, 11.43))):
			self.use_tax_template(branch=self.tax_template(included=included))
			discounted = {}
			for apart in (True, False):
				raw = self.web_session("Delivery")
				for dishes, tip, vat in ((120, 5, taxes[0]), (240, 7, taxes[1])):
					with self.subTest(included=included, apart=apart, dishes=dishes):
						charges = fees(tip, apart)
						with self.hook(lambda *a: {"charges": charges}):
							out, _kot = self.order(raw)
						self.assert_taxed(out, vat, dishes + 12 + tip + (0 if included else vat))
						rows = [(t.description, t.tax_amount) for t in self.invoice(out).taxes if t.charge_type == "Actual"]
						self.assertEqual(rows, [(c["description"], c["amount"]) for c in charges])
				invoice = self.invoice(out)
				invoice.update({"apply_discount_on": "Grand Total", "discount_amount": 20})
				invoice.save(ignore_permissions=True)
				vat_row = next(t for t in invoice.taxes if t.account_head == self.other_account)
				discounted[apart] = (invoice.grand_total, vat_row.tax_amount_after_discount_amount)
			self.assertEqual(discounted[True], discounted[False])

	def test_the_branch_template_wins_over_the_pos_profile(self):
		if not self.other_account:
			self.skipTest("needs a second income account")
		self.use_tax_template(branch=self.tax_template(included=1), pos_profile=self.tax_template())
		with self.hook(lambda *a: {"charges": [self.fee(10)]}):
			out, _kot = self.order(self.web_session("Delivery"))
		self.assert_taxed(out, 5.71, 130)

	def test_a_draft_saved_without_its_tax_gets_it_on_the_next_order(self):
		if not self.other_account:
			self.skipTest("needs a second income account")
		raw = self.web_session("Delivery")
		with self.hook(lambda *a: {"charges": [self.fee(10)]}):
			self.order(raw)
			self.use_tax_template(branch=self.tax_template())
			self.assert_taxed(self.order(raw)[0], 12, 262)

	def test_included_tax_does_not_count_against_the_minimum(self):
		if not self.other_account:
			self.skipTest("needs a second income account")
		self.use_tax_template(branch=self.tax_template(included=1))
		with self.hook(lambda *a: {"charges": [self.fee(10)], "min_total": 120}):
			out, _kot = self.order(self.web_session("Delivery"))
		self.assertEqual(out["grand_total"], 130)

	# -- minimum total ---------------------------------------------------------

	def test_order_below_the_minimum_is_refused_before_saving(self):
		raw = self.web_session()
		with self.hook(lambda *a: {"min_total": 1000000}):
			with self.assertRaisesRegex(frappe.ValidationError, "minimum order total"):
				self.order(raw)
		frappe.db.rollback()
		self.assertFalse(frappe.db.count("POS Invoice", {"custom_ordering_session": self.session_doc(raw).name}))
		self.assertIsNone(self.session_doc(raw).invoice)

	def test_order_at_or_above_the_minimum_is_placed(self):
		raw = self.web_session()
		with self.hook(lambda *a: {"min_total": 0.01}):
			out, _kot = self.order(raw)
		self.assertTrue(out["invoice"])

	def test_zero_minimum_accepts_a_small_cart_in_every_mode(self):
		"""A minimum configured as 0 (or unset) refuses nothing, in every web service mode.

		The web entry only offers WEB_ORDER_TYPES; Dine In is refused there by design
		(it comes from the table QR), so it is not a web session mode."""
		for mode in WEB_ORDER_TYPES:
			for configured in (0, None):
				with self.subTest(mode=mode, min_total=configured):
					raw = self.web_session(mode)
					with self.hook(lambda *a, m=configured: {"min_total": m}):
						out, _kot = self.order(raw)
					self.assertTrue(out["invoice"])

	def test_an_unpaid_order_with_a_minimum_does_not_look_paid(self):
		with self.hook(lambda *a: {"min_total": 1, "charges": [self.fee(10)]}):
			invoice = self.invoice(self.order(self.web_session("Delivery"))[0])
		self.assertEqual([row.amount for row in invoice.payments], [0])
		self.assertEqual(invoice.paid_amount, 0)

	def test_minimum_ignores_the_charge(self):
		"""The minimum is on the net total, so a fee cannot make up for it."""
		raw = self.web_session("Delivery")
		with self.hook(lambda *a: {"min_total": 1000000, "charges": [self.fee(2000000)]}):
			with self.assertRaisesRegex(frappe.ValidationError, "minimum order total"):
				self.order(raw)


class TestModeFieldsStayOnTheOrder(HookFixtures):
	"""What others store in the invoice's mode fields outlives the guest's next order."""

	STORED = {
		"collection_code": "0427", "fulfilment_state": "accepted",
		"dispatch": {"provider": "in_house", "history": [{"state": "accepted"}]},
		"checkout": {"notes": "ring twice", "contactless": True},
	}

	def setUp(self):
		super().setUp()
		if not frappe.get_meta("POS Invoice").has_field("custom_mode_fields"):
			self.skipTest("service mode fields not migrated on this site")

	def fields(self, invoice):
		raw = frappe.db.get_value("POS Invoice", invoice, "custom_mode_fields")
		return json.loads(raw) if isinstance(raw, str) else raw

	def order_with_stored_details(self):
		raw = self.web_session()
		session = self.session_doc(raw)
		if not session.service_mode:
			self.skipTest("no service mode catalogue on this site")
		frappe.db.set_value("URY Ordering Session", session.name, "mode_fields", json.dumps({"phone": "100"}))
		out, _kot = self.order(raw)
		self.assertEqual(self.fields(out["invoice"]), {"phone": "100"})
		frappe.db.set_value(
			"POS Invoice", out["invoice"], "custom_mode_fields", json.dumps({"phone": "100", **self.STORED}),
			update_modified=False,
		)
		return raw, out["invoice"]

	def test_a_second_order_keeps_the_stored_details(self):
		raw, invoice = self.order_with_stored_details()
		out, _kot = self.order(raw)
		self.assertEqual(out["invoice"], invoice)
		self.assertEqual(self.fields(invoice), {"phone": "100", **self.STORED})

	def test_a_mode_change_replaces_only_the_sessions_own_fields(self):
		from ury.ury.api.self_ordering_modes import set_session_service_mode

		raw, invoice = self.order_with_stored_details()
		mode = self.session_doc(raw).service_mode
		set_session_service_mode(raw, mode, mode_fields=json.dumps({"phone": "200", "name": "A"}))
		self.assertEqual(self.fields(invoice), {"phone": "200", "name": "A", **self.STORED})
		set_session_service_mode(raw, mode, mode_fields=json.dumps({"phone": "200"}))
		self.assertEqual(self.fields(invoice), {"phone": "200", **self.STORED})

	def test_an_expired_session_is_refused_before_the_hourly_job_marks_it(self):
		"""A kiosk that stood quiet: were the mode still accepted, its menu would fail next."""
		from ury.ury.api.self_ordering_modes import set_session_service_mode

		raw = self.web_session("Take Away")
		self.session_doc(raw).db_set("expires_at", add_to_date(now_datetime(), minutes=-1))
		with self.assertRaises(frappe.PermissionError) as refused:
			set_session_service_mode(raw, "PICKUP", mode_fields=json.dumps({"phone": "200", "name": "A"}))
		self.assertEqual(refused.exception.code, "SESSION_EXPIRED")
		self.assertEqual(self.session_doc(raw).status, "Expired")


_BILL_WORKER = """
import json, sys, time
import frappe
from unittest.mock import patch
site, sites_path, raw, start_at = sys.argv[1:5]
frappe.init(site=site, sites_path=sites_path)
frappe.connect()
frappe.set_user("Guest")
from ury.ury.api import self_ordering as so
real = so.frappe.get_doc
def slow(*args, **kwargs):
    if args and isinstance(args[0], dict) and args[0].get("doctype") == "URY Service Request":
        time.sleep(1.5)
    return real(*args, **kwargs)
try:
    time.sleep(max(0, float(start_at) - time.time()))
    with patch.object(so.frappe, "get_doc", slow):
        out = so.request_bill(raw)
    frappe.db.commit()
except Exception as e:
    frappe.db.rollback()
    out = {"error": repr(e)}
print("RESULT " + json.dumps(out))
"""


class TestParallelBillRequests(SelfOrderPlacingFixtures):
	def test_two_guests_of_one_order_make_one_request(self):
		first, second = self.open_real_session()[0], self.open_real_session()[0]
		invoice = self.place(first)["invoice"]
		frappe.db.set_value("URY Ordering Session", self.session_doc(second).name, "invoice", invoice)
		frappe.db.commit()
		start_at = time.time() + 6
		env = dict(os.environ, PYTHONPATH=os.pathsep.join(sys.path))
		procs = [
			subprocess.Popen(
				[sys.executable, "-c", _BILL_WORKER, frappe.local.site, frappe.local.sites_path, raw, str(start_at)],
				stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
			)
			for raw in (first, second)
		]
		results = []
		for proc in procs:
			out, err = proc.communicate(timeout=120)
			lines = [line for line in out.splitlines() if line.startswith("RESULT ")]
			self.assertTrue(lines, f"worker gave no result: {err[-2000:]}")
			results.append(json.loads(lines[-1][len("RESULT "):]))
		frappe.db.commit()  # a fresh snapshot
		self.assertEqual(sorted(r.get("status", "") for r in results), ["Already Requested", "Requested"], results)
		self.assertEqual(len({r["request"] for r in results}), 1, results)
		self.assertEqual(frappe.db.count("URY Service Request", {"invoice": invoice, "request_type": "Bill"}), 1)


# One "Pay Online" tap in its own process. Making the request takes a while, so
# both taps look for an open one before either has saved its own.
_PAY_WORKER = """
import json, sys, time
import frappe
from unittest.mock import patch
site, sites_path, raw, start_at = sys.argv[1:5]
frappe.init(site=site, sites_path=sites_path)
frappe.connect()
frappe.set_user("Guest")
from ury.ury.api.self_ordering import create_payment_request
from ury.ury.api.test_self_ordering_session_endpoints import online_gateway
from erpnext.accounts.doctype.payment_request import payment_request as pr
real = pr.make_payment_request
def slow(**kwargs):
    time.sleep(1.5)
    return real(**kwargs)
try:
    time.sleep(max(0, float(start_at) - time.time()))
    with online_gateway(), patch.object(pr, "make_payment_request", slow):
        out = create_payment_request(raw)
    frappe.db.commit()
except Exception as e:
    frappe.db.rollback()
    out = {"error": repr(e)}
print("RESULT " + json.dumps(out))
"""


def online_gateway():
	"""A gateway that answers every request with a payment link."""
	controller = MagicMock(spec=["get_payment_url", "validate_transaction_currency", "request_for_payment"])
	controller.get_payment_url.side_effect = lambda **kwargs: f"https://pay.example/{kwargs['order_id']}"
	return patch(
		"erpnext.accounts.doctype.payment_request.payment_request._get_payment_gateway_controller",
		return_value=controller,
	)


def _held_for_test(references):
	"""Stands in for a payment app's `ury_online_payments_held` hook."""


class PayOnlineFixtures(HookFixtures):
	MODE = "SelfOrd Online"

	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		abbr = frappe.get_cached_value("Company", cls.company, "abbr")
		cls.bank = f"SelfOrd Gateway - {abbr}"
		if not frappe.db.exists("Account", cls.bank):
			frappe.get_doc({
				"doctype": "Account", "account_name": "SelfOrd Gateway", "company": cls.company, "account_type": "Bank",
				"parent_account": frappe.db.get_value(
					"Account", {"company": cls.company, "is_group": 1, "root_type": "Asset", "account_type": "Bank"}
				) or frappe.db.get_value("Account", {"company": cls.company, "is_group": 1, "root_type": "Asset"}),
			}).insert(ignore_permissions=True)
		if not frappe.db.exists("Mode of Payment", cls.MODE):
			frappe.get_doc({
				"doctype": "Mode of Payment", "mode_of_payment": cls.MODE, "type": "Phone", "enabled": 1,
				"accounts": [{"company": cls.company, "default_account": cls.bank}],
			}).insert(ignore_permissions=True)
		if not frappe.db.exists("Payment Gateway", "SelfOrd Gateway"):
			frappe.get_doc({"doctype": "Payment Gateway", "gateway": "SelfOrd Gateway"}).insert(ignore_permissions=True)
		filters = {"payment_gateway": "SelfOrd Gateway", "payment_account": cls.bank}
		cls.gateway_account = frappe.db.get_value("Payment Gateway Account", filters) or frappe.get_doc({
			"doctype": "Payment Gateway Account", "company": cls.company, "is_default": 1, **filters,
		}).insert(ignore_permissions=True).name
		frappe.db.commit()

	def setUp(self):
		super().setUp()
		self.use_channel("Email")
		frappe.db.set_value("Payment Gateway Account", self.gateway_account, "is_default", 1)
		self.addCleanup(self._no_gateway, frappe.get_all("POS Payment Method", {"parent": self.a["pos_profile"]}, pluck="name"))
		profile = frappe.get_doc("POS Profile", self.a["pos_profile"])
		profile.append("payments", {"mode_of_payment": self.MODE})  # after Cash, the usual order
		profile.flags.ignore_mandatory = True
		profile.save(ignore_permissions=True)
		frappe.db.set_value("URY Self Ordering Profile", self.a["profile"], "enable_customer_payment", 1)
		frappe.db.commit()

	def use_channel(self, channel):
		frappe.db.set_value("Payment Gateway Account", self.gateway_account, "payment_channel", channel)

	def _no_gateway(self, modes):
		frappe.db.delete("POS Payment Method", {"parent": self.a["pos_profile"], "name": ["not in", modes]})
		frappe.clear_document_cache("POS Profile", self.a["pos_profile"])
		frappe.db.set_value("Payment Gateway Account", self.gateway_account, "is_default", 0)
		frappe.db.set_value("URY Self Ordering Profile", self.a["profile"], "enable_customer_payment", 0)
		frappe.db.commit()

	def pay(self, raw):
		with online_gateway():
			return create_payment_request(raw)

	def requests(self, invoice, **filters):
		return frappe.get_all("Payment Request", filters={
			"reference_name": invoice, "docstatus": 1, "status": "Requested", **filters,
		}, pluck="grand_total")


class TestPayOnline(PayOnlineFixtures):
	"""Pay Online asks for all that is left to pay, whatever ERPNext reads."""

	def test_asks_for_the_whole_bill_on_the_first_order_and_after_another_round(self):
		raw = self.web_session("Delivery")
		with self.hook(lambda *a: {"charges": [{"account_head": self.fee_account, "amount": 10, "description": "Fee"}]}):
			for total in (130, 250):
				with self.subTest(total=total):
					out, _kot = self.order(raw)
					self.assertEqual(self.pay(raw)["amount"], total)
					self.assertEqual(self.requests(out["invoice"]), [total])
		again = self.pay(raw)
		self.assertEqual((again["amount"], self.requests(out["invoice"])), (250, [250]))
		# asking is not paying: the bill still has only its empty placeholder
		rows = self.invoice(out).payments
		self.assertEqual([(r.mode_of_payment, r.type, r.amount) for r in rows], [(self.mode_of_payment, "Cash", 0)])

	def test_answers_with_data_not_a_redirect(self):
		raw = self.web_session()
		self.order(raw)
		frappe.local.response.pop("type", None)
		out = self.pay(raw)
		self.assertNotEqual(frappe.local.response.get("type"), "redirect")
		self.assertNotIn("location", frappe.local.response)
		self.assertEqual(out["payment_url"], f"https://pay.example/{out['payment_request']}")

	def test_money_already_received_is_not_asked_for_again(self):
		raw = self.web_session()
		out, _kot = self.order(raw)
		first = self.pay(raw)["payment_request"]
		frappe.db.set_value("Payment Request", first, {"status": "Paid", "outstanding_amount": 0})
		with self.assertRaises(frappe.ValidationError) as refused:
			self.pay(raw)
		self.assertEqual(refused.exception.code, "ALREADY_PAID")
		self.order(raw)
		self.assertEqual(self.pay(raw)["amount"], 120)
		# the same with a payment another app recorded on the bill
		frappe.db.set_value("Payment Request", {"reference_name": out["invoice"]}, {"docstatus": 2, "status": "Cancelled"})
		row = self.invoice(out).payments[0].name
		frappe.db.set_value("Sales Invoice Payment", row, {"amount": 120, "reference_no": "gateway:1"})
		invoice = self.invoice(out)
		invoice.append("payments", {"mode_of_payment": self.mode_of_payment, "amount": 0})
		invoice.save(ignore_permissions=True)
		self.assertEqual(self.pay(raw)["amount"], 120)

	def test_asking_for_the_payment_does_not_keep_the_session_open(self):
		"""An abandoned kiosk asks until the payment is settled or its session ends."""
		raw = self.web_session()
		out, _kot = self.order(raw)
		request = self.pay(raw)["payment_request"]
		doc = self.session_doc(raw)
		soon = add_to_date(now_datetime(), minutes=3, as_datetime=True).replace(microsecond=0)
		frappe.db.set_value("URY Ordering Session", doc.name, {
			"last_activity": add_to_date(now_datetime(), minutes=-20), "expires_at": soon,
		})
		asked = get_payment_status(raw)
		self.assertEqual((asked["status"], asked["settled"]), ("Requested", False))
		self.assertEqual(frappe.db.get_value("URY Ordering Session", doc.name, "expires_at"), soon)

		frappe.db.set_value("Payment Request", request, {"status": "Paid", "outstanding_amount": 0})
		self.assertTrue(get_payment_status(raw)["settled"])

		frappe.db.set_value("URY Ordering Session", doc.name, "expires_at", add_to_date(now_datetime(), minutes=-1))
		with self.assertRaises(frappe.PermissionError):
			get_payment_status(raw)

	def test_the_order_status_says_when_the_bill_is_paid_online(self):
		def paid():
			return get_order_status(raw)["fully_paid_online"]

		raw = self.web_session()
		out, _kot = self.order(raw)
		request = self.pay(raw)["payment_request"]
		self.assertFalse(paid(), "asking is not paying")
		frappe.db.set_value("Payment Request", request, {"status": "Paid", "outstanding_amount": 0})
		self.assertTrue(paid())
		self.order(raw)
		self.assertFalse(paid(), "the next round is still to be paid")
		# the same with a payment another app recorded on the bill
		frappe.db.set_value("Payment Request", request, {"docstatus": 2, "status": "Cancelled"})
		row = self.invoice(out).payments[0].name
		frappe.db.set_value("Sales Invoice Payment", row, {"amount": 120, "reference_no": "gateway:1"})
		self.assertFalse(paid(), "only half of it")
		frappe.db.set_value("Sales Invoice Payment", row, "amount", 240)
		self.assertTrue(paid())
		# till cash has no reference: the guest did not pay online
		frappe.db.set_value("Sales Invoice Payment", row, "reference_no", None)
		self.assertFalse(paid())

	def test_a_refunded_order_is_not_paid_any_more(self):
		raw = self.web_session()
		out, _kot = self.order(raw)
		row = self.invoice(out).payments[0].name
		frappe.db.set_value("Sales Invoice Payment", row, {"amount": 120, "reference_no": "gateway:1"})
		get_hooks = frappe.get_hooks

		def hooks(hook=None, *args, **kwargs):
			if hook == HELD_HOOK:
				return [f"{__name__}._held_for_test"]
			return get_hooks(hook, *args, **kwargs)

		with patch("frappe.get_hooks", hooks), patch(f"{__name__}._held_for_test") as held:
			for still_held, paid, due in ((120, True, None), (70, False, 50), (0, False, 120)):
				with self.subTest(still_held=still_held):
					held.return_value = {"gateway:1": still_held}
					self.assertEqual(get_order_status(raw)["fully_paid_online"], paid)
					if due:
						self.assertEqual(self.pay(raw)["amount"], due)
			# the payment app is down: the page keeps working, but nothing says paid and nothing is asked for
			held.side_effect = RuntimeError("down")
			self.assertFalse(get_order_status(raw)["fully_paid_online"])
			with self.assertRaises(frappe.ValidationError):
				self.pay(raw)

	def test_a_phone_prompt_is_sent_again_only_after_a_while(self):
		self.use_channel("Phone")
		raw = self.web_session()
		self.order(raw)
		first = self.pay(raw)["payment_request"]
		self.assertEqual(self.pay(raw)["payment_request"], first)
		frappe.db.set_value("Payment Request", first, "creation", add_to_date(now_datetime(), minutes=-1), update_modified=False)
		self.assertNotEqual(self.pay(raw)["payment_request"], first)

	def test_two_taps_at_once_make_one_request(self):
		raw = self.web_session()
		out, _kot = self.order(raw)
		frappe.db.commit()
		start_at = time.time() + 6
		env = dict(os.environ, PYTHONPATH=os.pathsep.join(sys.path))
		procs = [
			subprocess.Popen(
				[sys.executable, "-c", _PAY_WORKER, frappe.local.site, frappe.local.sites_path, raw, str(start_at)],
				stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
			)
			for _ in range(2)
		]
		results = []
		for proc in procs:
			stdout, err = proc.communicate(timeout=120)
			lines = [line for line in stdout.splitlines() if line.startswith("RESULT ")]
			self.assertTrue(lines, f"worker gave no result: {err[-2000:]}")
			results.append(json.loads(lines[-1][len("RESULT "):]))
		frappe.db.commit()
		self.assertEqual({r.get("amount") for r in results}, {120}, results)
		self.assertEqual(len({r["payment_request"] for r in results}), 1, results)
		self.assertEqual(self.requests(out["invoice"], status=["!=", ""]), [120])


class TestDeviceRounds(PayOnlineFixtures):
	"""One guest after another on a table tablet or kiosk."""

	def setUp(self):
		super().setUp()
		profile = {"enable_kiosk_ordering": 1, "max_open_sessions_per_table": 8}
		before = frappe.db.get_value("URY Self Ordering Profile", self.a["profile"], list(profile), as_dict=True)
		self.addCleanup(frappe.db.commit)
		self.addCleanup(frappe.db.set_value, "URY Self Ordering Profile", self.a["profile"], before)
		frappe.db.set_value("URY Self Ordering Profile", self.a["profile"], profile)
		self.tablet = self.device("SelfOrd Tablet 1")
		frappe.db.commit()

	def device(self, name, kiosk=False):
		if not frappe.db.exists("URY Ordering Device", {"device_id": name}):
			frappe.get_doc({
				"doctype": "URY Ordering Device", "name": name, "device_id": name, "device_name": name, "enabled": 1,
				"device_type": "Kiosk" if kiosk else "Table Tablet", "layout": "Portrait Kiosk" if kiosk else "Tablet",
				"ordering_profile": self.a["profile"], "branch": self.a["branch"],
				"table_mode": "None" if kiosk else "Fixed", "fixed_table": None if kiosk else self.a["table"],
			}).insert(ignore_permissions=True)
		out = enroll_device(frappe.db.get_value("URY Ordering Device", {"device_id": name}, "name"))
		return {"device_id": out["device_id"], "device_credential": out["credential"]}

	def status(self, raw):
		return self.session_doc(raw).status

	def test_a_new_round_closes_the_one_before_and_never_fills_the_table(self):
		guest, _ = self.open_real_session()
		other = get_ordering_context(**self.device("SelfOrd Tablet 2"))["session"]
		rounds = [get_ordering_context(**self.tablet)["session"] for _i in range(10)]
		self.assertEqual([self.status(raw) for raw in rounds], ["Closed"] * 9 + ["Active"])
		self.assertEqual((self.status(guest), self.status(other)), ("Active", "Active"))
		with self.assertRaises(frappe.PermissionError):
			get_customer_menu(rounds[0])

	def test_a_kiosk_and_an_unpaid_order_too(self):
		kiosk = self.device("SelfOrd Kiosk 1", kiosk=True)
		raw = get_ordering_context(**kiosk)["session"]
		out, _kot = self.order(raw)
		get_ordering_context(**kiosk)
		self.assertEqual(self.status(raw), "Closed")
		self.assertEqual(self.invoice(out).docstatus, 0, "the order itself stays")

	def test_phones_still_count_for_the_cap(self):
		for _i in range(8):
			self.open_real_session()
		with self.assertRaises(frappe.ValidationError) as refused:
			get_ordering_context(**self.tablet)
		self.assertEqual(refused.exception.code, "SESSION_FULL")

	def test_a_session_with_an_unfinished_payment_stays(self):
		kiosk = self.device("SelfOrd Kiosk 1", kiosk=True)
		raw = get_ordering_context(**kiosk)["session"]
		self.order(raw)
		request = self.pay(raw)["payment_request"]
		get_ordering_context(**kiosk)
		self.assertEqual(self.status(raw), "Active")
		self.assertEqual(get_payment_status(raw)["status"], "Requested")

		frappe.db.set_value("Payment Request", request, {"status": "Paid", "outstanding_amount": 0})
		get_ordering_context(**kiosk)
		self.assertEqual(self.status(raw), "Closed")

	def test_a_payment_the_gateway_never_answered_is_unfinished(self):
		kiosk = self.device("SelfOrd Kiosk 1", kiosk=True)
		raw = get_ordering_context(**kiosk)["session"]
		self.order(raw)
		with patch("ury.ury.utils.pay_online.unanswered", return_value="PR-1"):
			get_ordering_context(**kiosk)
		self.assertEqual(self.status(raw), "Active")

	def test_the_page_is_told_the_currency_of_the_bill(self):
		before = frappe.db.get_value("POS Profile", self.a["pos_profile"], "currency")
		self.addCleanup(frappe.db.set_value, "POS Profile", self.a["pos_profile"], "currency", before)
		frappe.db.set_value("POS Profile", self.a["pos_profile"], "currency", "USD")
		self.assertEqual(get_ordering_context(**self.tablet)["currency"], "USD")
		frappe.db.set_value("POS Profile", self.a["pos_profile"], "currency", None)
		self.assertEqual(
			get_ordering_context(**self.tablet)["currency"],
			frappe.db.get_value("Company", self.company, "default_currency"),
		)


class TestWritesOverHttp(PayOnlineFixtures):
	"""Real requests by a signed-out guest: Frappe rolls back what a GET writes, which a direct call does not show."""

	def request(self, http, method, **args):
		from frappe.tests.test_api import make_request
		from frappe.utils import get_test_client

		frappe.db.commit()
		client = get_test_client(use_cookies=False)
		reply = make_request(
			target=getattr(client, http), args=(f"/api/method/{method}",),
			kwargs={"data": args} if http == "post" else {"query_string": args}, site=frappe.local.site,
		)
		frappe.db.rollback()  # see what the request committed
		return reply

	def idle_session(self):
		"""A session last used 20 minutes ago that ends in 10."""
		raw, _context = self.open_real_session()
		name = self.session_doc(raw).name
		ends = add_to_date(now_datetime(), minutes=10, as_datetime=True).replace(microsecond=0)
		frappe.db.set_value("URY Ordering Session", name, {
			"last_activity": add_to_date(now_datetime(), minutes=-20), "expires_at": ends,
		})
		return raw, name, ends

	def ends(self, name):
		return frappe.db.get_value("URY Ordering Session", name, "expires_at")

	def test_an_active_guest_moves_the_end_of_the_session(self):
		raw, name, ends = self.idle_session()
		reply = self.request("post", "ury.ury.api.self_ordering.keep_session_open", session=raw)
		self.assertEqual(reply.status_code, 200, reply.text)
		self.assertEqual(reply.json["message"]["session_status"], "Active")
		self.assertGreater(self.ends(name), add_to_date(ends, minutes=15))

	def test_polling_and_a_get_leave_it(self):
		raw, name, ends = self.idle_session()
		self.assertEqual(self.request("get", "ury.ury.api.self_ordering.get_order_status", session=raw).status_code, 200)
		self.assertEqual(self.ends(name), ends)
		self.assertNotEqual(self.request("get", "ury.ury.api.self_ordering.keep_session_open", session=raw).status_code, 200)

	def test_a_closed_session_is_not_opened_again(self):
		raw, name, ends = self.idle_session()
		frappe.db.set_value("URY Ordering Session", name, "status", "Closed")
		reply = self.request("post", "ury.ury.api.self_ordering.keep_session_open", session=raw)
		self.assertEqual((reply.status_code, reply.json["error_code"]), (403, "SESSION_CLOSED"))
		self.assertEqual((self.ends(name), self.session_doc(raw).status), (ends, "Closed"))

	def test_the_order_says_what_is_left_to_pay(self):
		raw = self.web_session()
		out, _kot = self.order(raw)
		self.assertEqual((out["grand_total"], out["amount_due"]), (120, 120))
		self.pay(raw)
		request = frappe.get_last_doc("Payment Request", {"reference_name": out["invoice"]})
		self.assertEqual(request.grand_total, out["amount_due"])
		frappe.db.set_value("Payment Request", request.name, {"status": "Partially Paid", "outstanding_amount": 90})
		self.assertEqual(get_customer_order(raw)["amount_due"], 90)
		with patch("ury.ury.api.self_ordering.paid_online_by_invoice", return_value={out["invoice"]: None}):
			self.assertIsNone(get_customer_order(raw)["amount_due"])

	def test_money_found_while_asking_for_the_payment_stays_on_the_bill(self):
		raw = self.web_session()
		out, _kot = self.order(raw)
		request = self.pay(raw)["payment_request"]
		# reported by the gateway, but it could not be added to the bill then
		frappe.db.set_value("Payment Request", request, {"status": "Paid", "outstanding_amount": 0})
		reply = self.request("post", "ury.ury.api.self_ordering.get_payment_status", session=raw)
		self.assertEqual(reply.status_code, 200, reply.text)
		self.assertEqual([row.amount for row in self.invoice(out).payments if row.reference_no], [120])


class TestOrderCaps(HookFixtures):
	def set_profile(self, **values):
		def reset():
			doc = frappe.get_doc("URY Self Ordering Profile", self.a["profile"])
			doc.max_lines_per_order = 0
			doc.max_open_web_orders = 100000
			doc.save(ignore_permissions=True)
			frappe.db.commit()

		self.addCleanup(reset)
		doc = frappe.get_doc("URY Self Ordering Profile", self.a["profile"])
		doc.update(values)
		doc.save(ignore_permissions=True)
		frappe.db.commit()

	def place_lines(self, raw, lines, qty=1):
		with patch("ury.ury.api.self_ordering.kot_execute"):
			return add_customer_items(raw, [{"item": self.a["item"], "qty": qty}] * lines)

	def test_quantity_must_be_a_whole_number_from_1_to_50(self):
		raw = self.web_session()
		for bad in (0, -1, 51, 1.5, "2.5", True, "abc", None, "", "1e2", -0.0, [1], {"a": 1}, "-3", float("nan")):
			with self.subTest(qty=bad):
				with self.assertRaisesRegex(frappe.ValidationError, "Invalid quantity"):
					with patch("ury.ury.api.self_ordering.kot_execute"):
						add_customer_items(raw, [{"item": self.a["item"], "qty": bad}])
		for good, rows in ((1, 1), (50, 2), ("3", 3), (2.0, 4)):
			with self.subTest(qty=good):
				out = self.order(raw, qty=good)[0]
				self.assertEqual(len(out["items"]), rows)
		self.assertEqual([r["qty"] for r in out["items"]], [1, 50, 3, 2])

	def test_lines_per_invoice_are_capped_across_calls(self):
		self.set_profile(max_lines_per_order=3)
		raw = self.web_session()
		self.assertEqual(len(self.place_lines(raw, 2)["items"]), 2)
		with self.assertRaisesRegex(frappe.ValidationError, "Too many items"):
			self.place_lines(raw, 2)
		self.assertEqual(len(get_customer_order(raw)["items"]), 2)
		self.assertEqual(len(self.place_lines(raw, 1)["items"]), 3)
		with self.assertRaisesRegex(frappe.ValidationError, "Too many items"):
			self.place_lines(raw, 1)

	def test_a_single_request_over_the_line_cap_is_refused_before_the_hook(self):
		self.set_profile(max_lines_per_order=2)
		raw = self.web_session()
		with self.hook(lambda *a: None):
			with self.assertRaisesRegex(frappe.ValidationError, "Too many items"):
				self.place_lines(raw, 3)
		self.assertEqual(HOOK["calls"], [])

	def test_default_line_cap_is_30(self):
		raw = self.web_session()
		self.assertEqual(len(self.place_lines(raw, 30)["items"]), 30)
		with self.assertRaisesRegex(frappe.ValidationError, "Too many items"):
			self.place_lines(raw, 1)

	def test_open_web_invoices_are_capped_per_profile(self):
		pos_profile = frappe.db.get_value("URY Self Ordering Profile", self.a["profile"], "pos_profile")
		open_web = frappe.db.count("POS Invoice", {"docstatus": 0, "custom_order_source": "Web", "pos_profile": pos_profile})
		self.set_profile(max_open_web_orders=open_web + 1)
		first, second = self.web_session(), self.web_session()
		self.order(first)
		with self.assertRaisesRegex(frappe.ValidationError, "lot of online orders"):
			self.order(second)
		self.assertFalse(frappe.db.get_value("URY Ordering Session", self.session_doc(second).name, "invoice"))
		# the session that already has its order may still add to it
		self.assertEqual(len(self.order(first)[0]["items"]), 2)

	def test_the_open_order_cap_defaults_to_50(self):
		self.set_profile(max_open_web_orders=0)
		real = frappe.db.count
		for open_now, refused in ((49, False), (50, True)):
			raw = self.web_session()
			with self.subTest(open_now=open_now), patch.object(
				frappe.db, "count", lambda doctype, *a, **k: open_now if doctype == "POS Invoice" else real(doctype, *a, **k)
			):
				if refused:
					with self.assertRaisesRegex(frappe.ValidationError, "lot of online orders"):
						self.order(raw)
				else:
					self.assertEqual(len(self.order(raw)[0]["items"]), 1)

	def test_the_open_order_cap_does_not_apply_to_qr_sessions(self):
		self.order(self.web_session())
		self.set_profile(max_open_web_orders=1)
		raw, _ctx = self.open_real_session(table=False)
		self.assertEqual(len(self.place(raw)["items"]), 1)


class TestOrderErrorsAreCustomerSafe(HookFixtures):
	SECRET = "secret internals /srv/db password"

	def order_with(self, **patches):
		raw = self.web_session()
		with patch("ury.ury.api.self_ordering.kot_execute", side_effect=patches.get("kot")):
			if "save" in patches:
				with patch("erpnext.accounts.doctype.pos_invoice.pos_invoice.POSInvoice.save", side_effect=patches["save"]):
					return add_customer_items(raw, [{"item": self.a["item"], "qty": 1}])
			return add_customer_items(raw, [{"item": self.a["item"], "qty": 1}])

	def test_unexpected_save_failure_is_logged_and_hidden(self):
		with patch("frappe.log_error") as log_error:
			with self.assertRaises(frappe.ValidationError) as ctx:
				self.order_with(save=RuntimeError(self.SECRET))
		self.assertNotIn("secret", str(ctx.exception))
		self.assertIn("could not place your order", str(ctx.exception))
		log_error.assert_called_once()

	def test_unexpected_kitchen_failure_is_logged_and_hidden(self):
		with patch("frappe.log_error") as log_error:
			with self.assertRaises(frappe.ValidationError) as ctx:
				self.order_with(kot=RuntimeError(self.SECRET))
		self.assertNotIn("secret", str(ctx.exception))
		self.assertIn("could not send your order to the kitchen", str(ctx.exception))
		log_error.assert_called_once()

	def test_validation_and_permission_messages_are_kept(self):
		for exc, kind in ((frappe.ValidationError("Not enough stock for Dosa"), frappe.ValidationError),
				(frappe.PermissionError("Not allowed here"), frappe.PermissionError)):
			for where in ("save", "kot"):
				with self.subTest(where=where, kind=kind.__name__), patch("frappe.log_error") as log_error:
					with self.assertRaises(kind) as ctx:
						self.order_with(**{where: exc})
					self.assertIn(str(exc), str(ctx.exception))
					log_error.assert_not_called()


class TestOrderResponseCharges(HookFixtures):
	"""add_customer_items reports the charges and minimum the server applied."""

	def test_response_carries_charges_and_min_total(self):
		raw = self.web_session("Delivery")
		charge = {"account_head": self.fee_account, "amount": 7.5, "description": "Delivery fee"}
		with self.hook(lambda *a: {"charges": [charge], "min_total": 1}):
			out, _kot = self.order(raw)
		self.assertEqual(out["charges"], [{"description": "Delivery fee", "amount": 7.5}])
		self.assertEqual(out["charges_total"], 7.5)
		self.assertEqual(out["min_total"], 1)

	def test_response_without_hook_has_empty_charges(self):
		out, _kot = self.order(self.web_session())
		self.assertEqual(out["charges"], [])
		self.assertEqual(out["charges_total"], 0)
		self.assertIsNone(out["min_total"])

	def test_repeated_key_returns_the_charges_again(self):
		raw = self.web_session("Delivery")
		charge = {"account_head": self.fee_account, "amount": 7.5, "description": "Delivery fee"}
		with self.hook(lambda *a: {"charges": [charge]}):
			first, _kot = self.order(raw, key="k1")
			again, _kot = self.order(raw, key="k1")
		self.assertEqual(again["charges_total"], first["charges_total"])
		self.assertEqual(again["invoice"], first["invoice"])

	def test_other_reads_do_not_carry_the_fields(self):
		raw = self.web_session()
		self.order(raw)
		self.assertNotIn("charges", get_customer_order(raw))


class TestContextExtrasHook(HookFixtures):
	def setUp(self):
		super().setUp()
		EXTRAS.update(fn=None, calls=[])
		self.addCleanup(EXTRAS.update, fn=None, calls=[])

	def open(self, mode="Take Away"):
		with resolve_hooks("noop_resolver"):
			return open_web_session(self.a["profile"], mode)

	def test_no_hook_adds_nothing(self):
		self.assertNotIn("portal", self.open())

	def test_extras_are_added_under_portal(self):
		EXTRAS["fn"] = lambda s, p: {"delivery_areas": [{"name": "Area A", "fee": 10}], "currency": "AED"}
		with hooks_for("self_ordering_context_extras", "extras_under_test"):
			ctx = self.open("Delivery")
		self.assertEqual(ctx["portal"], {"delivery_areas": [{"name": "Area A", "fee": 10}], "currency": "AED"})
		session, profile = EXTRAS["calls"][0]
		self.assertEqual(session.source, "Web")
		self.assertEqual(session.name, self.session_doc(ctx["session"]).name)
		self.assertEqual(profile.name, self.a["profile"])

	def test_none_or_empty_adds_nothing(self):
		for result in (None, {}):
			EXTRAS["fn"] = lambda s, p, r=result: r
			with hooks_for("self_ordering_context_extras", "extras_under_test"):
				self.assertNotIn("portal", self.open())

	def test_last_registered_wins(self):
		EXTRAS["fn"] = lambda s, p: {"from": "under_test"}
		with hooks_for("self_ordering_context_extras", "extras_under_test", "extras_other"):
			self.assertEqual(self.open()["portal"], {"from": "other"})
		with hooks_for("self_ordering_context_extras", "extras_other", "extras_under_test"):
			self.assertEqual(self.open()["portal"], {"from": "under_test"})

	def test_not_called_for_qr_and_device_sessions(self):
		EXTRAS["fn"] = lambda s, p: {"x": 1}
		with hooks_for("self_ordering_context_extras", "extras_under_test"):
			self.open_real_session(table=True)
			self.open_real_session(table=False)
		self.assertEqual(EXTRAS["calls"], [])

	def test_kiosk_gets_the_declared_member_lookup_only(self):
		from ury.ury.api.self_ordering import _kiosk_extras

		declared = {"identify": ["first.identify", "last.identify"], "card_qr_prefix": ["card:"]}
		with patch("frappe.get_hooks", return_value=declared):
			self.assertEqual(
				_kiosk_extras("Kiosk"), {"member": {"identify": "last.identify", "card_qr_prefix": "card:"}}
			)
			self.assertIsNone(_kiosk_extras("QR Table"))
		for nothing in ({}, {"card_qr_prefix": ["card:"]}):
			with patch("frappe.get_hooks", return_value=nothing):
				self.assertIsNone(_kiosk_extras("Kiosk"))

	def test_offline_menu_is_off_until_ticked(self):
		self.assertFalse(self.open()["capabilities"]["offline_menu_enabled"])
		frappe.db.set_value("URY Self Ordering Profile", self.a["profile"], "enable_offline_menu", 1)
		self.addCleanup(
			frappe.db.set_value, "URY Self Ordering Profile", self.a["profile"], "enable_offline_menu", 0
		)
		frappe.clear_document_cache("URY Self Ordering Profile", self.a["profile"])
		self.assertTrue(self.open()["capabilities"]["offline_menu_enabled"])

	def test_refusal_reaches_the_customer(self):
		def refuse(s, p):
			frappe.throw("Closed today", frappe.ValidationError)

		EXTRAS["fn"] = refuse
		with hooks_for("self_ordering_context_extras", "extras_under_test"):
			with self.assertRaisesRegex(frappe.ValidationError, "Closed today"):
				self.open()

	def test_failures_and_bad_results_are_logged_and_hidden(self):
		def broken(s, p):
			raise RuntimeError("secret internals")

		for fn in (broken, lambda s, p: "text", lambda s, p: {"x": object()}):
			EXTRAS["fn"] = fn
			with hooks_for("self_ordering_context_extras", "extras_under_test"), patch("frappe.log_error") as log_error:
				with self.assertRaises(frappe.ValidationError) as ctx:
					self.open()
			self.assertIn(self.GENERIC, str(ctx.exception))
			self.assertNotIn("secret internals", str(ctx.exception))
			log_error.assert_called_once()
