"""What the payment page of the till is told about methods and the POS Profile."""

import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.ury_pos import api


class TestPaymentMethods(unittest.TestCase):
	def test_each_method_comes_with_its_type(self):
		"""UB-235: the till offers change for the type Cash, whatever the method is called."""
		types = {"Cash AED": "Cash", "Card": "Bank"}
		profile = frappe._dict(payments=[frappe._dict(mode_of_payment=name) for name in types])
		with (
			patch.object(api, "getPosProfile", return_value={"pos_profile": "Main"}),
			patch.object(frappe, "get_doc", MagicMock(return_value=profile)),
			patch.object(frappe, "get_cached_value", side_effect=lambda doctype, name, field: types[name]),
		):
			self.assertEqual(
				[(row["mode_of_payment"], row["type"]) for row in api.getModeOfPayment()], list(types.items())
			)
