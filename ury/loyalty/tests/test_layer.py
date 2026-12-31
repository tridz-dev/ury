"""Layer plumbing: make_invoice dispatch and fail mode, double-award guard, API envelope, boot."""

import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.loyalty import api, boot, guard
from ury.loyalty import invoice as loyalty_invoice
from ury.loyalty import provider as p
from ury.loyalty.tests.utils import FakeDoc, settings


def external(**values):
	prov = MagicMock()
	prov.name = "engine"
	prov.awards_through_erpnext.return_value = False
	prov.settings = settings(provider="engine", **values)
	return prov


class TestMakeInvoiceDispatch(unittest.TestCase):
	def test_claim_and_has_claim_reach_the_provider(self):
		prov = external()
		inv = FakeDoc(name="POS-1")
		with patch.object(loyalty_invoice, "_provider", return_value=prov):
			loyalty_invoice.on_make_invoice(inv, {"pos_loyalty": {"points": 10}})
			loyalty_invoice.on_make_invoice(inv, {})
			loyalty_invoice.on_make_invoice(inv, "not a dict")
		self.assertEqual(
			[c.args[1:] for c in prov.on_make_invoice.call_args_list],
			[({"points": 10}, True), (None, False), (None, False)],
		)

	def test_inactive_layer_does_nothing(self):
		with patch.object(loyalty_invoice, "_provider", return_value=None):
			loyalty_invoice.on_make_invoice(FakeDoc(), {"pos_loyalty": {"points": 10}})

	def test_provider_down_continue_mode_pays_without_points(self):
		prov = external(fail_mode="Continue without points")
		prov.on_make_invoice.side_effect = p.LoyaltyError(p.PROVIDER_DOWN, "down", retryable=True)
		inv = FakeDoc(name="POS-1", redeem_loyalty_points=1, loyalty_points=10, loyalty_amount=5)
		with (
			patch.object(loyalty_invoice, "_provider", return_value=prov),
			patch.object(loyalty_invoice.frappe, "msgprint"),
			patch.object(loyalty_invoice, "_", side_effect=str),
		):
			loyalty_invoice.on_make_invoice(inv, {"pos_loyalty": {"points": 10}})
		self.assertEqual((inv.redeem_loyalty_points, inv.loyalty_points, inv.loyalty_amount), (0, 0, 0))

	def test_provider_down_block_mode_refuses(self):
		prov = external(fail_mode="Block payment")
		prov.on_make_invoice.side_effect = p.LoyaltyError(p.PROVIDER_DOWN, "down")
		with (
			patch.object(loyalty_invoice, "_provider", return_value=prov),
			patch.object(loyalty_invoice.frappe, "throw", side_effect=frappe.ValidationError),
			patch.object(loyalty_invoice, "_", side_effect=str),
		):
			with self.assertRaises(frappe.ValidationError):
				loyalty_invoice.on_make_invoice(FakeDoc(name="POS-1"), {"pos_loyalty": {"points": 10}})


class TestDoubleAward(unittest.TestCase):
	def test_external_provider_bill_cannot_earn_in_erpnext(self):
		inv = FakeDoc(name="POS-1", loyalty_program="LP Brand", customer="C")
		with patch.object(loyalty_invoice, "_provider", return_value=external()):
			loyalty_invoice.before_validate(inv)
		self.assertIsNone(inv.loyalty_program)

	def test_external_tender_uses_the_settings_account(self):
		inv = FakeDoc(name="POS-1", redeem_loyalty_points=1, loyalty_points=10, loyalty_amount=5)
		with patch.object(
			loyalty_invoice,
			"_provider",
			return_value=external(redemption_account="Loyalty - BC", redemption_cost_center="Main - BC"),
		):
			loyalty_invoice.before_validate(inv)
		self.assertEqual(
			(inv.loyalty_redemption_account, inv.loyalty_redemption_cost_center),
			("Loyalty - BC", "Main - BC"),
		)
		self.assertIsNone(inv.loyalty_program)

	def test_guard_refuses_external_provider_next_to_active_program(self):
		with (
			patch.object(guard, "active_programs", return_value=[("LP Brand", "Brand Co")]),
			patch.object(guard.frappe, "throw", side_effect=frappe.ValidationError),
			patch.object(guard, "_", side_effect=str),
		):
			with self.assertRaises(frappe.ValidationError):
				guard.check(external(), {"Brand Co"})

	def test_guard_allows_erpnext_and_clean_companies(self):
		erp = MagicMock()
		erp.awards_through_erpnext.return_value = True
		guard.check(erp)
		with patch.object(guard, "active_programs", return_value=[]):
			guard.check(external(), {"Brand Co"})


class TestApiEnvelope(unittest.TestCase):
	def test_loyalty_error_becomes_ok_false_after_rollback(self):
		@api.answers
		def endpoint():
			raise p.LoyaltyError(p.BELOW_MINIMUM, "too few", min_points=50)

		with patch.object(api, "frappe") as fr:
			got = endpoint()
		fr.db.rollback.assert_called_once()
		self.assertEqual(
			got,
			{
				"ok": False,
				"error": {
					"code": "BELOW_MINIMUM",
					"message": "too few",
					"retryable": False,
					"min_points": 50,
				},
			},
		)

	def test_unexpected_provider_failure_is_provider_down(self):
		@api.answers
		def endpoint():
			raise KeyError("boom")

		with patch.object(api, "frappe") as fr, patch.object(api, "_", side_effect=str):
			fr.PermissionError, fr.ValidationError = frappe.PermissionError, frappe.ValidationError
			got = endpoint()
		self.assertEqual((got["error"]["code"], got["error"]["retryable"]), ("PROVIDER_DOWN", True))
		fr.log_error.assert_called_once()

	def test_permission_errors_still_raise(self):
		@api.answers
		def endpoint():
			raise frappe.PermissionError("no")

		with self.assertRaises(frappe.PermissionError):
			endpoint()


class TestBoot(unittest.TestCase):
	def run_boot(self, roles, prov):
		info = frappe._dict()
		with (
			patch.object(boot, "frappe") as fr,
			patch.object(boot.registry, "active_provider", return_value=prov),
			patch.object(boot, "context", return_value=p.Context(user="u")),
		):
			fr.session.user = "u@example.com"
			fr.get_roles.return_value = roles
			boot.boot_session(info)
		return info

	def test_cashier_gets_the_layer_root_and_capabilities(self):
		prov = MagicMock()
		prov.name = "erpnext"
		prov.capabilities.return_value = p.Capabilities(redeem_requires_code=False)
		prov.missing.return_value = None
		info = self.run_boot(["URY Cashier"], prov)
		self.assertEqual(info.ury_pos_loyalty["method_root"], "ury.loyalty.api")
		self.assertFalse(info.ury_pos_loyalty["lookup_only"])
		self.assertFalse(info.ury_pos_loyalty["capabilities"]["redeem_requires_code"])

	def test_captain_is_lookup_only_and_others_get_nothing(self):
		prov = MagicMock()
		prov.capabilities.return_value = p.Capabilities()
		prov.missing.return_value = None
		self.assertTrue(self.run_boot(["URY Captain"], prov).ury_pos_loyalty["lookup_only"])
		self.assertNotIn("ury_pos_loyalty", self.run_boot(["Accounts User"], prov))
		self.assertNotIn("ury_pos_loyalty", self.run_boot(["URY Cashier"], None))


if __name__ == "__main__":
	unittest.main()
