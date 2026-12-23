"""Guest-facing order number and collection code for POS Invoices (T-SM14).

Order number: one sequence per branch per posting day, never reused within the
day, shown with a channel prefix (K12 kiosk, A12 app/web/QR, P12 POS/captain,
G12 aggregators). The old scheme reset per POS Opening Entry, so two terminals
or shifts could both show #42 on one counter board.

Collection code: 4 random digits for hand-over (never shown on the board).
Stored in the invoice's ``custom_mode_fields`` JSON as ``collection_code`` when
that field exists. On by default for COUNTER, PICKUP and DELIVERY, off for
TABLE; a POS Profile check field ``custom_require_collection_code`` (when the
site has it) overrides the default for that profile.
"""

import json
import secrets

import frappe
from frappe.utils import getdate

CHANNEL_PREFIX = {
    "Kiosk": "K",
    "Web": "A",
    "QR Table": "A",
    "QR Pickup": "A",
    "QR Branch": "A",
    "Table Tablet": "A",
    "POS": "P",
    "Captain": "P",
}
AGGREGATOR_PREFIX = "G"
DEFAULT_PREFIX = "P"
CODE_MODES = ("COUNTER", "PICKUP", "DELIVERY")
PROFILE_CODE_FIELD = "custom_require_collection_code"
MODE_FIELDS = "custom_mode_fields"


def _set_invoice_fields(doc, values):
    """Write to the database and to `doc` in memory.

    `sync_order` hands the just-saved invoice to `kot_execute`, and
    `create_kot_doc` copies `custom_ury_order_number` into URY KOT `order_no`,
    so the in-memory copy must match. Plain `frappe.db.set_value` (not
    `doc.db_set`) so the invoice's change hooks do not run a second time.
    """
    frappe.db.set_value("POS Invoice", doc.name, values, update_modified=False)
    for field, value in values.items():
        setattr(doc, field, value)


def channel_prefix(doc):
    if doc.get("order_type") == "Aggregators":
        return AGGREGATOR_PREFIX
    return CHANNEL_PREFIX.get(doc.get("custom_order_source") or "POS", DEFAULT_PREFIX)


def _branch(doc):
    return doc.get("branch") or frappe.get_cached_value("POS Profile", doc.pos_profile, "branch")


def next_daily_number(branch, pos_profile, day, exclude=None):
    """Next number in the branch's sequence for `day` (1 when none yet).

    The Branch row is locked for the rest of the transaction so two invoices
    saved at once cannot read the same maximum. Without a branch the sequence
    falls back to the POS Profile.
    """
    if branch:
        frappe.db.sql("SELECT name FROM `tabBranch` WHERE name=%s FOR UPDATE", branch)
        scope, value = "branch", branch
    else:
        scope, value = "pos_profile", pos_profile
    row = frappe.db.sql(
        f"""SELECT MAX(CAST(REGEXP_SUBSTR(custom_ury_order_number, '[0-9]+$') AS UNSIGNED))
            FROM `tabPOS Invoice`
            WHERE `{scope}`=%s AND posting_date=%s AND name!=%s
              AND IFNULL(custom_ury_order_number, '')!=''""",
        (value, day, exclude or ""),
    )
    return int((row and row[0][0]) or 0) + 1


def collection_code_required(doc):
    meta = frappe.get_meta("POS Profile")
    if meta.has_field(PROFILE_CODE_FIELD):
        flag = frappe.db.get_value("POS Profile", doc.pos_profile, PROFILE_CODE_FIELD)
        if flag is not None:
            return bool(int(flag))
    return (doc.get("custom_service_mode") or "") in CODE_MODES


def new_collection_code():
    return f"{secrets.randbelow(10000):04d}"


def _mode_fields(doc):
    raw = doc.get(MODE_FIELDS)
    if isinstance(raw, dict):
        return dict(raw)
    try:
        value = json.loads(raw) if raw else {}
    except (TypeError, ValueError):
        value = {}
    return value if isinstance(value, dict) else {}


def set_order_number(doc, event):
    """POS Invoice after_insert: assign the order number and collection code."""
    if doc.get("custom_ury_order_number"):
        return
    day = getdate(doc.get("posting_date"))
    number = next_daily_number(_branch(doc), doc.pos_profile, day, exclude=doc.name)
    values = {"custom_ury_order_number": f"{channel_prefix(doc)}{number}"}
    if frappe.get_meta("POS Invoice").has_field(MODE_FIELDS) and collection_code_required(doc):
        fields = _mode_fields(doc)
        if not fields.get("collection_code"):
            fields["collection_code"] = new_collection_code()
            values[MODE_FIELDS] = json.dumps(fields)
    _set_invoice_fields(doc, values)


def set_last_invoice_in_pos_open(doc, event):
    try:
        invoice = frappe.get_last_doc(
            "POS Invoice", filters={"pos_profile": doc.pos_profile,"order_type": ["!=", "Aggregators"]}
        )
        doc.custom_ury_last_invoice = invoice.name
    except:
        pass
    try:
        aggregator_invoice =frappe.get_last_doc(
            "POS Invoice", filters={"pos_profile": doc.pos_profile,"order_type": "Aggregators"}
        )
        doc.custom_ury_last_aggregator_invoice = aggregator_invoice.name
    except:
        pass
