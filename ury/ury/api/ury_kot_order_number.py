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
from frappe.model.naming import getseries
from frappe.query_builder import DocType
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



def _order_series(opening_entry, aggregator=False):
    """Return the Series key that counts one shift's orders."""
    key = f"URY-ORDER-NO-{opening_entry}"
    return f"{key}-AGR" if aggregator else key



def ensure_series(key, current=0):
    """Create the Series row `key` at `current` unless it already exists."""
    series = DocType("Series")
    if not frappe.qb.from_(series).where(series.name == key).select(series.name).run():
        frappe.qb.into(series).columns("name", "current").insert(key, current).run()



def set_order_number(doc, event):
    """POS Invoice after_insert: assign the order number and collection code.


    Returns keep their bill's number and code."""
    if doc.get("is_return"):
        return
    # A copy (amendment) already carries the number and code of its order.
    is_copy = bool(doc.get("custom_ury_order_number"))
    branch = _branch(doc)
    if not _daily_numbers_enabled(branch):
        if not is_copy:
            _set_shift_number(doc)
    elif not is_copy:
        number = next_daily_number(branch, getdate(doc.get("posting_date")))
        _set_invoice_order_number(doc, f"{channel_prefix(doc)}{number}")
    if not is_copy:
        _set_collection_code(doc)



def _set_shift_number(doc):
    """Number a new invoice from its shift's locked counter (the default)."""
    aggregator = doc.order_type == "Aggregators"
    opening_entry = frappe.db.get_value(
        "POS Opening Entry",
        {"pos_profile": doc.pos_profile, "status": "Open", "docstatus": 1},
        "name",
    )
    if not opening_entry:
        _set_invoice_order_number(doc, "AGR - 1" if aggregator else "1")
        return


    number = getseries(_order_series(opening_entry, aggregator), 1)
    _set_invoice_order_number(doc, "AGR - " + number if aggregator else number)



def create_order_series(doc, event=None):
    """Create both order counters when a POS Opening Entry is submitted.

    Done on submit rather than on the first order: two first orders that
    arrive together would otherwise both try to insert the rows.
    """
    for aggregator in (False, True):
        ensure_series(_order_series(doc.name, aggregator))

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
