"""The ERPNext provider: lookup, quote limits, apply/remove as a payment line, make_invoice claims, earn mapping."""

import unittest
from unittest.mock import MagicMock, patch

from ury.loyalty import provider as p
from ury.loyalty.providers import erpnext as mod
from ury.loyalty.providers.erpnext import ERPNextLoyaltyProvider
from ury.loyalty.tests.utils import BRAND, FRANCHISE_1, SHARED_ROWS, FakeDoc, settings

CTX = p.Context(user="cashier@example.com", company=BRAND, branch="Branch 2", currency="AED")


def provider(**values):
	return ERPNextLoyaltyProvider(settings(**values))


def bill(**values):
	base = dict(
		name="POS-0001",
		customer="CUST-1",
		company=BRAND,
		branch="Branch 2",
		grand_total=100.0,
		rounded_total=100.0,
		currency="AED",
		docstatus=0,
	)
	base.update(values)
	return FakeDoc(base)


class Base(unittest.TestCase):
	def setUp(self):
		self.fr = patch.object(mod, "frappe").start()
		patch.object(mod, "_", side_effect=lambda text: text).start()
		self.fr.throw.side_effect = lambda msg, *a, **k: (_ for _ in ()).throw(Exception(msg))
		self.addCleanup(patch.stopall)

	def member(self, prov, balance=500, point_value=0.5, tier="Gold", program="LP Brand"):
		patch.object(prov, "is_member", return_value=True).start()
		patch.object(prov, "program_for", return_value=program).start()
		patch.object(prov, "conversion_factor", return_value=point_value).start()
		patch.object(
			prov,
			"_member_info",
			return_value={"name": "Asha", "balance": balance, "tier_name": tier, "program": program},
		).start()
		return prov


class TestCapabilities(Base):
	def test_no_code_step_no_holds_tender(self):
		prov = provider(min_redeem_points=20, redeem_step=10, allow_enrol=1, consent_required=0)
		patch.object(prov, "enrol_program", return_value="LP Brand").start()
		patch.object(prov, "conversion_factor", return_value=0.5).start()
		patch.object(prov, "_has_tiers", return_value=True).start()
		caps = prov.capabilities(CTX).as_dict()
		self.assertEqual(caps["redeem_mode"], "tender")
		self.assertFalse(caps["redeem_requires_code"])
		self.assertEqual(caps["code_channels"], [])
		self.assertFalse(caps["holds"])
		self.assertEqual((caps["min_points"], caps["step"], caps["currency_value_per_point"]), (20, 10, 0.5))
		self.assertTrue(caps["tiers"] and caps["enrol"])
		self.assertFalse(caps["consent_required"])
		self.assertFalse(caps["games"] or caps["rewards"] or caps["vouchers"])


class TestLookup(Base):
	def test_member_found_with_server_tier_name(self):
		prov = self.member(provider())
		with patch.object(mod.phones, "find_customers", return_value=["CUST-1"]):
			got = prov.lookup("+971500000001", CTX).as_dict()
		self.assertEqual(
			got,
			{
				"found": True,
				"customer": "CUST-1",
				"member_id": "CUST-1",
				"name": "Asha",
				"tier_name": "Gold",
				"has_points": True,
			},
		)

	def test_customer_not_enrolled_can_be_offered_enrolment(self):
		prov = provider()
		patch.object(prov, "is_member", return_value=False).start()
		with patch.object(mod.phones, "find_customers", return_value=["CUST-9"]):
			got = prov.lookup("0500000009", CTX)
		self.assertEqual((got.found, got.customer), (False, "CUST-9"))

	def test_unknown_phone(self):
		with patch.object(mod.phones, "find_customers", return_value=[]):
			self.assertFalse(provider().lookup("0500000000", CTX).found)


class TestQuote(Base):
	def test_max_is_balance_bill_and_cap_in_steps(self):
		prov = self.member(
			provider(max_redeem_points=150, redeem_step=25, min_redeem_points=50),
			balance=500,
			point_value=0.5,
		)
		q = prov.quote(bill(), None, "CUST-1", None, CTX)
		# bill 100 / 0.5 = 200 points, cap 150, balance 500 -> 150 (a multiple of 25)
		self.assertEqual(
			(q.max_points, q.min_points, q.step, q.point_value, q.balance), (150, 50, 25, 0.5, 500)
		)
		self.assertIsNone(q.redeem_token)

	def test_bill_caps_points(self):
		prov = self.member(provider(), balance=1000, point_value=1)
		self.assertEqual(
			prov.quote(bill(rounded_total=0, grand_total=42.7), None, "CUST-1", None, CTX).max_points, 42
		)

	def test_not_a_member(self):
		prov = provider()
		patch.object(prov, "is_member", return_value=False).start()
		with self.assertRaises(p.LoyaltyError) as ctx:
			prov.quote(bill(), None, "CUST-1", None, CTX)
		self.assertEqual(ctx.exception.code, p.NOT_FOUND)

	def test_contract_errors_for_points(self):
		prov = provider()
		q = p.Quote(balance=300, point_value=1, min_points=50, max_points=200, step=10)
		for points, code in (
			(0, p.INVALID_POINTS),
			(400, p.INSUFFICIENT_POINTS),
			(20, p.BELOW_MINIMUM),
			(250, p.REDEEM_CAP_EXCEEDED),
			(55, p.INVALID_POINTS),
		):
			with self.assertRaises(p.LoyaltyError) as ctx:
				prov.check_points(q, points)
			self.assertEqual(ctx.exception.code, code, points)
		prov.check_points(q, 120)  # allowed


class TestApplyRemove(Base):
	def test_apply_sets_erpnext_fields_and_saves(self):
		prov = self.member(provider(), balance=500, point_value=0.5)
		inv = bill(customer="Walk-in")
		got = prov.apply(inv, 80, None, "CUST-1", CTX)
		self.assertEqual(
			(inv.customer, inv.redeem_loyalty_points, inv.loyalty_points, inv.loyalty_program),
			("CUST-1", 1, 80, "LP Brand"),
		)
		self.assertEqual(inv.loyalty_amount, 40.0)
		self.assertEqual(inv.saved, 1)
		self.assertEqual(got.as_dict()["redeem_mode"], "tender")
		self.assertEqual((got.points, got.amount), (80, 40.0))

	def test_reapply_ignores_the_bills_own_points(self):
		prov = self.member(provider(), balance=500, point_value=1)
		inv = bill(redeem_loyalty_points=1, loyalty_points=90, loyalty_amount=90)
		prov.apply(inv, 100, None, "CUST-1", CTX)  # 100 fits a 100 bill although 90 were already on it
		self.assertEqual(inv.loyalty_points, 100)

	def test_remove_clears_and_saves(self):
		inv = bill(redeem_loyalty_points=1, loyalty_points=80, loyalty_amount=40)
		provider().remove(inv, CTX)
		self.assertEqual(
			(inv.redeem_loyalty_points, inv.loyalty_points, inv.loyalty_amount, inv.saved), (0, 0, 0, 1)
		)

	def test_remove_without_points_does_not_save(self):
		inv = bill()
		provider().remove(inv, CTX)
		self.assertIsNone(inv.get("saved"))


class TestMakeInvoiceClaim(Base):
	def test_reopened_dialog_keeps_the_points(self):
		inv = bill(redeem_loyalty_points=1, loyalty_points=80, loyalty_amount=40)
		provider().on_make_invoice(inv, None, has_claim=False)
		self.assertEqual(inv.loyalty_points, 80)

	def test_explicit_null_drops_the_points(self):
		inv = bill(redeem_loyalty_points=1, loyalty_points=80, loyalty_amount=40)
		provider().on_make_invoice(inv, None, has_claim=True)
		self.assertEqual((inv.redeem_loyalty_points, inv.loyalty_points, inv.loyalty_amount), (0, 0, 0))

	def test_changed_points_are_refused(self):
		inv = bill(redeem_loyalty_points=1, loyalty_points=80, loyalty_amount=40)
		with self.assertRaises(Exception):
			provider().on_make_invoice(inv, {"points": 60}, has_claim=True)

	def test_matching_claim_is_reasserted(self):
		prov = provider()
		patch.object(prov, "program_for", return_value="LP Brand").start()
		patch.object(prov, "conversion_factor", return_value=0.5).start()
		inv = bill(redeem_loyalty_points=1, loyalty_points=80, loyalty_amount=0)
		prov.on_make_invoice(inv, {"points": 80}, has_claim=True)
		self.assertEqual((inv.loyalty_program, inv.loyalty_amount), ("LP Brand", 40.0))


class TestInvoiceValidate(Base):
	def shared_provider(self, **values):
		return provider(program_companies=SHARED_ROWS, **values)

	def test_bill_earns_in_its_own_companys_program(self):
		prov = self.shared_provider()
		patch.object(prov, "is_member", return_value=True).start()
		with patch.object(mod.sp, "ensure_local_points") as ensure:
			inv = bill(company=FRANCHISE_1, branch="F1 Main", loyalty_program="LP Brand")
			prov.on_invoice_validate(inv)
		self.assertEqual(inv.loyalty_program, "LP F1")
		ensure.assert_called_once()

	def test_non_participating_branch_neither_earns_nor_redeems(self):
		prov = self.shared_provider()
		patch.object(prov, "is_member", return_value=True).start()
		inv = bill(branch="Branch 3", loyalty_program="LP Brand")
		prov.on_invoice_validate(inv)
		self.assertIsNone(inv.loyalty_program)
		inv = bill(branch="Branch 3", redeem_loyalty_points=1, loyalty_points=10)
		with self.assertRaises(Exception):
			prov.on_invoice_validate(inv)

	def test_earn_off_keeps_redeem(self):
		prov = self.shared_provider(earn_mode="Off")
		patch.object(prov, "is_member", return_value=True).start()
		with patch.object(mod.sp, "ensure_local_points"):
			inv = bill()
			prov.on_invoice_validate(inv)
			self.assertIsNone(inv.loyalty_program)
			inv = bill(redeem_loyalty_points=1, loyalty_points=10)
			prov.on_invoice_validate(inv)
			self.assertEqual(inv.loyalty_program, "LP Brand")

	def test_returns_and_consolidated_bills_are_left_alone(self):
		prov = self.shared_provider()
		for inv in (bill(is_return=1, loyalty_program="X"), bill(is_consolidated=1, loyalty_program="X")):
			prov.on_invoice_validate(inv)
			self.assertEqual(inv.loyalty_program, "X")


if __name__ == "__main__":
	unittest.main()
