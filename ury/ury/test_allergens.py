import frappe
from frappe.tests.utils import FrappeTestCase
from unittest.mock import patch

from ury.ury import allergens
from ury.ury.hooks import ury_bom


def _set_settings(**values):
    doc = frappe.get_doc(allergens.SETTINGS)
    doc.update(values)
    doc.save(ignore_permissions=True)


def _ensure_masters():
    if not frappe.db.exists("UOM", "Nos"):
        frappe.get_doc({"doctype": "UOM", "uom_name": "Nos"}).insert(ignore_permissions=True)
    if not frappe.db.exists("Item Group", "All Item Groups"):
        frappe.get_doc(
            {"doctype": "Item Group", "item_group_name": "All Item Groups", "is_group": 1}
        ).insert(ignore_permissions=True)


def _make_item(code, allergen_names=()):
    _ensure_masters()
    if frappe.db.exists("Item", code):
        frappe.delete_doc("Item", code, force=True)
    item = frappe.get_doc(
        {
            "doctype": "Item",
            "item_code": code,
            "item_name": code,
            "item_group": "All Item Groups",
            "stock_uom": "Nos",
            "is_stock_item": 0,
        }
    )
    for name in allergen_names:
        item.append("custom_allergens", {"allergen": name})
    item.insert(ignore_permissions=True)
    return item


class TestAllergenSeed(FrappeTestCase):
    def test_fourteen_eu_allergens_seeded(self):
        allergens.seed_allergens()
        allergens.seed_allergens()  # idempotent
        names = {a.name for a in frappe.get_all("Allergen")}
        self.assertTrue({n for n, _, _ in allergens.EU_ALLERGENS} <= names)
        self.assertEqual(len(allergens.EU_ALLERGENS), 14)
        self.assertEqual(len({c for _, c, _ in allergens.EU_ALLERGENS}), 14)


class TestComponentWalk(FrappeTestCase):
    def test_follows_sub_assemblies_and_survives_cycles(self):
        boms = {"A": "BOM-A", "B": "BOM-B", "C": "BOM-C"}
        rows = {
            "BOM-A": [frappe._dict(item_code="B", bom_no=None)],
            "BOM-B": [
                frappe._dict(item_code="C", bom_no=None),
                frappe._dict(item_code="A", bom_no=None),  # cycle back to root
            ],
            "BOM-C": [],
        }
        with patch.object(ury_bom, "get_default_bom", side_effect=lambda i: boms.get(i)), \
             patch.object(
                 ury_bom.frappe,
                 "get_all",
                 side_effect=lambda dt, filters=None, fields=None: rows[filters["parent"]],
             ):
            self.assertEqual(ury_bom.get_component_items("A"), {"B", "C"})

    def test_item_without_bom_has_no_components(self):
        with patch.object(ury_bom, "get_default_bom", return_value=None):
            self.assertEqual(ury_bom.get_component_items("X"), set())


class TestAllergenRollupAndSurfaces(FrappeTestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        allergens.seed_allergens()
        _set_settings(
            enable_allergens=1,
            rollup_from_bom=1,
            show_on_pos=1,
            show_on_menu=1,
            show_on_kds=1,
            show_on_receipt=0,
        )
        _make_item("TST-ALG-FLOUR", ["Cereals containing gluten"])
        _make_item("TST-ALG-MILK", ["Milk", "Eggs"])
        _make_item("TST-ALG-DISH", ["Fish"])
        _make_item("TST-ALG-PLAIN")

    def _components(self, item):
        return {"TST-ALG-DISH": {"TST-ALG-FLOUR", "TST-ALG-MILK"}}.get(item, set())

    def _codes(self, result, item):
        return [a["code"] for a in result[item]]

    def test_rollup_is_own_union_components(self):
        with patch.object(allergens, "get_component_items", side_effect=self._components):
            res = allergens.get_allergens_for_items(
                ["TST-ALG-DISH", "TST-ALG-PLAIN", "TST-ALG-MILK"], rollup=True
            )
        self.assertEqual(
            {a["name"] for a in res["TST-ALG-DISH"]},
            {"Fish", "Milk", "Eggs", "Cereals containing gluten"},
        )
        self.assertEqual(res["TST-ALG-PLAIN"], [])
        self.assertEqual({a["name"] for a in res["TST-ALG-MILK"]}, {"Milk", "Eggs"})

    def test_every_allergen_carries_a_translatable_label(self):
        with patch.object(allergens, "get_component_items", side_effect=self._components):
            res = allergens.get_allergens_for_items(["TST-ALG-MILK"], rollup=False)
        for a in res["TST-ALG-MILK"]:
            self.assertEqual(a["label"], frappe._(a["name"]))

    def test_rollup_setting_off_gives_own_only(self):
        with patch.object(allergens, "get_component_items", side_effect=self._components):
            res = allergens.get_allergens_for_items(["TST-ALG-DISH"], rollup=False)
        self.assertEqual([a["name"] for a in res["TST-ALG-DISH"]], ["Fish"])

    def test_disabled_allergen_is_hidden(self):
        frappe.db.set_value("Allergen", "Fish", "enabled", 0)
        try:
            res = allergens.get_allergens_for_items(["TST-ALG-DISH"], rollup=False)
            self.assertEqual(res["TST-ALG-DISH"], [])
        finally:
            frappe.db.set_value("Allergen", "Fish", "enabled", 1)

    def test_menu_rows_follow_surface_toggles(self):
        rows = lambda: [{"item": "TST-ALG-MILK"}, {"item": "TST-ALG-PLAIN"}]
        out = allergens.attach_allergens(rows(), "pos")
        self.assertEqual({a["name"] for a in out[0]["allergens"]}, {"Milk", "Eggs"})
        self.assertEqual(out[1]["allergens"], [])

        _set_settings(show_on_menu=0)
        try:
            self.assertNotIn("allergens", allergens.attach_allergens(rows(), "menu")[0])
            self.assertIn("allergens", allergens.attach_allergens(rows(), "pos")[0])
        finally:
            _set_settings(show_on_menu=1)

        _set_settings(enable_allergens=0)
        try:
            self.assertNotIn("allergens", allergens.attach_allergens(rows(), "pos")[0])
        finally:
            _set_settings(enable_allergens=1)

    def test_kot_items_get_allergens_when_kds_on(self):
        kots = [{"kot_items": [{"item": "TST-ALG-MILK"}, {"item": "TST-ALG-PLAIN"}]}]
        allergens.attach_kot_allergens(kots)
        self.assertEqual(
            {a["code"] for a in kots[0]["kot_items"][0]["allergens"]}, {"MLK", "EGG"}
        )
        self.assertEqual(kots[0]["kot_items"][1]["allergens"], [])

        _set_settings(show_on_kds=0)
        try:
            kots = [{"kot_items": [{"item": "TST-ALG-MILK"}]}]
            allergens.attach_kot_allergens(kots)
            self.assertNotIn("allergens", kots[0]["kot_items"][0])
        finally:
            _set_settings(show_on_kds=1)

    def test_receipt_line_off_by_default_and_on_when_enabled(self):
        self.assertEqual(allergens.allergen_line("TST-ALG-MILK"), "")
        _set_settings(show_on_receipt=1, rollup_from_bom=0)
        try:
            line = allergens.allergen_line("TST-ALG-MILK")
            self.assertIn("Milk", line)
            self.assertIn("Eggs", line)
            self.assertEqual(allergens.allergen_line("TST-ALG-PLAIN"), "")
        finally:
            _set_settings(show_on_receipt=0, rollup_from_bom=1)

    def test_pos_menu_api_returns_allergens(self):
        from ury.ury_pos import api

        menu_rows = [
            frappe._dict(
                item="TST-ALG-MILK", item_name="Milk", rate=1, special_dish=0, disabled=0, course=None
            )
        ]

        real_get_value = frappe.db.get_value
        real_get_all = frappe.get_all

        def fake_get_value(doctype, filters=None, fieldname=None, *a, **kw):
            if doctype in ("URY Restaurant", "URY Menu"):
                return {"URY Restaurant": "REST", "URY Menu": "2026-01-01"}[doctype]
            return real_get_value(doctype, filters, fieldname, *a, **kw)

        def fake_get_all(doctype, *a, **kw):
            if doctype == "URY Menu Item":
                return menu_rows
            return real_get_all(doctype, *a, **kw)

        with patch.object(frappe.db, "get_value", side_effect=fake_get_value), \
             patch.object(frappe, "get_all", side_effect=fake_get_all):
            pos = api.resolve_restaurant_menu("BR", surface="pos")
            _set_settings(show_on_menu=0)
            try:
                menu = api.resolve_restaurant_menu("BR", surface="menu")
            finally:
                _set_settings(show_on_menu=1)

        self.assertEqual({a["code"] for a in pos["items"][0]["allergens"]}, {"MLK", "EGG"})
        self.assertNotIn("allergens", menu["items"][0])

    def test_master_switch_and_unknown_surface_turn_everything_off(self):
        self.assertFalse(allergens.is_enabled(None))
        self.assertFalse(allergens.is_enabled("bogus"))
        _set_settings(enable_allergens=0)
        try:
            for surface in allergens.SURFACES:
                self.assertFalse(allergens.is_enabled(surface))
            kots = [{"kot_items": [{"item": "TST-ALG-MILK"}]}]
            allergens.attach_kot_allergens(kots)
            self.assertNotIn("allergens", kots[0]["kot_items"][0])
        finally:
            _set_settings(enable_allergens=1)



class TestRealBomRollup(FrappeTestCase):
    """Roll-up through real, submitted BOMs including a sub-assembly (no mocks)."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.company = frappe.db.get_value("Company", {}, "name")
        if not cls.company:
            return
        allergens.seed_allergens()
        _set_settings(enable_allergens=1, rollup_from_bom=1, show_on_pos=1)
        _make_item("TST-RB-FLOUR", ["Cereals containing gluten"])
        _make_item("TST-RB-EGGS", ["Eggs"])
        _make_item("TST-RB-FISH", ["Fish"])
        _make_item("TST-RB-DOUGH")
        _make_item("TST-RB-DISH", ["Sulphur dioxide and sulphites"])
        dough = cls._bom("TST-RB-DOUGH", [("TST-RB-FLOUR", None), ("TST-RB-EGGS", None)])
        cls._bom("TST-RB-DISH", [("TST-RB-DOUGH", dough), ("TST-RB-FISH", None)])

    @classmethod
    def _bom(cls, item, rows):
        bom = frappe.get_doc(
            {
                "doctype": "BOM",
                "item": item,
                "company": cls.company,
                "quantity": 1,
                "is_default": 1,
                "is_active": 1,
                "rm_cost_as_per": "Valuation Rate",
                "items": [
                    {"item_code": c, "qty": 1, **({"bom_no": b} if b else {})} for c, b in rows
                ],
            }
        )
        bom.insert(ignore_permissions=True)
        bom.submit()
        return bom.name

    def setUp(self):
        if not self.company:
            self.skipTest("needs a Company for BOM creation")

    def test_dish_is_own_plus_sub_assembly_components(self):
        res = allergens.get_allergens_for_items(["TST-RB-DISH"], rollup=True)
        self.assertEqual(
            {a["name"] for a in res["TST-RB-DISH"]},
            {"Sulphur dioxide and sulphites", "Fish", "Eggs", "Cereals containing gluten"},
        )

    def test_rollup_off_keeps_only_own(self):
        res = allergens.get_allergens_for_items(["TST-RB-DISH"], rollup=False)
        self.assertEqual({a["name"] for a in res["TST-RB-DISH"]}, {"Sulphur dioxide and sulphites"})

    def test_cancelled_bom_stops_contributing(self):
        extra = "TST-RB-SOLO"
        _make_item(extra, [])
        _make_item("TST-RB-NUTS", ["Peanuts"])
        name = self._bom(extra, [("TST-RB-NUTS", None)])
        self.assertEqual(
            [a["code"] for a in allergens.get_allergens_for_items([extra], rollup=True)[extra]],
            ["PEA"],
        )
        frappe.get_doc("BOM", name).cancel()
        self.assertEqual(allergens.get_allergens_for_items([extra], rollup=True)[extra], [])
