# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# See license.txt
"""Staff are shown, and an order is billed, the price of the same menu.

Same menus as test_order_type_pricing: the dish costs 120 on the default menu,
125 for take away and 130 for delivery. A captain here is a user without a
role allowed for billing.
"""

from unittest.mock import patch

import frappe

from ury.ury.api.test_order_type_pricing import DEFAULT, DELIVERY, TAKE_AWAY, OrderTypeMenuFixtures, set_branch
from ury.ury.doctype.ury_order.ury_order import sync_order
from ury.ury.tests.factories import make_user
from ury.ury_pos.api import getPosProfile, getRestaurantMenu

BILLING_ROLE = "Sales Manager"
ROOM = 140


class StaffPricingFixtures(OrderTypeMenuFixtures):
	def setUp(self):
		super().setUp()
		profile = self.a["pos_profile"]
		frappe.db.set_value("POS Opening Entry", {"pos_profile": profile, "status": "Open", "docstatus": 1},
			"branch", self.a["branch"], update_modified=False)
		frappe.db.set_value("POS Profile", profile, "custom_edit_order_type", 1)
		frappe.db.set_value("POS Invoice", {"restaurant_table": self.a["table"], "docstatus": 0},
			"restaurant_table", None, update_modified=False)
		doc = frappe.get_doc("POS Profile", profile)
		doc.set("role_allowed_for_billing", [{"role": BILLING_ROLE}])
		doc.update_child_table("role_allowed_for_billing")
		frappe.clear_document_cache("POS Profile", profile)
		patcher = patch("ury.ury.doctype.ury_order.ury_order.kot_execute")
		patcher.start()
		self.addCleanup(patcher.stop)

	def tearDown(self):
		frappe.db.rollback()
		frappe.set_user("Administrator")
		frappe.clear_cache()
		super().tearDown()

	def staff(self, *roles):
		frappe.set_user("Administrator")
		user = make_user(email=f"staff-price-{frappe.generate_hash(length=6)}@example.com",
			roles=["System Manager", "URY Manager", *roles])
		branch = frappe.get_doc("Branch", self.a["branch"])
		branch.append("user", {"user": user.name})
		branch.flags.ignore_mandatory = True
		branch.save(ignore_permissions=True)
		frappe.set_user(user.name)

	def menu_rate(self, order_type, room=None, item=None):
		rows = getRestaurantMenu(self.a["pos_profile"], room=room, order_type=order_type)["items"]
		return {row["item"]: row["rate"] for row in rows}.get(item or self.a["item"])

	def sync(self, order_type, items=None, table=None, room=None, old=None):
		"""Save the cart as the staff apps do; `old` is the invoice being edited."""
		items = items or [{"item": self.a["item"], "item_name": "Dish", "qty": 1, "rate": 1, "reservation_line_key": "k1"}]
		out = sync_order(
			items=items, cashier="Administrator", owner="Administrator", mode_of_payment=self.mode_of_payment,
			customer=self.a["customer"], no_of_pax=2, waiter=frappe.session.user, pos_profile=self.a["pos_profile"],
			table=table, room=room, order_type=order_type,
			invoice=old and old.name, last_invoice=old and old.name, last_modified_time=old and str(old.modified),
			# As the apps do: without it an identical order within seconds replays the first one.
			request_id=frappe.generate_hash(length=20),
		)
		self.assertNotEqual(out.get("status"), "Failure")
		return frappe.get_doc("POS Invoice", out["name"])

	def room_menu(self, order_type_wise=0):
		"""Give the table's room a menu of its own; returns the room."""
		room = frappe.db.get_value("URY Table", self.a["table"], "restaurant_room")
		menu = self._menu("SelfOrdA Room Menu", {self.a["item"]: ROOM})
		branch = frappe.get_doc("Branch", self.a["branch"])
		branch.custom_room_wise_menu = 1
		branch.custom_order_type_wise_menu = order_type_wise
		branch.set("custom_menu_for_room", [{"room": room, "menu": menu}])
		branch.flags.ignore_mandatory = True
		branch.save(ignore_permissions=True)
		return room


class TestStaffShownIsBilled(StaffPricingFixtures):
	def check(self, expected):
		room = frappe.db.get_value("URY Table", self.a["table"], "restaurant_room")
		for who, roles in (("captain", ()), ("cashier", (BILLING_ROLE,))):
			self.staff(*roles)
			for order_type, rate in expected.items():
				with self.subTest(who=who, order_type=order_type):
					at = {"table": self.a["table"], "room": room} if order_type == "Dine In" else {}
					self.assertEqual(self.menu_rate(order_type, at.get("room")), rate)
					invoice = self.sync(order_type, **at)
					self.assertEqual(invoice.items[0].rate, rate)
					invoice.db_set("restaurant_table", None)

	def test_order_type_menus(self):
		self.check({"Take Away": TAKE_AWAY, "Delivery": DELIVERY, "Dine In": DEFAULT})

	def test_both_switches_off(self):
		set_branch(self.a["branch"], 0, self.menus)
		self.check({"Take Away": DEFAULT, "Delivery": DEFAULT, "Dine In": DEFAULT})

	def test_room_menus_only(self):
		self.room_menu()
		self.check({"Take Away": DEFAULT, "Dine In": ROOM})

	def test_both_switches_on(self):
		self.room_menu(order_type_wise=1)
		self.check({"Take Away": TAKE_AWAY, "Delivery": DELIVERY, "Dine In": ROOM})

	def test_a_tableless_order_that_names_a_room_uses_the_menu_it_is_billed_from(self):
		room = self.room_menu(order_type_wise=1)
		self.staff()
		line = {"item": self.delivery_only, "item_name": "Family box", "qty": 1}
		self.assertEqual(self.sync("Delivery", [line], room=room).items[0].rate, 300)

	def test_the_profile_tells_the_apps_that_menus_differ(self):
		self.staff()
		profile = frappe.get_doc("POS Profile", self.a["pos_profile"])
		frappe.db.set_value("POS Profile", profile.name, "branch", self.a["branch"])
		profile.set("applicable_for_users", [{"user": "Administrator"}])
		profile.update_child_table("applicable_for_users")
		self.assertEqual(getPosProfile()["separate_menus"], 1)
		set_branch(self.a["branch"], 0, self.menus)
		self.assertEqual(getPosProfile()["separate_menus"], 0)


class TestStaffOrderTypeChange(StaffPricingFixtures):
	def setUp(self):
		super().setUp()
		self.staff()

	def lines(self, *codes):
		return [{"item": c, "item_name": c, "qty": 1, "reservation_line_key": f"k{i}"} for i, c in enumerate(codes)]

	def test_a_change_reprices_the_order(self):
		invoice = self.sync("Take Away")
		moved = self.sync("Delivery", old=invoice)
		self.assertEqual((moved.name, moved.items[0].rate, moved.net_total), (invoice.name, DELIVERY, DELIVERY))
		self.assertEqual(moved.selling_price_list, self.price_list(self.menus["Delivery"]))

	def test_leaving_a_table_with_a_room_menu_reprices_the_order(self):
		room = self.room_menu(order_type_wise=1)
		invoice = self.sync("Dine In", table=self.a["table"], room=room)
		self.assertEqual(invoice.items[0].rate, ROOM)
		self.assertEqual(self.sync("Take Away", old=invoice).items[0].rate, TAKE_AWAY)

	def by_hand(self, invoice, rate):
		invoice.items[0].rate = rate
		invoice.flags.ignore_permissions = True
		invoice.save()
		invoice.reload()
		self.assertEqual(invoice.items[0].rate, rate)

	def test_a_price_set_by_hand_and_a_bill_discount_are_kept(self):
		items = self.lines(self.a["item"], self.addon)
		for rate in (100, 150):
			with self.subTest(rate=rate):
				invoice = self.sync("Take Away", items)
				invoice.additional_discount_percentage = 10
				self.by_hand(invoice, rate)
				moved = self.sync("Delivery", items, old=invoice)
				self.assertEqual([row.rate for row in moved.items], [rate, 12])
				self.assertEqual(moved.additional_discount_percentage, 10)
				self.assertEqual(moved.grand_total, (rate + 12) * 0.9)

	def test_with_the_switch_off_a_change_resets_the_price_as_before(self):
		set_branch(self.a["branch"], 0, self.menus)
		self.staff()
		invoice = self.sync("Take Away")
		self.by_hand(invoice, 100)
		self.assertEqual(self.sync("Delivery", old=invoice).items[0].rate, DEFAULT)

	def test_an_item_off_the_new_menu_is_refused_by_name(self):
		invoice = self.sync("Delivery", self.lines(self.a["item"], self.delivery_only))
		frappe.db.savepoint("before_move")
		with self.assertRaisesRegex(frappe.ValidationError, "Family box is not available for Take Away"):
			self.sync("Take Away", self.lines(self.a["item"], self.delivery_only), old=invoice)
		frappe.db.rollback(save_point="before_move")
		self.assertEqual(frappe.db.get_value("POS Invoice", invoice.name, "order_type"), "Delivery")

	def test_a_sold_out_item_on_the_new_menu_is_refused(self):
		invoice = self.sync("Take Away")
		frappe.db.set_value("URY Menu Item", {"parent": self.menus["Delivery"], "item": self.a["item"]}, "disabled", 1)
		with self.assertRaisesRegex(frappe.ValidationError, "is not available for Delivery"):
			self.sync("Delivery", old=invoice)

	def test_a_sold_out_item_already_sent_stays_when_the_menu_is_the_same(self):
		set_branch(self.a["branch"], 1, {})
		self.staff()
		invoice = self.sync("Take Away")
		frappe.db.set_value("URY Menu Item", {"parent": self.a["menu"], "item": self.a["item"]}, "disabled", 1)
		self.assertEqual(self.sync("Delivery", old=invoice).items[0].rate, DEFAULT)

	def test_a_paid_order_is_not_repriced(self):
		invoice = self.sync("Take Away")
		frappe.db.set_value("POS Invoice", invoice.name, "docstatus", 1, update_modified=False)
		before = frappe.db.count("POS Invoice")
		with self.assertRaises((frappe.ValidationError, AssertionError)):
			self.sync("Delivery", old=invoice)
		self.assertEqual(frappe.db.count("POS Invoice"), before)
		self.assertEqual(frappe.db.get_value("POS Invoice Item", {"parent": invoice.name}, "rate"), TAKE_AWAY)
