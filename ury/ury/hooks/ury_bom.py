"""BOM helpers for allergen roll-up.

An item's computed allergens are its own allergens plus those of every
component in its default BOM, followed through sub-assemblies.
"""

import frappe

MAX_DEPTH = 6


def get_default_bom(item_code):
    bom = frappe.db.get_value("Item", item_code, "default_bom")
    if bom:
        return bom
    return frappe.db.get_value(
        "BOM",
        {"item": item_code, "is_default": 1, "is_active": 1, "docstatus": 1},
        "name",
    )


def get_component_items(item_code, _seen=None, _depth=0):
    """All component item codes below `item_code` (recursive, cycle safe)."""
    seen = _seen if _seen is not None else {item_code}
    if _depth >= MAX_DEPTH:
        return set()

    bom = get_default_bom(item_code)
    if not bom:
        return set()

    components = set()
    rows = frappe.get_all(
        "BOM Item", filters={"parent": bom}, fields=["item_code", "bom_no"]
    )
    for row in rows:
        if row.item_code in seen:
            continue
        seen.add(row.item_code)
        components.add(row.item_code)
        components |= get_component_items(row.item_code, seen, _depth + 1)
    return components
