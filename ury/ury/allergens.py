"""Allergen master, roll-up and display helpers (POS, menu, KDS, receipt)."""

import frappe

from ury.ury.hooks.ury_bom import get_component_items

SETTINGS = "URY Allergen Settings"
SURFACES = ("pos", "menu", "kds", "receipt")

# name, short code, icon
EU_ALLERGENS = [
    ("Celery", "CEL", "🥬"),
    ("Cereals containing gluten", "GLU", "🌾"),
    ("Crustaceans", "CRU", "🦐"),
    ("Eggs", "EGG", "🥚"),
    ("Fish", "FIS", "🐟"),
    ("Lupin", "LUP", "🌼"),
    ("Milk", "MLK", "🥛"),
    ("Molluscs", "MOL", "🐚"),
    ("Mustard", "MUS", "🟡"),
    ("Tree nuts", "NUT", "🌰"),
    ("Peanuts", "PEA", "🥜"),
    ("Sesame seeds", "SES", "⚪"),
    ("Soybeans", "SOY", "🫘"),
    ("Sulphur dioxide and sulphites", "SO2", "🍷"),
]


def seed_allergens():
    """Install the 14 EU allergens. Idempotent; never overwrites edits."""
    for name, code, icon in EU_ALLERGENS:
        if frappe.db.exists("Allergen", name):
            continue
        frappe.get_doc(
            {
                "doctype": "Allergen",
                "allergen_name": name,
                "code": code,
                "icon": icon,
                "enabled": 1,
            }
        ).insert(ignore_permissions=True)


def get_settings():
    if not frappe.db.exists("DocType", SETTINGS):
        return frappe._dict(
            enable_allergens=0,
            rollup_from_bom=0,
            show_on_pos=0,
            show_on_menu=0,
            show_on_kds=0,
            show_on_receipt=0,
        )
    return frappe.get_cached_doc(SETTINGS)


def is_enabled(surface):
    """True when allergens are enabled and shown on the given surface."""
    if surface not in SURFACES:
        return False
    settings = get_settings()
    return bool(settings.enable_allergens and settings.get(f"show_on_{surface}"))


def get_allergens_for_items(item_codes, rollup=None):
    """Map item code -> list of {name, code, icon} (own plus BOM components)."""
    item_codes = [c for c in dict.fromkeys(item_codes) if c]
    if not item_codes:
        return {}

    if rollup is None:
        rollup = bool(get_settings().rollup_from_bom)

    components = {}
    if rollup:
        for code in item_codes:
            components[code] = get_component_items(code)

    lookup = set(item_codes)
    for comps in components.values():
        lookup |= comps

    own = {}
    rows = frappe.get_all(
        "Item Allergen",
        filters={
            "parenttype": "Item",
            "parentfield": "custom_allergens",
            "parent": ("in", list(lookup)),
        },
        fields=["parent", "allergen"],
    )
    for row in rows:
        own.setdefault(row.parent, set()).add(row.allergen)

    details = {
        a.name: {
            "name": a.name,
            "label": frappe._(a.name),
            "code": a.code or a.name[:3].upper(),
            "icon": a.icon,
        }
        for a in frappe.get_all(
            "Allergen", filters={"enabled": 1}, fields=["name", "code", "icon"]
        )
    }

    result = {}
    for code in item_codes:
        names = set(own.get(code, ()))
        for comp in components.get(code, ()):
            names |= own.get(comp, set())
        result[code] = [details[n] for n in sorted(names) if n in details]
    return result


def attach_allergens(rows, surface, item_key="item"):
    """Add an `allergens` list to each dict in `rows` when the surface is on."""
    if not is_enabled(surface):
        return rows
    mapping = get_allergens_for_items([r.get(item_key) for r in rows])
    for r in rows:
        r["allergens"] = mapping.get(r.get(item_key), [])
    return rows


def allergen_line(item_code, surface="receipt"):
    """Jinja helper: 'Contains: Milk, Eggs' for print formats, or ''."""
    if not item_code or not is_enabled(surface):
        return ""
    names = [a["name"] for a in get_allergens_for_items([item_code]).get(item_code, [])]
    if not names:
        return ""
    return frappe._("Contains") + ": " + ", ".join(frappe._(n) for n in names)


def attach_kot_allergens(kots):
    """Add `allergens` to every item row of the given KOT dicts (KDS surface)."""
    if not is_enabled("kds"):
        return kots
    rows = [row for kot in kots for row in kot.get("kot_items") or []]
    mapping = get_allergens_for_items([r.get("item") for r in rows])
    for row in rows:
        row["allergens"] = mapping.get(row.get("item"), [])
    return kots
