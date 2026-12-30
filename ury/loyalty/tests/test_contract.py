"""The frozen contract: error codes, capability keys, registry."""

import unittest
from unittest.mock import patch

from ury.loyalty import provider as p
from ury.loyalty import registry
from ury.loyalty.providers.erpnext import ERPNextLoyaltyProvider

CAPABILITY_KEYS = {
	"provider_label",
	"currency_value_per_point",
	"redeem_mode",
	"redeem_requires_code",
	"code_channels",
	"holds",
	"min_points",
	"max_points",
	"step",
	"per_bill_cap",
	"tiers",
	"enrol",
	"consent_required",
	"history",
	"rewards",
	"vouchers",
	"stamps",
	"games",
	"gift",
	"referral",
}


class TestContract(unittest.TestCase):
	def test_contract_error_codes(self):
		self.assertEqual(
			p.CONTRACT_ERRORS,
			{
				"NOT_FOUND",
				"OPTED_OUT",
				"INSUFFICIENT_POINTS",
				"BELOW_MINIMUM",
				"REDEEM_CAP_EXCEEDED",
				"CODE_REQUIRED",
				"CODE_INVALID",
				"PROVIDER_DOWN",
			},
		)

	def test_error_envelope(self):
		err = p.LoyaltyError(p.CODE_INVALID, "wrong", reason="CODE_EXPIRED", min_points=5)
		self.assertEqual(
			err.as_dict(),
			{
				"code": "CODE_INVALID",
				"message": "wrong",
				"retryable": False,
				"reason": "CODE_EXPIRED",
				"min_points": 5,
			},
		)
		self.assertTrue(p.LoyaltyError(p.PROVIDER_DOWN, retryable=True).retryable)

	def test_unknown_code_is_a_programming_error(self):
		with self.assertRaises(ValueError):
			p.LoyaltyError("WHATEVER")

	def test_capability_keys_are_the_contract(self):
		self.assertEqual(set(p.Capabilities().as_dict()), CAPABILITY_KEYS)

	def test_dataclass_payloads(self):
		self.assertEqual(
			p.Redemption(points=10, amount=5.0).as_dict(),
			{
				"ok": True,
				"points": 10,
				"amount": 5.0,
				"redeem_mode": "tender",
				"hold_id": None,
				"expires_at": None,
			},
		)
		self.assertTrue(p.Quote(balance=1, point_value=1).as_dict()["ok"])


class Dummy(p.LoyaltyProvider):
	def capabilities(self, ctx):
		return p.Capabilities()

	def lookup(self, phone, ctx):
		return p.Member(found=False)

	def summary(self, customer, ctx): ...
	def quote(self, invoice, phone, customer, code, ctx): ...
	def apply(self, invoice, points, redeem_token, customer, ctx): ...
	def remove(self, invoice, ctx): ...
	def status(self, invoice, ctx): ...


class TestRegistry(unittest.TestCase):
	def test_parse_entry(self):
		self.assertEqual(registry.parse_entry("x:a.b.C"), ("x", "a.b.C"))
		for bad in ("nocolon", ":a.b", "x:", "x:a-b.C", None, 3):
			self.assertIsNone(registry.parse_entry(bad))

	def test_builtin_first_and_not_replaceable(self):
		got = registry.registered(
			["erpnext:evil.Provider", "engine:app.loyalty.Engine", "engine:app.other.Engine", "junk"]
		)
		self.assertEqual(
			got,
			{
				"erpnext": "ury.loyalty.providers.erpnext.ERPNextLoyaltyProvider",
				"engine": "app.loyalty.Engine",
			},
		)

	def test_load_and_get_provider(self):
		with (
			patch.object(registry.frappe, "get_hooks", return_value=["dummy:tests.Dummy"]),
			patch.object(registry.frappe, "get_attr", return_value=Dummy),
		):
			prov = registry.get_provider(settings={"provider": "dummy"})
		self.assertIsInstance(prov, Dummy)
		self.assertEqual(prov.name, "dummy")
		self.assertFalse(prov.awards_through_erpnext())

	def test_builtin_erpnext_loads(self):
		import importlib

		def get_attr(path):
			module, _dot, attr = path.rpartition(".")
			return getattr(importlib.import_module(module), attr)

		with (
			patch.object(registry.frappe, "get_hooks", return_value=[]),
			patch.object(registry.frappe, "get_attr", side_effect=get_attr),
		):
			self.assertIs(registry.load_class("erpnext"), ERPNextLoyaltyProvider)

	def test_non_provider_class_is_refused(self):
		with (
			patch.object(registry.frappe, "get_hooks", return_value=["bad:x.Y"]),
			patch.object(registry.frappe, "get_attr", return_value=dict),
		):
			with self.assertRaises(p.LoyaltyError) as ctx:
				registry.load_class("bad")
		self.assertEqual(ctx.exception.code, p.PROVIDER_DOWN)

	def test_unknown_provider(self):
		with patch.object(registry.frappe, "get_hooks", return_value=[]):
			with self.assertRaises(p.LoyaltyError) as ctx:
				registry.load_class("nope")
		self.assertEqual(ctx.exception.code, p.DISABLED)

	def test_inactive_when_settings_missing_or_disabled(self):
		with patch.object(registry, "get_settings", side_effect=Exception("no doctype")):
			self.assertIsNone(registry.active_provider())
		with patch.object(registry, "get_settings", return_value={"enabled": 0}):
			self.assertIsNone(registry.active_provider())


if __name__ == "__main__":
	unittest.main()
