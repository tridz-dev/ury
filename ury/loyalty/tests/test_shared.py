"""No points liability where points earned in one company can be used in another: each way that can happen."""

import unittest
from datetime import date
from unittest.mock import MagicMock, patch

import frappe

from ury.loyalty import accounting, liability, status
from ury.loyalty.tests.utils import settings


class TestShared(unittest.TestCase):
	def why(self, tills=("A",), earning=(), declared=1, **values):
		row = frappe._dict(idx=1, company="A", method=accounting.LIABILITY, points_not_shared=declared)
		values.setdefault("provider", "engine")
		provider = MagicMock(earning_companies=MagicMock(return_value=set(earning)))
		with patch.object(status, "till_profiles", return_value=[frappe._dict(company=c) for c in tills]), patch.object(
			accounting.registry, "get_provider", return_value=provider
		), patch.object(accounting, "_", str):
			return accounting.sharing(settings(company_accounting=[row], **values), row)

	def test_one_company_alone_is_allowed(self):
		self.assertIsNone(self.why())
		self.assertIsNone(self.why(earning={"A"}))
		self.assertIsNone(self.why(provider="erpnext", declared=0))

	def test_a_shared_erpnext_program(self):
		rows = [frappe._dict(company="A"), frappe._dict(company="B")]
		self.assertIn("B", self.why(provider="erpnext", program_companies=rows))

	def test_tills_of_two_companies_on_one_external_pool(self):
		self.assertIn("B", self.why(tills=("A", "B")))
		self.assertIsNone(self.why(tills=("A", "B"), provider="erpnext"))

	def test_another_companys_bills_earning_in_the_pool(self):
		self.assertIn("B", self.why(earning={"B"}))

	def test_sellers_this_site_cannot_see_have_to_be_ruled_out(self):
		self.assertTrue(self.why(declared=0))

	def test_the_job_posts_nothing_where_points_are_shared(self):
		row = frappe._dict(company="A", method=accounting.LIABILITY, expected_use_share=100)
		with patch.object(liability.registry, "get_settings", return_value=settings(company_accounting=[row])), patch.object(
			liability.accounting, "sharing", return_value="shared"
		), patch.object(liability, "_", str):
			with self.assertRaises(liability.Stop) as stop:
				liability.figures("A", date(2026, 1, 1))
		self.assertIn("shared", str(stop.exception))


if __name__ == "__main__":
	unittest.main()
