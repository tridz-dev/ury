"""Order number and collection code of a POS Invoice.

Order number. By default numbers are counted per POS Opening Entry ("12",
"AGR - 1"), as they always were. A branch that ticks "Order Numbers per Branch
and Day" (Branch, `custom_daily_order_numbers`) gets one sequence per branch and
posting day instead, shown with a letter for the channel: P12 (POS, captain),
K12 (kiosk), A12 (QR, web, tablet), G1 (aggregators). Two terminals of one
branch then never show the same number on the same day.

Collection code. 4 random digits for hand-over, never shown on the board, kept
in the invoice's `custom_mode_fields` JSON as `collection_code`. Opt-in: only
orders of a POS Profile with "Require Collection Code" ticked get one.
"""

import json
import secrets

import frappe
from frappe.utils import cint, getdate

DAILY_NUMBERS_FIELD = "custom_daily_order_numbers"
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
PROFILE_CODE_FIELD = "custom_require_collection_code"
MODE_FIELDS = "custom_mode_fields"
SERIES_NAME_LENGTH = 100  # tabSeries.name


def _set_invoice_order_number(doc, order_number):
    """Write the order number to the database and to `doc` in memory.

    Callers in the same request reuse this in-memory document: `sync_order`
    hands the just-saved invoice to `kot_execute` through `remember_doc`, and
    `create_kot_doc` copies `custom_ury_order_number` into URY KOT `order_no`.
    A database-only write left the first KOT of every new order without an
    order number. Plain `frappe.db.set_value` (not `doc.db_set`) so the
    invoice's `before_change`/`on_change` hooks do not run a second time.
    """
    frappe.db.set_value(
        "POS Invoice",
        doc.name,
        "custom_ury_order_number",
        order_number,
        update_modified=False,
    )
    doc.custom_ury_order_number = order_number


def set_order_number(doc, event):
    """POS Invoice after_insert: assign the order number and collection code."""
    # A copy (return, amendment) already carries the number and code of its order.
    is_copy = bool(doc.get("custom_ury_order_number"))
    branch = _branch(doc)
    if not _daily_numbers_enabled(branch):
        _set_opening_entry_number(doc)
    elif not is_copy:
        number = next_daily_number(branch, getdate(doc.get("posting_date")))
        _set_invoice_order_number(doc, f"{channel_prefix(doc)}{number}")
    if not is_copy:
        _set_collection_code(doc)


def _branch(doc):
    if doc.get("branch") or not doc.pos_profile:
        return doc.get("branch")
    return frappe.get_cached_value("POS Profile", doc.pos_profile, "branch")


def _daily_numbers_enabled(branch):
    return bool(branch and cint(frappe.get_cached_value("Branch", branch, DAILY_NUMBERS_FIELD)))


def channel_prefix(doc):
    if doc.get("order_type") == "Aggregators":
        return AGGREGATOR_PREFIX
    return CHANNEL_PREFIX.get(doc.get("custom_order_source") or "POS", DEFAULT_PREFIX)


def next_daily_number(branch, day):
    """Next number in the branch's sequence for `day` (1 when none yet).

    The counter is a row of Frappe's own Series table, so it stays locked until
    the order commits, like the invoice's naming series. Counting in one
    statement matters: reading the highest number of the day instead returns
    the transaction's old snapshot, and two orders saved at once would share a
    number even while holding a lock.
    """
    key = f"URY-ORDER-{day}-{branch}"[:SERIES_NAME_LENGTH]
    frappe.db.sql(
        """INSERT INTO `tabSeries` (`name`, `current`) VALUES (%s, 1)
           ON DUPLICATE KEY UPDATE `current` = `current` + 1""",
        key,
    )
    return cint(frappe.db.sql("SELECT `current` FROM `tabSeries` WHERE `name` = %s", key)[0][0])


def collection_code_required(doc):
    if not frappe.get_meta("POS Profile").has_field(PROFILE_CODE_FIELD):
        return False
    return bool(cint(frappe.db.get_value("POS Profile", doc.pos_profile, PROFILE_CODE_FIELD)))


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


def _set_collection_code(doc):
    if not frappe.get_meta("POS Invoice").has_field(MODE_FIELDS) or not collection_code_required(doc):
        return
    fields = _mode_fields(doc)
    if fields.get("collection_code"):
        return
    fields["collection_code"] = new_collection_code()
    value = json.dumps(fields)
    frappe.db.set_value("POS Invoice", doc.name, MODE_FIELDS, value, update_modified=False)
    doc.custom_mode_fields = value


def _set_opening_entry_number(doc):
    """Count from the last invoice before the POS Opening Entry (the default).

    Without an open entry, or on its first order, the number is 1."""
    pos_profile = doc.pos_profile
    if doc.order_type == "Aggregators":
        last_invoice = frappe.get_value(
            "POS Opening Entry",
            {"pos_profile": pos_profile, "status": "Open"},
            "custom_ury_last_aggregator_invoice",
        )
    else:
        last_invoice = frappe.get_value(
            "POS Opening Entry",
            {"pos_profile": pos_profile, "status": "Open"},
            "custom_ury_last_invoice",
        )
    if last_invoice:
        last_invoice_number = int(last_invoice[-5:])

        current_invoice = doc.name

        current_invoice_number = int(current_invoice[-5:])

        order_number = current_invoice_number - last_invoice_number
        if order_number > 0:
            if doc.order_type == "Aggregators":
                order_number = "AGR - " + str(order_number)
            _set_invoice_order_number(doc, order_number)
        else:
            _set_invoice_order_number(doc, current_invoice_number)
    else:
        pos_open_name = frappe.get_value(
            "POS Opening Entry",
            {"pos_profile": pos_profile, "status": "Open"},
            "name",
        )

        # invoice = frappe.get_last_doc(
        #     "POS Invoice", filters={"pos_profile": doc.pos_profile}
        # )

        if doc.order_type == "Aggregators":
            aggregator_invoice =frappe.get_last_doc(
                "POS Invoice", filters={"pos_profile": doc.pos_profile,"order_type": "Aggregators"}
            )
            aggregator_invoice_number = int(aggregator_invoice.name[-5:])
            aggregator_last_order_number = aggregator_invoice_number - 1
            frappe.db.set_value(
                "POS Opening Entry", pos_open_name, "custom_ury_last_aggregator_invoice", aggregator_last_order_number
            )
        else:
            invoice = frappe.get_last_doc(
                "POS Invoice", filters={"pos_profile": doc.pos_profile,"order_type": ["!=", "Aggregators"]}
            )

            invoice_number = int(invoice.name[-5:])
            last_order_number = invoice_number - 1

            frappe.db.set_value(
                "POS Opening Entry", pos_open_name, "custom_ury_last_invoice", last_order_number
            )
        
        default_value = "AGR - 1" if doc.order_type == "Aggregators" else "1"
        _set_invoice_order_number(doc, default_value)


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