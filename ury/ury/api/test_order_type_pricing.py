# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# See license.txt
"""A guest is shown, and charged, the menu of their order type.

Branch "Order Type Wise Menu" gives Take Away and Delivery a menu (and so a
price list) of their own. The dish costs 120 on the default menu, 125 for take
away and 130 for delivery; every guest path must agree with the invoice.
"""

from unittest.mock import patch

import frappe

from ury.patches.v16_0 import seed_service_modes
from ury.ury.api import self_ordering as so
from ury.ury.api import self_ordering_modes as modes
from ury.ury.api.test_self_ordering_session_endpoints import SelfOrderPlacingFixtures, resolve_hooks
from ury.ury.tests.factories import make_item

DEFAULT, TAKE_AWAY, DELIVERY = 120, 125, 130


def steering_resolver(session, profile, payload, stage):
	return {"order_type": "Delivery"} if stage == "order" else None


def set_branch(branch, on, menus):
	"""Set the order-type-wise switch and its rows as the Branch form would."""
	doc = frappe.get_doc("Branch", branch)
	doc.custom_order_type_wise_menu = on
	doc.custom_room_wise_menu = 0
	doc.set("custom_order_type_menu", [{"order_type": t, "menu": m} for t, m in menus.items()])
	doc.flags.ignore_mandatory = True
	doc.save(ignore_permissions=True)
	frappe.db.commit()


class OrderTypeMenuFixtures(SelfOrderPlacingFixtures):
	"""Restaurant A with a default, a take-away and a delivery menu."""

	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		a = cls.a
		cls.addon = make_item(item_code="SelfOrdA-OT-EXTRA", item_name="Extra", is_stock_item=0).name
		cls.default_only = make_item(item_code="SelfOrdA-OT-SOUP", item_name="Soup", is_stock_item=0).name
		cls.room_only = make_item(item_code="SelfOrdA-OT-TEA", item_name="Lounge tea", is_stock_item=0).name
		cls.delivery_only = make_item(item_code="SelfOrdA-OT-BOX", item_name="Family box", is_stock_item=0).name
		menu = frappe.get_doc("URY Menu", a["menu"])
		have = {row.item for row in menu.items}
		for code, rate in ((cls.addon, 10), (cls.default_only, 40)):
			if code not in have:
				menu.append("items", {"item": code, "item_name": code, "rate": rate})
		menu.save(ignore_permissions=True)
		cls.menus = {
			"Take Away": cls._menu("SelfOrdA Take Away Menu", {a["item"]: TAKE_AWAY, cls.addon: 11}),
			"Delivery": cls._menu("SelfOrdA Delivery Menu", {a["item"]: DELIVERY, cls.addon: 12, cls.delivery_only: 300}),
		}
		dish = frappe.get_doc("Item", a["item"])
		dish.set("custom_pos_add_on_items", [{"item": cls.addon}])
		dish.save(ignore_permissions=True)
		cls._order_types("Dine In", "Take Away", "Delivery")
		frappe.db.commit()

	@classmethod
	def _menu(cls, name, rates):
		if frappe.db.exists("URY Menu", name):
			doc = frappe.get_doc("URY Menu", name)
		else:
			doc = frappe.new_doc("URY Menu")
			doc.update({"name": name, "enabled": 1, "branch": cls.a["branch"]})
		doc.set("items", [{"item": code, "item_name": code, "rate": rate} for code, rate in rates.items()])
		doc.save(ignore_permissions=True) if not doc.is_new() else doc.insert(ignore_permissions=True)
		return doc.name

	@classmethod
	def _order_types(cls, *names):
		profile = frappe.get_doc("URY Self Ordering Profile", cls.a["profile"])
		profile.set("order_types", [{"order_type": t, "enabled": 1} for t in names])
		profile.max_open_web_orders = 100000 if names else 0
		profile.allow_add_to_running_table = 1
		profile.save(ignore_permissions=True)
		frappe.db.commit()

	@classmethod
	def tearDownClass(cls):
		frappe.set_user("Administrator")
		set_branch(cls.a["branch"], 0, {})
		dish = frappe.get_doc("Item", cls.a["item"])
		dish.set("custom_pos_add_on_items", [])
		dish.save(ignore_permissions=True)
		cls._order_types()
		super().tearDownClass()

	def setUp(self):
		super().setUp()
		self.use_hook("noop_resolver")
		set_branch(self.a["branch"], 1, self.menus)

	def use_hook(self, name):
		patcher = resolve_hooks(name)
		patcher.start()
		self.addCleanup(patcher.stop)

	def seed_modes(self):
		"""The service-mode catalogue for this test only: other suites run without it."""
		if modes.registry_active():
			return
		seed_service_modes.execute()
		frappe.db.commit()

		def drop():
			frappe.db.delete("URY Service Mode")
			frappe.db.commit()
			frappe.clear_cache(doctype="URY Service Mode")

		self.addCleanup(drop)

	def session(self, source, order_type, table=None):
		if table:  # start from a free table: orders of earlier tests stay as drafts
			frappe.db.set_value("POS Invoice", {"restaurant_table": table, "docstatus": 0}, "invoice_printed", 1)
			frappe.db.commit()
		profile = frappe.get_doc("URY Self Ordering Profile", self.a["profile"])
		return so._open_session(profile, source, table, order_type=order_type)[0]

	def shown(self, raw, item=None):
		return {r["item"]: r["rate"] for r in so.get_customer_menu(raw)["items"]}.get(item or self.a["item"])

	def order(self, raw, **line):
		with patch("ury.ury.api.self_ordering.kot_execute"):
			out = so.add_customer_items(raw, [{"item": self.a["item"], "qty": 1, **line}])
		return frappe.get_doc("POS Invoice", out["invoice"])

	def price_list(self, menu):
		return frappe.db.get_value("Price List", {"restaurant_menu": menu, "enabled": 1})


class TestOrderTypePricing(OrderTypeMenuFixtures):
	CHANNELS = (
		("Web", "Take Away", TAKE_AWAY, 11), ("Web", "Delivery", DELIVERY, 12),
		("Kiosk", "Dine In", DEFAULT, 10), ("Kiosk", "Take Away", TAKE_AWAY, 11),
		("QR Pickup", "Take Away", TAKE_AWAY, 11), ("QR Table", "Dine In", DEFAULT, 10),
	)

	def test_shown_is_invoiced_on_every_channel(self):
		for source, order_type, rate, extra in self.CHANNELS:
			with self.subTest(source=source, order_type=order_type):
				raw = self.session(source, order_type, self.a["table"] if source == "QR Table" else None)
				self.assertEqual(self.shown(raw), rate)
				self.assertEqual(so.get_customer_product(raw, self.a["item"])["addons"][0]["rate"], extra)
				invoice = self.order(raw, addons=[self.addon])
				self.assertEqual([r.rate for r in invoice.items[-2:]], [rate, extra])
				self.assertEqual(invoice.selling_price_list, self.price_list(self.menus.get(order_type, self.a["menu"])))

	def test_a_later_save_of_the_draft_keeps_the_price(self):
		invoice = self.order(self.session("Web", "Delivery"))
		invoice.reload()
		invoice.save(ignore_permissions=True)
		self.assertEqual([r.rate for r in invoice.items], [DELIVERY])
		self.assertEqual(invoice.selling_price_list, self.price_list(self.menus["Delivery"]))

	def test_off_or_without_a_row_is_the_default_menu(self):
		for on, menus in ((0, self.menus), (1, {})):
			set_branch(self.a["branch"], on, menus)
			for order_type in ("Take Away", "Delivery"):
				with self.subTest(on=on, order_type=order_type):
					raw = self.session("Web", order_type)
					self.assertEqual(self.shown(raw), DEFAULT)
					invoice = self.order(raw)
					self.assertEqual(invoice.items[0].rate, DEFAULT)
					self.assertEqual(invoice.selling_price_list, self.price_list(self.a["menu"]))

	def test_a_table_shows_and_is_charged_its_room_menu(self):
		room = frappe.db.get_value("URY Table", self.a["table"], "restaurant_room")
		menu = self._menu("SelfOrdA Room Menu", {self.a["item"]: 140, self.addon: 14, self.room_only: 60})
		self.addCleanup(lambda: frappe.db.set_value("Branch", self.a["branch"], "custom_room_wise_menu", 0))
		for by_type in (1, 0):
			with self.subTest(order_type_wise=by_type):
				branch = frappe.get_doc("Branch", self.a["branch"])
				branch.custom_room_wise_menu = 1
				branch.custom_order_type_wise_menu = by_type
				branch.set("custom_menu_for_room", [{"room": room, "menu": menu}])
				branch.save(ignore_permissions=True)
				raw = self.session("QR Table", "Dine In", self.a["table"])
				self.assertEqual((self.shown(raw), self.shown(raw, self.room_only)), (140, 60))
				self.assertEqual(so.get_customer_product(raw, self.a["item"])["addons"][0]["rate"], 14)
				self.order(raw, addons=[self.addon])
				invoice = self.order(raw, item=self.room_only)
				self.assertEqual([r.rate for r in invoice.items], [140, 14, 60])
				self.assertEqual(invoice.selling_price_list, self.price_list(menu))
				raw = self.session("Web", "Take Away")  # no table, no room
				self.assertEqual(self.shown(raw), self.order(raw).items[0].rate)

	def test_an_item_off_the_order_type_menu_is_refused(self):
		raw = self.session("Web", "Delivery")
		self.assertIsNone(self.shown(raw, self.default_only))
		with self.assertRaises(frappe.DoesNotExistError):
			so.get_customer_product(raw, self.default_only)
		with self.assertRaisesRegex(frappe.ValidationError, "not available on this menu") as ctx:
			self.order(raw, item=self.default_only)
		self.assertEqual(ctx.exception.code, "ITEM_UNAVAILABLE")

	def test_an_item_only_on_the_order_type_menu_can_be_ordered(self):
		invoice = self.order(self.session("Web", "Delivery"), item=self.delivery_only)
		self.assertEqual(invoice.items[0].rate, 300)

	def test_mode_switch_reprices_a_running_draft(self):
		self.seed_modes()
		raw = self.session("Kiosk", "Dine In")
		self.assertEqual(self.order(raw, addons=[self.addon]).items[0].rate, DEFAULT)
		so_name = self.session_doc(raw).invoice
		modes.set_session_service_mode(raw, "PICKUP", mode_fields={"phone": "+971500000001", "name": "Ann"})
		self.assertEqual(self.shown(raw), TAKE_AWAY)
		invoice = frappe.get_doc("POS Invoice", so_name)
		self.assertEqual([r.rate for r in invoice.items], [TAKE_AWAY, 11])
		self.assertEqual(invoice.net_total, TAKE_AWAY + 11)
		self.assertEqual([r.rate for r in self.order(raw).items], [TAKE_AWAY, 11, TAKE_AWAY])

	def test_mode_switch_keeps_a_price_staff_set_by_hand(self):
		self.seed_modes()
		raw = self.session("Kiosk", "Dine In")
		invoice = self.order(raw, addons=[self.addon])
		invoice.items[0].rate = 100
		invoice.save(ignore_permissions=True)
		frappe.db.commit()
		modes.set_session_service_mode(raw, "PICKUP", mode_fields={"phone": "+971500000001", "name": "Ann"})
		self.assertEqual([r.rate for r in invoice.reload().items], [100, 11])

	def test_mode_switch_is_refused_when_a_placed_item_is_not_on_the_new_menu(self):
		self.seed_modes()
		raw = self.session("Kiosk", "Dine In")
		self.order(raw, item=self.default_only)
		with self.assertRaisesRegex(frappe.ValidationError, "Soup|SOUP") as ctx:
			modes.set_session_service_mode(raw, "PICKUP", mode_fields={"phone": "+971500000001", "name": "Ann"})
		self.assertEqual(ctx.exception.code, "ITEM_UNAVAILABLE")
		frappe.db.rollback()
		self.assertEqual(self.session_doc(raw).order_type, "Dine In")

	def test_a_hook_cannot_move_an_order_to_prices_the_guest_did_not_see(self):
		self.use_hook_here()
		raw = self.session("Web", "Take Away")
		with self.assertRaises(frappe.ValidationError) as ctx:
			self.order(raw)
		self.assertEqual(ctx.exception.code, "PRICE_CHANGED")
		set_branch(self.a["branch"], 0, self.menus)  # one menu for all: steering is allowed as before
		invoice = self.order(raw)
		self.assertEqual((invoice.order_type, invoice.items[0].rate), ("Delivery", DEFAULT))

	def use_hook_here(self):
		real = frappe.get_hooks
		patcher = patch("frappe.get_hooks", lambda hook=None, *a, **k: [f"{__name__}.steering_resolver"]
			if hook == "self_ordering_resolve_order" else real(hook, *a, **k))
		patcher.start()
		self.addCleanup(patcher.stop)
