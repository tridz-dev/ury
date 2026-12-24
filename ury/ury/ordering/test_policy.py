# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# See license.txt

"""Built-in order rules: delivery fee, delivery areas and minimum order."""

import json
from unittest.mock import patch

import frappe

from ury.ury.api import test_self_ordering_session_endpoints as endpoints
from ury.ury.api.self_ordering import _delivery_available, _resolve_hook_fn, get_web_branches, open_web_session
from ury.ury.api.self_ordering_modes import set_session_service_mode
from ury.ury.api.service_mode_registry import get_service_modes
from ury.ury.ordering import policy
from ury.ury.tests.factories import make_customer

PHONE = "+15550100123"
DETAILS = {"name": "Ann Lee", "phone": PHONE, "address": "12 Long Road"}


class PolicyFixtures(endpoints.HookFixtures):
	def _reset_profile(self):
		doc = frappe.get_doc("URY Self Ordering Profile", self.a["profile"])
		doc.update({"apply_order_rules": 0, "delivery_fee": 0, "delivery_fee_account": None})
		doc.set("delivery_areas", [])
		doc.set("service_modes", [])
		doc.save(ignore_permissions=True)
		super()._reset_profile()

	def configure(self, areas=(), minimums=None, **values):
		doc = frappe.get_doc("URY Self Ordering Profile", self.a["profile"])
		doc.update({"apply_order_rules": 1, "delivery_fee_account": self.fee_account, **values})
		doc.set("delivery_areas", [{"enabled": 1, **area} for area in areas])
		doc.set("service_modes", [
			{"service_mode": mode, "enabled": 1, "minimum_order": amount} for mode, amount in (minimums or {}).items()
		])
		doc.save(ignore_permissions=True)
		return doc

	def open(self, mode="Delivery"):
		return open_web_session(self.a["profile"], mode)["session"]

	def place(self, raw, **fields):
		frappe.local.form_dict = frappe._dict(fields)
		try:
			return self.order(raw)[0]
		finally:
			frappe.local.form_dict = frappe._dict()

	def fees(self, out):
		return [t.tax_amount for t in self.invoice(out).taxes if t.account_head == self.fee_account]


class TestRulesOff(PolicyFixtures):
	def test_new_profile_has_the_rules_off(self):
		doc = frappe.new_doc("URY Self Ordering Profile")
		self.assertFalse(doc.apply_order_rules)
		self.assertFalse(policy.rules_on(doc))

	def test_delivery_stays_refused(self):
		self.configure(apply_order_rules=0, delivery_fee=10)
		profile = frappe.get_doc("URY Self Ordering Profile", self.a["profile"])
		self.assertFalse(_delivery_available(profile))
		self.assertFalse(_delivery_available())
		self.assertIsNone(_resolve_hook_fn(profile))
		with self.assertRaisesRegex(frappe.ValidationError, "Delivery ordering is not available"):
			self.open()
		listed = {b["branch"]: b["order_types"] for b in get_web_branches()}
		self.assertEqual(listed[self.a["branch"]], ["Take Away"])

	def test_settings_have_no_effect_on_an_order(self):
		self.configure(apply_order_rules=0, delivery_fee=10, minimums={"PICKUP": 1000000})
		context = open_web_session(self.a["profile"], "Take Away")
		self.assertNotIn("portal", context)
		out = self.place(context["session"], name="Ann Lee", phone="not a phone", area="Nowhere")
		self.assertEqual((out["charges"], out["min_total"]), ([], None))
		invoice = self.invoice(out)
		self.assertNotEqual(invoice.contact_display, "Ann Lee")
		self.assertEqual(self.fees(out), [])


class TestDeliveryFee(PolicyFixtures):
	def test_flat_fee_is_charged_once(self):
		self.configure(delivery_fee=10)
		raw = self.open()
		out = self.place(raw, **DETAILS)
		self.assertEqual(self.fees(out), [10])
		self.assertEqual(out["charges_total"], 10)
		# a later order on the session needs no details and adds no second fee
		self.assertEqual(self.fees(self.place(raw)), [10])

	def test_fee_is_not_charged_on_take_away(self):
		self.configure(delivery_fee=10)
		self.assertEqual(self.fees(self.place(self.open("Take Away"))), [])

	def test_area_fee_inherits_overrides_or_is_free(self):
		self.configure(delivery_fee=10, areas=[
			{"area_name": "North"},
			{"area_name": "South", "override_fee": 1, "fee": 25},
			{"area_name": "Centre", "override_fee": 1, "fee": 0},
		])
		for area, expected in (("North", [10]), ("South", [25]), ("Centre", [])):
			with self.subTest(area=area):
				self.assertEqual(self.fees(self.place(self.open(), area=area, **DETAILS)), expected)

	def test_moving_to_a_free_area_clears_the_earlier_fee(self):
		self.configure(delivery_fee=10, areas=[
			{"area_name": "North"}, {"area_name": "Centre", "override_fee": 1, "fee": 0},
		])
		raw = self.open()
		self.assertEqual(self.fees(self.place(raw, area="North", **DETAILS)), [10])
		self.assertEqual(sum(self.fees(self.place(raw, area="Centre"))), 0)

	def test_area_must_be_an_enabled_one(self):
		self.configure(delivery_fee=10, areas=[{"area_name": "North"}, {"area_name": "Far", "enabled": 0}])
		with self.assertRaisesRegex(frappe.ValidationError, "choose a delivery area"):
			self.place(self.open(), **DETAILS)
		for area in ("Far", "Unknown"):
			with self.subTest(area=area), self.assertRaisesRegex(frappe.ValidationError, "do not deliver to"):
				self.place(self.open(), area=area, **DETAILS)

	def test_delivery_needs_the_order_type_enabled(self):
		doc = self.configure(delivery_fee=10)
		doc.set("order_types", [{"order_type": "Take Away", "enabled": 1}])
		doc.save(ignore_permissions=True)
		self.assertFalse(policy.offers_delivery(doc))
		with self.assertRaises(frappe.ValidationError):
			self.open()

	def test_service_modes_list_delivery_only_when_offered(self):
		def delivery():
			groups = get_service_modes(branch=self.a["profile"])["groups"]
			return next(m for g in groups for m in g["modes"] if m["code"] == "DELIVERY")["available"]

		self.configure(delivery_fee=10)
		self.assertTrue(delivery())
		self.configure(delivery_fee=10, apply_order_rules=0)
		self.assertFalse(delivery())


class TestGuestDetails(PolicyFixtures):
	def test_details_go_on_the_invoice_and_never_on_a_customer(self):
		known = make_customer(customer_name="Known Phone Customer").name
		frappe.db.set_value("Customer", known, "mobile_no", PHONE)
		self.configure(delivery_fee=10)
		before = frappe.db.count("Customer")
		invoice = self.invoice(self.place(self.open(), **DETAILS))
		self.assertEqual(frappe.db.count("Customer"), before)
		self.assertEqual(invoice.customer, self.a["customer"])
		self.assertEqual((invoice.contact_display, invoice.contact_mobile), ("Ann Lee", PHONE))
		self.assertEqual(json.loads(invoice.custom_mode_fields)["address"], "12 Long Road")

	def test_address_and_phone_are_required_for_delivery(self):
		self.configure()
		for missing in ("address", "phone"):
			fields = {k: v for k, v in DETAILS.items() if k != missing}
			with self.subTest(missing=missing), self.assertRaisesRegex(frappe.ValidationError, f"{missing} is required"):
				self.place(self.open(), **fields)

	def test_bad_phone_is_refused(self):
		self.configure()
		with self.assertRaisesRegex(frappe.ValidationError, "valid phone number"):
			self.place(self.open(), **{**DETAILS, "phone": "call me"})


class TestMinimumOrder(PolicyFixtures):
	def test_minimum_applies_to_the_chosen_modes_only(self):
		self.configure(minimums={"DELIVERY": 1000000})
		with self.assertRaisesRegex(frappe.ValidationError, "minimum order total"):
			self.place(self.open(), **DETAILS)
		frappe.db.rollback()
		self.configure(minimums={"DELIVERY": 1000000})
		self.assertTrue(self.place(self.open("Take Away"))["invoice"])

		self.configure(minimums={"PICKUP": 1000000})
		self.assertTrue(self.place(self.open(), **DETAILS)["invoice"])
		with self.assertRaisesRegex(frappe.ValidationError, "minimum order total"):
			self.place(self.open("Take Away"))

	def test_brand_default_row_is_inherited(self):
		row = frappe._dict(service_mode="PICKUP", minimum_order=40)
		brand = frappe._dict(service_modes=[row])
		with patch.object(policy, "_brand_profile", return_value=brand):
			self.assertEqual(policy.minimum_order(frappe._dict(service_modes=[]), "PICKUP"), 40)
			own = frappe._dict(service_modes=[frappe._dict(service_mode="PICKUP", minimum_order=0)])
			self.assertIsNone(policy.minimum_order(own, "PICKUP"))

	def test_placed_order_cannot_move_below_the_new_modes_minimum(self):
		profile = self.configure(minimums={"COUNTER": 50})
		session = frappe._dict(service_mode="PICKUP")
		counter = {"service_mode": "COUNTER", "order_type": "Dine In"}
		order = frappe._dict(order_type="Take Away", net_total=49)
		with self.assertRaisesRegex(frappe.ValidationError, "minimum order total"):
			policy.check_mode_change(profile, session, counter, order)
		order.net_total = 50
		policy.check_mode_change(profile, session, counter, order)
		# no order yet, or the rules off: nothing to protect
		policy.check_mode_change(profile, session, counter, None)
		profile.apply_order_rules = 0
		order.net_total = 1
		policy.check_mode_change(profile, session, counter, order)

	def test_placed_order_cannot_move_to_delivery(self):
		self.configure(delivery_fee=10)
		raw = self.open("Take Away")
		self.place(raw)
		with self.assertRaisesRegex(frappe.ValidationError, "to or from Delivery"):
			set_session_service_mode(raw, "DELIVERY", mode_fields={"address": "12 Long Road", "phone": PHONE})


class TestAppHookWins(PolicyFixtures):
	def test_app_hook_replaces_the_rules(self):
		self.configure(delivery_fee=10, minimums={"DELIVERY": 1000000})
		charge = {"account_head": self.fee_account, "amount": 7, "description": "App fee"}
		with self.hook(lambda *a: {"charges": [charge]}):
			context = open_web_session(self.a["profile"], "Delivery")
			out = self.place(context["session"])
		self.assertEqual(self.fees(out), [7])
		self.assertIsNone(out["min_total"])
		self.assertNotIn("portal", context)

	def test_app_hook_without_an_opinion_still_replaces_the_rules(self):
		self.configure(delivery_fee=10)
		with self.hook(lambda *a: None):
			self.assertEqual(self.fees(self.place(self.open())), [])


class TestCheckoutContext(PolicyFixtures):
	def test_web_context_shows_what_will_be_charged(self):
		self.configure(delivery_fee=10, minimums={"DELIVERY": 40}, areas=[
			{"area_name": "North"}, {"area_name": "Centre", "override_fee": 1, "fee": 0}, {"area_name": "Far", "enabled": 0},
		])
		portal = open_web_session(self.a["profile"], "Delivery")["portal"]
		self.assertEqual((portal["delivery_fee"], portal["min_total"]), (10, 40))
		self.assertEqual(portal["delivery_areas"], [{"name": "North", "fee": 10}, {"name": "Centre", "fee": 0}])


class TestProfileValidation(PolicyFixtures):
	def refuse(self, message, **values):
		with self.assertRaisesRegex(frappe.ValidationError, message):
			self.configure(**values)

	def test_settings_are_checked_on_save(self):
		group = frappe.db.get_value("Account", {"company": self.company, "is_group": 1, "root_type": "Income"}, "name")
		self.refuse("listed more than once", areas=[{"area_name": "North"}, {"area_name": " North "}])
		self.refuse("tick Override Fee", areas=[{"area_name": "North", "fee": 5}])
		self.refuse("Set a Delivery Fee Account", delivery_fee=5, delivery_fee_account=None)
		self.refuse("Set a Delivery Fee Account", delivery_fee_account=None,
			areas=[{"area_name": "North", "override_fee": 1, "fee": 5}])
		self.refuse("active ledger account", delivery_fee=5, delivery_fee_account=group)

	def test_free_delivery_needs_no_account(self):
		self.configure(delivery_fee=0, delivery_fee_account=None)
		self.assertEqual(self.fees(self.place(self.open(), **DETAILS)), [])

	def test_negative_amounts_are_refused(self):
		with self.assertRaises(frappe.ValidationError):
			self.configure(delivery_fee=-1)
