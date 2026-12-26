# Variants and add-ons on the self-order order call: ids only, priced and
# validated on the server, laid out as the staff POS lays them out (variant
# replaces the item, each add-on is its own line with the item's quantity).

import json
from unittest.mock import patch

import frappe

from ury.ury.api.self_ordering import add_customer_items
from ury.ury.api.test_self_ordering_session_endpoints import SelfOrderPlacingFixtures, resolve_hooks
from ury.ury.tests.factories import make_item

VARIANT_RATE = 150
ADDON_RATE = 30


class TestSelfOrderOptions(SelfOrderPlacingFixtures):
	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		a = cls.a
		cls.variant = make_item(item_code="SelfOrdA-LARGE", item_name="Large", is_stock_item=0).name
		cls.addon = make_item(item_code="SelfOrdA-CHEESE", item_name="Cheese", is_stock_item=0).name
		cls.addon2 = make_item(item_code="SelfOrdA-OLIVES", item_name="Olives", is_stock_item=0).name
		cls.stranger = make_item(item_code="SelfOrdA-STRANGER", item_name="Stranger", is_stock_item=0).name
		cls.off_menu = make_item(item_code="SelfOrdA-OFFMENU", item_name="Off menu", is_stock_item=0).name

		menu = frappe.get_doc("URY Menu", a["menu"])
		have = {row.item for row in menu.items}
		for code, rate in ((cls.variant, VARIANT_RATE), (cls.addon, ADDON_RATE), (cls.addon2, 20), (cls.stranger, 99)):
			if code not in have:
				menu.append("items", {"item": code, "item_name": code, "rate": rate})
		menu.save(ignore_permissions=True)

		dish = frappe.get_doc("Item", a["item"])
		dish.set("custom_pos_item_variants", [{"item": cls.variant}])
		dish.set("custom_pos_add_on_items", [{"item": cls.addon}, {"item": cls.addon2}, {"item": cls.off_menu}])
		dish.flags.ignore_validate = True  # the off-menu row is on purpose
		dish.save(ignore_permissions=True)
		frappe.db.commit()

	@classmethod
	def tearDownClass(cls):
		# The options are committed on the shared dish; other modules expect a
		# dish without variants or add-ons.
		dish = frappe.get_doc("Item", cls.a["item"])
		dish.set("custom_pos_item_variants", [])
		dish.set("custom_pos_add_on_items", [])
		dish.flags.ignore_validate = True
		dish.save(ignore_permissions=True)
		frappe.db.commit()
		super().tearDownClass()

	def setUp(self):
		super().setUp()
		# The site's own resolver (phone, delivery) is not under test.
		patcher = resolve_hooks("noop_resolver")
		patcher.start()
		self.addCleanup(patcher.stop)

	def order(self, line, raw=None):
		raw = raw or self.open_real_session(table=False)[0]
		with patch("ury.ury.api.self_ordering.kot_execute") as kot:
			out = add_customer_items(raw, [dict({"item": self.a["item"], "qty": 1}, **line)])
		return out, kot

	def rows(self, out):
		return {r["item_code"] if "item_code" in r else r["item"]: r for r in out["items"]}

	def test_menu_flags_variants_and_addons_as_options(self):
		from ury.ury.api.self_ordering import get_customer_menu
		raw = self.open_real_session(table=False)[0]
		flags = {row["item"]: row["option_only"] for row in get_customer_menu(raw)["items"]}
		self.assertEqual(flags[self.a["item"]], 0)
		self.assertEqual(flags[self.variant], 1)
		self.assertEqual(flags[self.addon], 1)
		# On the menu but not an option of any menu item: a dish of its own.
		self.assertEqual(flags[self.stranger], 0)

	def test_no_options_is_unchanged(self):
		out, _ = self.order({})
		self.assertEqual(len(out["items"]), 1)

	def test_addon_becomes_a_priced_line_with_the_item_quantity(self):
		out, kot = self.order({"qty": 2, "addons": [self.addon]})
		self.assertEqual(len(out["items"]), 2)
		self.assertEqual(out["items"][1]["qty"], 2)
		self.assertEqual(out["grand_total"] >= 2 * (120 + ADDON_RATE), True)
		sent = {i["item_code"] for i in kot.call_args[0][3]}
		self.assertEqual(sent, {self.a["item"], self.addon})

	def test_variant_replaces_the_item(self):
		out, _ = self.order({"variant": self.variant})
		self.assertEqual(len(out["items"]), 1)
		invoice = frappe.get_doc("POS Invoice", out["invoice"])
		self.assertEqual(invoice.items[0].item_code, self.variant)
		self.assertEqual(invoice.items[0].rate, VARIANT_RATE)

	def test_client_price_is_rejected_and_unknown_fields_ignored(self):
		for field in ("rate", "price", "amount", "unit_price"):
			with self.assertRaises(frappe.ValidationError, msg=field) as ctx:
				self.order({"addons": [self.addon], field: 1})
			self.assertEqual(getattr(ctx.exception, "code", None), "PRICE_FIELD_REJECTED")
		out, _ = self.order({"addons": [self.addon], "addon_prices": {self.addon: 0}})
		invoice = frappe.get_doc("POS Invoice", out["invoice"])
		self.assertEqual(invoice.items[1].rate, ADDON_RATE)

	def test_selection_must_belong_to_the_item(self):
		for line in (
			{"addons": [self.stranger]},
			{"variant": self.stranger},
			{"variant": self.addon},
			{"addons": [self.variant]},
		):
			with self.assertRaises(frappe.ValidationError, msg=str(line)):
				self.order(line)

	def test_selection_must_be_on_the_menu(self):
		with self.assertRaises(frappe.ValidationError):
			self.order({"addons": [self.off_menu]})

	def test_choice_limits(self):
		for line in (
			{"addons": [self.addon, self.addon]},
			{"addons": [self.addon, self.addon2, self.off_menu, self.variant]},
			{"addons": self.addon},
			{"addons": [{"item": self.addon, "rate": 0}]},
			{"variant": [self.variant]},
		):
			with self.assertRaises(frappe.ValidationError, msg=str(line)):
				self.order(line)

	def test_failed_selection_places_no_order(self):
		raw = self.open_real_session(table=False)[0]
		with self.assertRaises(frappe.ValidationError):
			self.order({"addons": [self.stranger]}, raw=raw)
		self.assertFalse(self.session_doc(raw).invoice)

	def test_idempotency_key_covers_the_selection(self):
		raw = self.open_real_session(table=False)[0]
		with patch("ury.ury.api.self_ordering.kot_execute"):
			first = add_customer_items(raw, [{"item": self.a["item"], "qty": 1, "addons": [self.addon]}], idempotency_key="k1")
			again = add_customer_items(raw, [{"item": self.a["item"], "qty": 1, "addons": [self.addon]}], idempotency_key="k1")
			self.assertEqual(len(again["items"]), len(first["items"]))
			with self.assertRaises(frappe.ValidationError):
				add_customer_items(raw, [{"item": self.a["item"], "qty": 1}], idempotency_key="k1")

	def test_items_sent_as_json_string(self):
		raw = self.open_real_session(table=False)[0]
		payload = json.dumps([{"item": self.a["item"], "qty": 1, "variant": self.variant, "addons": [self.addon]}])
		with patch("ury.ury.api.self_ordering.kot_execute"):
			out = add_customer_items(raw, payload)
		self.assertEqual(len(out["items"]), 2)
