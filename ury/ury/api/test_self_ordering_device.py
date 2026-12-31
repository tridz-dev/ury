# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# For license information, please see license.txt

from types import SimpleNamespace
from unittest.mock import patch

import frappe
from frappe.tests import IntegrationTestCase

from ury.ury.api import self_ordering as so
from ury.ury.api import self_ordering_device as dev
from ury.ury.doctype.ury_lockout import ury_lockout

DEVICE = "_Test Kiosk Device"
PROFILE = SimpleNamespace(name="_Test Profile", branch="_Test Branch")


def _fake_resolve(device_id, credential):
	if credential != "good":
		frappe.throw("Device not recognized", frappe.PermissionError)
	return PROFILE, None, "Kiosk", DEVICE, "Portrait Kiosk"


class TestHandoffCode(IntegrationTestCase):
	def setUp(self):
		frappe.local.request_ip = "203.0.113.9"
		ury_lockout.clear(dev.LOCKOUT_SCOPE_HANDOFF, "ip:203.0.113.9")

	def tearDown(self):
		ury_lockout.clear(dev.LOCKOUT_SCOPE_HANDOFF, "ip:203.0.113.9")

	def test_code_has_at_least_40_bits(self):
		code = dev.issue_handoff_code("POS-INV-1")["code"]
		self.assertEqual(len(code), dev.HANDOFF_CODE_LENGTH)
		self.assertGreaterEqual(dev.HANDOFF_CODE_LENGTH * 5, 40)
		self.assertEqual(dev.HANDOFF_TTL_SECONDS, 7200)

	def test_claim_reuse_rejected(self):
		code = dev.issue_handoff_code("POS-INV-1", "Take Away")["code"]
		self.assertEqual(dev.claim_handoff_code(code)["invoice"], "POS-INV-1")
		with self.assertRaises(frappe.ValidationError) as ctx:
			dev.claim_handoff_code(code)
		self.assertEqual(ctx.exception.code, "HANDOFF_ALREADY_CLAIMED")

	def test_claim_accepts_lowercase_and_dashes(self):
		code = dev.issue_handoff_code("POS-INV-2")["code"]
		self.assertEqual(dev.claim_handoff_code(f"{code[:5].lower()}-{code[5:]}")["invoice"], "POS-INV-2")

	def test_unknown_code_counts_against_ip_and_locks(self):
		for _i in range(dev.HANDOFF_FAILURES_PER_IP):
			with self.assertRaises(frappe.DoesNotExistError):
				dev.claim_handoff_code("ZZZZZZZZZZ")
		code = dev.issue_handoff_code("POS-INV-3")["code"]
		with self.assertRaises(frappe.ValidationError) as ctx:
			dev.claim_handoff_code(code)  # locked out even with a good code
		self.assertEqual(ctx.exception.code, "LOCKED_OUT")


@patch("ury.ury.api.self_ordering._resolve_device", side_effect=_fake_resolve)
class TestStaffPin(IntegrationTestCase):
	user = "Administrator"

	def setUp(self):
		ury_lockout.clear(dev.LOCKOUT_SCOPE_STAFF_PIN, f"{self.user}@{DEVICE}")
		frappe.set_user(self.user)
		dev.set_staff_pin("4821")

	def tearDown(self):
		ury_lockout.clear(dev.LOCKOUT_SCOPE_STAFF_PIN, f"{self.user}@{DEVICE}")

	def test_pin_login_returns_device_bound_token(self, _m):
		out = dev.staff_pin_login("k1", "good", self.user, "4821")
		_p, device, staff = dev._staff_on_device("k1", "good", out["staff_token"])
		self.assertEqual((device, staff["user"]), (DEVICE, self.user))

	def test_wrong_pin_locks_staff_on_device(self, _m):
		for _i in range(ury_lockout.MAX_FAILURES):
			with self.assertRaises(frappe.PermissionError):
				dev.staff_pin_login("k1", "good", self.user, "0000")
		with self.assertRaises(frappe.ValidationError):
			dev.staff_pin_login("k1", "good", self.user, "4821")  # LOCKED_OUT

	def test_bad_token_refused_for_table_list(self, _m):
		with self.assertRaises(frappe.PermissionError):
			dev.list_branch_tables("k1", "good", "nope")

	def test_pin_must_be_digits(self, _m):
		with self.assertRaises(frappe.ValidationError):
			dev.set_staff_pin("12a")


class TestIdleTimeout(IntegrationTestCase):
	def test_phone_has_no_device_timeout(self):
		self.assertIsNone(dev.device_idle_timeout_seconds(None))

	def test_kiosk_defaults_to_90_seconds(self):
		def get_value(doctype, name, field, *a, **k):
			return {"idle_timeout_seconds": 0, "device_type": "Kiosk"}.get(field)

		with patch.object(frappe.db, "get_value", side_effect=get_value):
			self.assertEqual(dev.device_idle_timeout_seconds(DEVICE), 90)

	def test_the_device_then_90_seconds_for_a_kiosk_and_the_profile_for_others(self):
		def seconds(device, minutes, device_type="Kiosk"):
			values = {"idle_timeout_seconds": device, "session_idle_timeout_minutes": minutes,
				"device_type": device_type, "ordering_profile": "P"}
			with patch.object(frappe.db, "get_value", side_effect=lambda dt, name, field, *a, **k: values.get(field)):
				return dev.device_idle_timeout_seconds(DEVICE)

		self.assertEqual(seconds(45, 30), 45)
		self.assertEqual(seconds(0, 30), 90)
		self.assertEqual(seconds(45, 30, "Table Tablet"), 45)
		self.assertEqual(seconds(0, 10, "Table Tablet"), 600)
		self.assertEqual(seconds(0, 0, "Table Tablet"), 1800)

	def test_the_page_is_told_the_device_time(self):
		profile = frappe._dict(name="P", branch=None)
		with patch.object(dev, "device_idle_timeout_seconds", return_value=45) as asked:
			response = so._ordering_context_response(
				"t", "Kiosk", profile, None, "Portrait Kiosk", session=frappe._dict(device=DEVICE),
			)
			asked.assert_called_once_with(DEVICE)
			phone = so._ordering_context_response("t", "QR Table", profile, "T", "Mobile", session=frappe._dict())
		self.assertEqual(response["idle_timeout_seconds"], 45)
		self.assertNotIn("idle_timeout_seconds", phone)
