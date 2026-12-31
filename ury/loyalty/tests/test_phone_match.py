"""One phone number, however it is written and in whichever of the two Customer fields it is saved."""

import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.loyalty import phone as phones
from ury.loyalty import provider as p
from ury.loyalty.providers.erpnext import ERPNextLoyaltyProvider
from ury.loyalty.tests.utils import BRAND, FakeDoc, settings

CTX = p.Context(user="cashier@example.com", company=BRAND, currency="AED")
WRITTEN = ("+971501234567", "+971 50 123 4567", "00971501234567", "971501234567", "0501234567", "050 123-4567", "501234567")
PHONE = WRITTEN[0]


class TestPhoneMatch(unittest.TestCase):
	def setUp(self):
		self.customers, self.members, self.country, self.created = [], set(), "AE", []

		def get_all(doctype, filters, or_filters, fields, order_by):
			# LIKE: the digits in this order, with anything between them
			wanted = or_filters[0][2].strip("%").split("%")
			rows = [row for row in self.customers if any(self.like(row.get(field), wanted) for field, *_ in or_filters)]
			return [row for row in rows if "disabled" not in filters or not row.get("disabled")]

		def new_doc(_doctype):
			doc = MagicMock()
			doc.name = "NEW"
			doc.insert.side_effect = lambda: self.created.append(doc)
			return doc

		self.db = MagicMock()
		self.db.get_value.side_effect = lambda _doctype, name, fields, **k: next(
			tuple(row.get(field) for field in fields) for row in self.customers if row.name == name
		)
		self.provider = ERPNextLoyaltyProvider(settings(allow_enrol=1))
		for patcher in (
			patch.object(frappe, "get_all", side_effect=get_all),
			patch.object(frappe, "new_doc", side_effect=new_doc),
			patch.object(frappe, "db", self.db),
			patch.object(phones, "region", side_effect=lambda company=None: self.country),
			patch("ury.loyalty.providers.erpnext._", side_effect=lambda text: text),
			patch.object(self.provider, "is_member", side_effect=lambda name, company=None: name in self.members),
			patch.object(self.provider, "enrol_program", return_value="LP"),
			patch.object(self.provider, "_member_info", side_effect=lambda name, ctx: dict(
				name=name, balance=10, tier_name=None, program="LP")),
		):
			patcher.start()
			self.addCleanup(patcher.stop)

	@staticmethod
	def like(value, wanted):
		rest = iter(value or "")
		return all(digit in rest for digit in wanted)

	def customer(self, name, member=False, **values):
		self.customers.append(frappe._dict(name=name, **values))
		if member:
			self.members.add(name)

	def shared(self, call):
		with self.assertRaises(p.LoyaltyError) as raised:
			call()
		self.assertEqual(raised.exception.code, p.PHONE_SHARED)

	def test_every_way_of_writing_it_in_both_fields(self):
		for field in ("mobile_no", "mobile_number"):
			for saved in WRITTEN:
				self.customers, self.members = [], set()
				self.customer("C1", member=True, **{field: saved})
				for typed in WRITTEN:
					with self.subTest(field=field, saved=saved, typed=typed):
						self.assertEqual(self.provider.lookup(typed, CTX).member_id, "C1")

	def test_another_number_with_the_same_end_is_not_this_member(self):
		for other in ("+966501234567", "0551234567", "+9715012345678", "+97150123456"):
			self.customers, self.members = [], set()
			self.customer("C1", member=True, mobile_number=other)
			with self.subTest(other):
				self.assertEqual(self.provider.lookup(PHONE, CTX).as_dict()["customer"], None)

	def test_a_local_number_that_could_be_foreign(self):
		self.country = "IN"
		self.customer("C1", member=True, mobile_number="6591234567")
		self.assertEqual(self.provider.lookup("+916591234567", CTX).member_id, "C1")
		self.assertFalse(self.provider.lookup("+6591234567", CTX).found)  # Singapore

	def test_a_disabled_customer_is_not_found(self):
		self.customer("C1", member=True, mobile_number=PHONE, disabled=1)
		self.assertFalse(self.provider.lookup(PHONE, CTX).found)

	def test_two_customers_and_one_member(self):
		self.customer("C1", mobile_number=PHONE)
		self.customer("C2", member=True, mobile_no="0501234567")
		self.assertEqual(self.provider.lookup(PHONE, CTX).member_id, "C2")
		self.assertTrue(self.provider.enrol(PHONE, "Sara", True, CTX).already_member)

	def test_two_members_are_not_guessed_between(self):
		self.customer("C1", member=True, mobile_number=PHONE)
		self.customer("C2", member=True, mobile_no="0501234567")
		bill = FakeDoc(name="B1", customer="C1", company=BRAND)
		self.shared(lambda: self.provider.lookup(PHONE, CTX))
		self.shared(lambda: self.provider.enrol(PHONE, "Sara", True, CTX))
		self.shared(lambda: self.provider.quote(bill, PHONE, None, None, CTX))

	def test_two_customers_who_are_no_members(self):
		self.customer("C1", mobile_number=PHONE)
		self.customer("C2", mobile_no="0501234567")
		found = self.provider.lookup(PHONE, CTX)
		self.assertEqual((found.found, found.customer), (False, None))
		self.shared(lambda: self.provider.enrol(PHONE, "Sara", True, CTX))
		self.assertEqual((self.created, self.db.set_value.called), ([], False))

	def test_join_takes_the_customer_the_till_saved(self):
		self.customer("C1", mobile_number="050 123 4567")
		self.assertEqual(self.provider.enrol(PHONE, "Sara", True, CTX).customer, "C1")
		self.assertEqual(self.created, [])
		self.db.set_value.assert_called_once_with("Customer", "C1", "loyalty_program", "LP")

	def test_a_new_member_gets_both_fields(self):
		self.assertEqual(self.provider.enrol(PHONE, "Sara", True, CTX).customer, "NEW")
		self.assertEqual((self.created[0].mobile_no, self.created[0].mobile_number), (PHONE, PHONE))

	def test_a_typed_number_is_not_answered_with_the_member_on_the_bill(self):
		self.customer("C1", member=True, mobile_number=PHONE)
		bill = FakeDoc(name="B1", customer="C1", company=BRAND)
		with self.assertRaises(p.LoyaltyError) as raised:
			self.provider.quote(bill, "+971559999999", None, None, CTX)
		self.assertEqual(raised.exception.code, p.NOT_FOUND)

	def test_status_gives_the_phone_the_till_saved(self):
		self.customer("C1", member=True, mobile_number=PHONE)
		self.customer("C2", member=True, mobile_no="0501234567", mobile_number="")
		for name, phone in (("C1", PHONE), ("C2", "0501234567")):
			bill = FakeDoc(name="B1", customer=name, company=BRAND)
			self.assertEqual(self.provider.status(bill, CTX).phone, phone)


class TestRegion(unittest.TestCase):
	def test_the_companys_country_comes_first(self):
		values = {("Company", "Brand"): "United Arab Emirates", ("Company", "New"): None,
			("Country", "United Arab Emirates"): "ae", ("Country", "India"): "in"}
		with patch.object(frappe, "get_cached_value", side_effect=lambda doctype, name, _f: values[doctype, name]), patch.object(
			frappe, "db", MagicMock(get_single_value=MagicMock(return_value="India"))
		):
			self.assertEqual([phones.region(name) for name in ("Brand", "New", None)], ["AE", "IN", "IN"])


if __name__ == "__main__":
	unittest.main()
