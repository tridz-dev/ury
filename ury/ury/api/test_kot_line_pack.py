"""Per-line pack flag on KOT items (T-SM4).

A packed line (a boxed dessert at a table) keeps its flag through KOT
creation, leads its kitchen comment with PACK, and sets the KOT-level
table_takeaway flag the kitchen print already shows.
"""

import json
import os
from unittest.mock import MagicMock, patch

import frappe
from frappe.tests import IntegrationTestCase

from ury.ury.api.ury_kot_generate import (
    PACK_MARK,
    _line_keyed_items,
    create_kot_doc,
    create_order_items,
)

MODULE = "ury.ury.api.ury_kot_generate"


def _make_kot(items):
    kot_doc = MagicMock()
    kot_doc.name = "KOT-PACK-1"
    kot_doc.table_takeaway = 0
    invoice = frappe._dict(custom_ury_order_number="7", order_type="Dine In", custom_aggregator_id=None)
    with patch(f"{MODULE}.frappe.get_doc", return_value=kot_doc), patch(
        f"{MODULE}._menu_courses", return_value={}
    ), patch(f"{MODULE}.frappe.enqueue"):
        create_kot_doc(
            "INV-1", "Guest", "T1", create_order_items(items), "New Order", "",
            "POS-1", "KOT-.####", "Kitchen", pos_invoice=invoice, menu="M",
        )
    rows = [c.args[1] for c in kot_doc.append.call_args_list if c.args[0] == "kot_items"]
    return kot_doc, rows


class TestKotLinePack(IntegrationTestCase):
    def test_packed_line_printed(self):
        kot_doc, rows = _make_kot([
            {"item": "MAIN", "item_name": "Main", "qty": 1, "comment": ""},
            {"item": "CAKE", "item_name": "Cake", "qty": 1, "comment": "no nuts", "pack": True},
        ])
        main, cake = rows
        self.assertEqual(main["pack"], 0)
        self.assertEqual(main["comments"], "")
        self.assertEqual(cake["pack"], 1)
        self.assertEqual(cake["comments"], f"{PACK_MARK} | no nuts")
        self.assertEqual(kot_doc.table_takeaway, 1)

    def test_no_packed_line_leaves_kot_unflagged(self):
        kot_doc, rows = _make_kot([{"item": "MAIN", "item_name": "Main", "qty": 1, "pack": "0"}])
        self.assertEqual(rows[0]["pack"], 0)
        self.assertEqual(kot_doc.table_takeaway, 0)

    def test_pack_mark_not_doubled(self):
        _, rows = _make_kot([{"item": "C", "item_name": "C", "qty": 1, "comment": PACK_MARK, "pack": 1}])
        self.assertEqual(rows[0]["comments"], PACK_MARK)

    def test_line_keyed_items_keep_pack(self):
        lines = _line_keyed_items([{"item": "CAKE", "item_name": "Cake", "qty": 2, "pack": "true"}])
        self.assertEqual(list(lines.values())[0]["pack"], 1)

    def test_doctype_has_pack_field(self):
        path = os.path.join(os.path.dirname(__file__), "..", "doctype", "ury_kot_items", "ury_kot_items.json")
        with open(path) as fh:
            fields = {f["fieldname"]: f for f in json.load(fh)["fields"]}
        self.assertEqual(fields["pack"]["fieldtype"], "Check")
