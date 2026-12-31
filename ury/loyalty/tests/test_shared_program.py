"""Shared program: one program across the brand's branches and two franchise companies."""

import unittest
from unittest.mock import call, patch

from ury.loyalty import shared_program as sp
from ury.loyalty.tests.utils import BRAND, FRANCHISE_1, FRANCHISE_2, SHARED_ROWS, FakeDoc, settings


def shared():
	return sp.SharedProgram.from_settings(settings(program_companies=SHARED_ROWS))


class TestMapping(unittest.TestCase):
	def test_pairs_owner_first_and_unique(self):
		self.assertEqual(
			shared().pairs(), [(BRAND, "LP Brand"), (FRANCHISE_1, "LP F1"), (FRANCHISE_2, "LP F2")]
		)
		self.assertEqual(shared().owner_program, "LP Brand")

	def test_program_for_company(self):
		s = shared()
		self.assertEqual(s.program_for(FRANCHISE_1), "LP F1")
		self.assertIsNone(s.program_for("Elsewhere Ltd"))

	def test_branch_rows_limit_a_company(self):
		s = shared()
		self.assertTrue(s.participates(BRAND, "Branch 2"))
		self.assertFalse(s.participates(BRAND, "Branch 3"))
		self.assertTrue(s.participates(FRANCHISE_2, "Any Branch"))  # no branch rows: every branch
		self.assertFalse(s.participates("Elsewhere Ltd"))

	def test_no_rows_is_not_shared(self):
		self.assertFalse(sp.SharedProgram.from_settings(settings()).is_shared)
		self.assertFalse(sp.SharedProgram.from_settings(None).is_shared)

	def test_member_program(self):
		self.assertTrue(shared().is_member_program("LP F2"))
		self.assertFalse(shared().is_member_program("LP Other"))


class TestPlanTransfers(unittest.TestCase):
	def entries(self):
		return [
			{
				"name": "LPE-B",
				"company": BRAND,
				"loyalty_program": "LP Brand",
				"available": 50,
				"expiry_date": "2027-06-01",
			},
			{
				"name": "LPE-F1",
				"company": FRANCHISE_1,
				"loyalty_program": "LP F1",
				"available": 80,
				"expiry_date": "2027-03-01",
			},
			{
				"name": "LPE-F1b",
				"company": FRANCHISE_1,
				"loyalty_program": "LP F1",
				"available": 30,
				"expiry_date": "2027-09-01",
			},
		]

	def test_soonest_expiry_first(self):
		plan = sp.plan_transfers(100, self.entries())
		self.assertEqual([(s["name"], n) for s, n in plan], [("LPE-F1", 80), ("LPE-B", 20)])

	def test_shortfall_takes_all_there_is(self):
		plan = sp.plan_transfers(500, self.entries())
		self.assertEqual(sum(n for _s, n in plan), 160)

	def test_nothing_needed(self):
		self.assertEqual(sp.plan_transfers(0, self.entries()), [])
		self.assertEqual(sp.plan_transfers(-5, self.entries()), [])


class TestTier(unittest.TestCase):
	RULES = (
		{"tier_name": "Gold", "min_spent": 5000},
		{"tier_name": "Silver", "min_spent": 0},
		{"tier_name": "Platinum", "min_spent": 20000},
	)

	def test_summed_spend_picks_the_tier(self):
		self.assertEqual(sp.tier_for(0, self.RULES)["tier_name"], "Silver")
		self.assertEqual(sp.tier_for(7000, self.RULES)["tier_name"], "Gold")
		self.assertEqual(sp.tier_for(20000, self.RULES)["tier_name"], "Platinum")
		self.assertIsNone(sp.tier_for(100, []))


class TestBalance(unittest.TestCase):
	def test_balance_sums_every_company(self):
		ledger = {
			(BRAND, "LP Brand"): {"loyalty_points": 40, "total_spent": 400},
			(FRANCHISE_1, "LP F1"): {"loyalty_points": 100, "total_spent": 1000},
			(FRANCHISE_2, "LP F2"): {"loyalty_points": 0, "total_spent": 0},
		}
		with patch.object(sp, "_totals", side_effect=lambda c, prog, comp, d: ledger[(comp, prog)]):
			self.assertEqual(
				sp.balance(shared(), "CUST-1", on_date="2026-12-30"), {"points": 140, "total_spent": 1400}
			)

	def test_balance_without_shared_program_is_one_company(self):
		with patch.object(sp, "_totals", return_value={"loyalty_points": 7, "total_spent": 70}) as totals:
			self.assertEqual(
				sp.balance(sp.SharedProgram(), "C", company=BRAND, program="LP Brand", on_date="2026-12-30")[
					"points"
				],
				7,
			)
		totals.assert_called_once()


class TestEarnAtFranchiseRedeemAtBranch(unittest.TestCase):
	"""The customer earned 100 points at Franchise 1 and redeems 60 at the brand's Branch 2."""

	def invoice(self, points=60):
		return FakeDoc(
			name="POS-0001",
			customer="CUST-1",
			company=BRAND,
			branch="Branch 2",
			posting_date="2026-12-30",
			doctype="POS Invoice",
			redeem_loyalty_points=1,
			loyalty_points=points,
		)

	def run_ensure(self, local, entries, points=60):
		moved = []
		with (
			patch.object(sp, "frappe") as fr,
			patch.object(sp, "local_points", return_value=local),
			patch.object(sp, "available_entries", side_effect=lambda c, comp, prog, d: entries.get(comp, [])),
			patch.object(
				sp,
				"_transfer",
				side_effect=lambda inv, src, n, comp, prog, d: moved.append((src["name"], n, comp, prog)),
			),
		):
			got = sp.ensure_local_points(shared(), self.invoice(points))
		return got, moved, fr.db.sql

	def test_missing_points_move_from_the_franchise(self):
		entries = {
			FRANCHISE_1: [
				{
					"name": "LPE-F1",
					"company": FRANCHISE_1,
					"loyalty_program": "LP F1",
					"available": 100,
					"expiry_date": "2027-12-30",
				}
			]
		}
		got, moved, sql = self.run_ensure(local=0, entries=entries)
		self.assertEqual(got, 60)
		self.assertEqual(moved, [("LPE-F1", 60, BRAND, "LP Brand")])
		self.assertIn("for update", sql.call_args[0][0])  # the member row is locked first

	def test_only_the_shortfall_moves(self):
		entries = {
			FRANCHISE_1: [
				{
					"name": "LPE-F1",
					"company": FRANCHISE_1,
					"loyalty_program": "LP F1",
					"available": 100,
					"expiry_date": "2027-12-30",
				}
			]
		}
		got, moved, _sql = self.run_ensure(local=45, entries=entries)
		self.assertEqual((got, moved), (15, [("LPE-F1", 15, BRAND, "LP Brand")]))

	def test_enough_local_points_moves_nothing(self):
		got, moved, _sql = self.run_ensure(local=60, entries={})
		self.assertEqual((got, moved), (0, []))

	def test_not_redeeming_does_nothing(self):
		inv = self.invoice()
		inv.redeem_loyalty_points = 0
		self.assertEqual(sp.ensure_local_points(shared(), inv), 0)

	def test_transfer_pair_nets_to_zero(self):
		inserted = []

		class Doc(dict):
			def __init__(self, d):
				super().__init__(d)
				self.flags = type("F", (), {})()
				self.name = f"LPE-NEW-{len(inserted) + 1}"

			def insert(self):
				inserted.append(self)

		source = {
			"name": "LPE-F1",
			"company": FRANCHISE_1,
			"loyalty_program": "LP F1",
			"available": 100,
			"expiry_date": "2027-12-30",
			"loyalty_program_tier": "Silver",
		}
		with patch.object(sp, "frappe") as fr:
			fr.get_doc.side_effect = Doc
			sp._transfer(self.invoice(), source, 60, BRAND, "LP Brand", "2026-12-30")
		credit, debit = inserted
		self.assertEqual(
			(credit["company"], credit["loyalty_program"], credit["loyalty_points"]), (BRAND, "LP Brand", 60)
		)
		self.assertEqual(
			(debit["company"], debit["loyalty_program"], debit["loyalty_points"]), (FRANCHISE_1, "LP F1", -60)
		)
		self.assertEqual(debit["redeem_against"], "LPE-F1")
		self.assertEqual((debit["invoice_type"], debit["invoice"]), ("Loyalty Point Entry", credit.name))
		self.assertEqual(credit["purchase_amount"] + debit["purchase_amount"], 0)  # no spend: the tier stays
		self.assertEqual(credit["expiry_date"], debit["expiry_date"])
		self.assertNotIn("invoice", credit)  # ERPNext skips entries of the redeeming invoice itself
		self.assertEqual(credit.get("invoice_type"), "POS Invoice")  # else no bill can draw from it


if __name__ == "__main__":
	unittest.main()
