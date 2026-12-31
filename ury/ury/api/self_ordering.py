# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# For license information, please see license.txt
#
# Customer-safe ordering API (QR web / kiosk / table tablet).
#
# This module is the trust boundary between anonymous customers/devices and
# the existing staff-facing POS domain. Every whitelisted function here is
# `allow_guest=True` and must derive branch/table/profile/permission purely
# from a server-issued, verified token (`session` or a QR `token`) — never
# from client-supplied branch/table/profile values.
#
# Internally it reuses the Phase 1 domain extractions rather than
# reimplementing menu resolution, pricing, or invoice lookup:
#   - resolve_restaurant_menu()        (ury/ury_pos/api.py)
#   - price_items_for_invoice()        (ury/ury/doctype/ury_order/ury_order.py)
#   - _resolve_or_create_pos_invoice() (ury/ury/doctype/ury_order/ury_order.py)
#   - kot_execute()                    (ury/ury/api/ury_kot_generate.py)
#
# Privileged internal reads/writes (loading/saving a POS Invoice, creating a
# service request) run under a brief `frappe.set_user("Administrator")`
# elevation *after* the caller's session/table token has already been
# verified — the token check is the real authorization boundary, not the
# Frappe user session. Elevation is always narrow and wrapped in try/finally.

import base64
import hashlib
import functools
import hmac
import json
from contextlib import contextmanager

import frappe
from erpnext.accounts.utils import get_currency_precision
from frappe import _
from frappe.rate_limiter import rate_limit
from frappe.utils import add_to_date, cint, flt, now_datetime, time_diff_in_seconds

from ury.ury_pos.api import resolve_restaurant_menu
from ury.ury.doctype.ury_order.ury_order import (
    _resolve_or_create_pos_invoice,
    _ensure_invoice_reservation_ref,
    cancel_order,
    lock_bill,
    lock_tables,
    plain_when_busy,
    price_items_for_invoice,
    price_set_by_hand,
    _invoices_holding_table,
    _table_in_invoice,
    _serialized_order_sync,
    _sync_order_lock_name,
)
from ury.ury.api.ury_availability import get_item_availability
from ury.ury.api.ury_kot_generate import kot_execute
from ury.ury.api.ury_order_reservation_service import reconcile_order_reservations
from ury.ury.api.ury_stock_policy import get_branch_stock_policy
from ury.ury.api.table_occupancy import publish_table_occupancy_update
from ury.ury.utils import pay_online
from ury.ury.utils.branch_settings import get_branch_menu, order_type_menus_on, separate_menus_on
from ury.ury.utils.isolated import self_ordering_in_use
from ury.ury.utils.menu_price import get_selling_rates
from ury.ury.utils.online_payments import paid_online, paid_online_by_invoice
from ury.ury.utils.totals import amount_due

SESSION_TOKEN_BYTES_HASH_LEN = 64  # frappe.generate_hash(length=..)
MAX_ITEMS_PER_REQUEST = 50
MAX_COMMENT_LEN = 200
MAX_QTY_PER_ITEM = 50
DEFAULT_MAX_LINES_PER_ORDER = 30
DEFAULT_MAX_OPEN_WEB_ORDERS = 50

# Order types a profile offers when its "Order Types" table is empty: the
# behaviour before the table existed (Dine In with a table, Take Away without).
DEFAULT_ORDER_TYPES = ("Dine In", "Take Away")
# A Web session has no table, so it can only be Take Away or Delivery.
WEB_ORDER_TYPES = ("Take Away", "Delivery")
DEFAULT_WEB_SESSION_LIMIT_PER_MINUTE = 10
DEFAULT_ORDER_LIMIT_PER_MINUTE = 30
DEFAULT_CANCEL_LIMIT_PER_MINUTE = 5
MAX_IDEMPOTENCY_KEY_LEN = 140
# A client line carries ids and quantities only; a price-like field is refused, never read.
CLIENT_PRICE_FIELDS = frozenset({
    "rate", "price", "price_list_rate", "base_rate", "net_rate", "unit_price", "amount",
    "discount_percentage", "discount_amount", "total",
})
LAST_ACTIVITY_WRITE_INTERVAL_SECONDS = 60
# Request limits per window of RATE_LIMIT_WINDOW_SECONDS. They only protect the
# server; each can be overridden in the `ury_self_ordering_rate_limits` site
# config dict.
RATE_LIMIT_WINDOW_SECONDS = 60
DEFAULT_LIMITS = {
    "context_open_per_minute": 30,
    "table_request_per_minute": 6,
    "payment_per_minute": 10,
}
PICKUP_QR_EPOCH = 1
PHONE_PROMPT_REPEAT_SECONDS = 30
WRONG_PIN_LIMIT = 10
WRONG_PIN_WINDOW = 5 * 60


# ---------------------------------------------------------------------------
# Typed errors
# ---------------------------------------------------------------------------

class UryError(Exception):
    """Mixin carrying a stable error `code` (contract section 5) so callers
    map errors by type and code, never by message text. Raised through
    `_throw`, which pairs it with the Frappe base class (ValidationError,
    PermissionError, DoesNotExistError) that sets the HTTP status."""

    code = "INTERNAL"


_ury_error_classes = {}


def ury_error_class(code, base=frappe.ValidationError):
    """The UryError subclass for `code` on top of `base`, one class per pair."""
    cls = _ury_error_classes.get((code, base))
    if cls is None:
        cls = type(f"Ury{base.__name__}", (UryError, base), {"code": code})
        _ury_error_classes[(code, base)] = cls
    return cls


def _throw(code, message, base=frappe.ValidationError):
    frappe.throw(message, ury_error_class(code, base))


def _limit(name):
    overrides = frappe.conf.get("ury_self_ordering_rate_limits") or {}
    return cint(overrides.get(name)) or DEFAULT_LIMITS[name]


# ---------------------------------------------------------------------------
# Elevation helper
# ---------------------------------------------------------------------------

class _elevated:
    """Context manager: run a narrow block as Administrator, then restore
    the caller's original user and request state. Never widen what happens
    inside.

    `frappe.set_user()` also overwrites `session.sid`, `session.data` and
    `form_dict`. Restoring only the user would leave a logged-in caller (for
    example a Website User ordering from the same browser) with their sid
    replaced by their user name, so the response would set a wrong `sid`
    cookie and drop their login. All four are therefore put back on exit."""

    def __enter__(self):
        self._previous_user = frappe.session.user
        self._previous_sid = frappe.session.sid
        self._previous_data = frappe.session.data
        self._previous_form_dict = frappe.local.form_dict
        frappe.set_user("Administrator")
        return self

    def __exit__(self, exc_type, exc, tb):
        frappe.set_user(self._previous_user)
        frappe.session.sid = self._previous_sid
        frappe.session.data = self._previous_data
        frappe.local.form_dict = self._previous_form_dict
        return False


def _ensure_admin_branch_mapping(branch):
    """`getBranch()` (ury/ury_pos/api.py) — used deep inside the shared KOT
    pipeline (`create_kot_doc`) that `kot_execute()` calls — resolves branch
    from a `URY User` child-table row on `Branch` matching
    `frappe.session.user`. Under `_elevated()` that user is "Administrator",
    which has no such row by default, so KOT creation for a self-ordered
    item fails with "User is not Associated with any Branch" even though
    the invoice itself saves fine (kot_execute's caller already tolerates
    KOT failure without surfacing it to the customer, which is exactly why
    this was silent instead of loud — caught only by an actual end-to-end
    order placement, not by the mocked unit tests).

    Idempotently register Administrator against `branch` so `getBranch()`
    resolves during elevation, without touching the shared KOT/getBranch
    code itself. Administrator is used (not a new technical user) because
    kot_execute()/create_kot_doc() also perform frappe.has_permission()
    checks that a fresh no-role user would fail.
    """
    if not branch:
        return
    already_mapped = frappe.db.exists("URY User", {"parent": branch, "parenttype": "Branch", "user": "Administrator"})
    if already_mapped:
        return
    branch_doc = frappe.get_doc("Branch", branch)
    branch_doc.append("user", {"user": "Administrator"})
    branch_doc.save(ignore_permissions=True)


# ---------------------------------------------------------------------------
# Stateless QR token (table / pickup) — signed, not stored per-table
# ---------------------------------------------------------------------------

def _get_profile_secret(profile_name):
    secret = frappe.db.get_value("URY Self Ordering Profile", profile_name, "qr_signing_secret")
    if not secret:
        frappe.throw(_("Self ordering is not configured for this restaurant"), frappe.ValidationError)
    return secret


def _sign(payload, secret):
    return hmac.new(secret.encode(), payload.encode(), hashlib.sha256).hexdigest()


@frappe.whitelist()
def generate_qr_token(profile, table=None):
    """Staff-only: mint an opaque QR token for a table (or a pickup token
    when table is None) belonging to `profile`. Called from the desk / a
    future QR-management UI — never called by customers."""

    if not frappe.has_permission("URY Self Ordering Profile", "write", frappe.get_doc("URY Self Ordering Profile", profile)):
        frappe.throw(_("Not permitted"), frappe.PermissionError)

    if table:
        if not frappe.db.exists("URY Table", table):
            frappe.throw(_("Invalid table"), frappe.ValidationError)
        table_branch = frappe.db.get_value("URY Table", table, "branch")
        profile_branch = frappe.db.get_value("URY Self Ordering Profile", profile, "branch")
        if table_branch != profile_branch:
            frappe.throw(_("Table does not belong to this restaurant"), frappe.ValidationError)

    return _mint_qr_token(profile, table)


def _table_qr_epoch(table):
    return cint(frappe.db.get_value("URY Table", table, "qr_epoch")) or 1


def _mint_qr_token(profile, table=None):
    """Signed `profile|table|epoch`. The epoch is the table's `qr_epoch`, so
    rotating it (`rotate_table_qr`) makes every earlier printed code stale."""
    secret = _get_profile_secret(profile)
    epoch = _table_qr_epoch(table) if table else PICKUP_QR_EPOCH
    payload = f"{profile}|{table or 'PICKUP'}|{epoch}"
    signature = _sign(payload, secret)
    raw = f"{payload}|{signature}"
    return base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=")


@frappe.whitelist(methods=["POST"])
def rotate_table_qr(table, profile=None):
    """Staff-only: invalidate every printed QR code of `table` by bumping its
    `qr_epoch`, and close the table's Active ordering sessions. Returns the
    new epoch and, when `profile` is given, the new token to print."""
    table_doc = frappe.get_doc("URY Table", table)
    if not frappe.has_permission("URY Table", "write", table_doc):
        _throw("FORBIDDEN", _("Not permitted"), frappe.PermissionError)
    frappe.db.sql("select name from `tabURY Table` where name = %s for update", table)
    epoch = _table_qr_epoch(table) + 1
    frappe.db.set_value("URY Table", table, "qr_epoch", epoch, update_modified=False)
    _close_sessions({"table": table})
    result = {"table": table, "qr_epoch": epoch}
    if profile:
        result["token"] = generate_qr_token(profile, table)
    return result


def _read_qr_payload(payload):
    """(profile, table, epoch) of a signed payload. Codes printed before
    epochs existed hold `profile|table`: that is epoch 1, so they work until
    the table's code is replaced. Names may contain "|", so a payload is read
    as the newer form only when that names a real profile."""
    parts = payload.rsplit("|", 2)
    if len(parts) == 3 and parts[2].isdigit() and frappe.db.exists("URY Self Ordering Profile", parts[0]):
        return parts[0], parts[1], cint(parts[2])
    profile, table = payload.rsplit("|", 1)
    return profile, table, 1


def _verify_qr_token(token):
    try:
        padded = token + "=" * (-len(token) % 4)
        raw = base64.urlsafe_b64decode(padded.encode()).decode()
        payload, signature = raw.rsplit("|", 1)
        profile, table, epoch = _read_qr_payload(payload)
    except Exception:
        _throw("QR_INVALID", _("Invalid ordering link"), frappe.PermissionError)
    # The decoder ignores extra characters. Accept only the issued spelling, or
    # one link could be altered endlessly to get a fresh rate limit each time.
    if base64.urlsafe_b64encode(raw.encode()).decode().rstrip("=") != token:
        _throw("QR_INVALID", _("Invalid ordering link"), frappe.PermissionError)

    secret = _get_profile_secret(profile)
    expected = _sign(payload, secret)
    if not hmac.compare_digest(expected, signature):
        _throw("QR_INVALID", _("Invalid ordering link"), frappe.PermissionError)

    profile_doc = frappe.get_doc("URY Self Ordering Profile", profile)
    if not profile_doc.enabled:
        _throw("ORDERING_UNAVAILABLE", _("Ordering is currently unavailable for this restaurant"))

    if table == "PICKUP":
        if cint(epoch) != PICKUP_QR_EPOCH:
            _throw("QR_INVALID", _("Invalid ordering link"), frappe.PermissionError)
        if not profile_doc.enable_qr_pickup_ordering:
            _throw("SM_MODE_DISABLED", _("Pickup ordering is not enabled"))
        return profile_doc, None, "QR Pickup"

    if not profile_doc.enable_qr_table_ordering:
        _throw("SM_MODE_DISABLED", _("Table ordering is not enabled"))
    if not frappe.db.exists("URY Table", table):
        frappe.throw(_("Invalid table"), frappe.ValidationError)
    # Same branch-membership check the device (kiosk/tablet) path enforces
    # in assign_device_table() -- a QR token must not be honored for a table
    # that doesn't belong to the token's own ordering profile's branch.
    table_row = frappe.db.get_value("URY Table", table, ["branch", "qr_epoch"], as_dict=True)
    if table_row.branch != profile_doc.branch:
        frappe.throw(_("Invalid table"), frappe.ValidationError)
    if cint(epoch) != (cint(table_row.qr_epoch) or 1):
        _throw(
            "QR_STALE",
            _("This QR code has been replaced. Please scan the code on your table."),
            frappe.PermissionError,
        )
    return profile_doc, table, "QR Table"


# ---------------------------------------------------------------------------
# Device authentication (kiosk / table tablet)
# ---------------------------------------------------------------------------

def _hash_credential(raw_credential):
    return hashlib.sha256(raw_credential.encode()).hexdigest()


@frappe.whitelist()
def enroll_device(device):
    """Staff-only: (re)issue a device credential for a provisioned
    URY Ordering Device. The raw credential is shown once and must be
    stored securely on the device; only its hash is persisted."""

    doc = frappe.get_doc("URY Ordering Device", device)
    if not frappe.has_permission("URY Ordering Device", "write", doc):
        frappe.throw(_("Not permitted"), frappe.PermissionError)

    raw_credential = frappe.generate_hash(length=40)
    with _elevated():
        frappe.db.set_value("URY Ordering Device", device, "credential_hash", _hash_credential(raw_credential))
    return {"device_id": doc.device_id, "credential": raw_credential}


def _resolve_device(device_id, credential):
    credential_hash = _hash_credential(credential)
    device_name = frappe.db.get_value(
        "URY Ordering Device",
        {"device_id": device_id, "credential_hash": credential_hash, "enabled": 1},
        "name",
    )
    if not device_name:
        _throw("DEVICE_UNKNOWN", _("Device not recognized"), frappe.PermissionError)

    device = frappe.get_doc("URY Ordering Device", device_name)
    profile = frappe.get_doc("URY Self Ordering Profile", device.ordering_profile)
    if not profile.enabled or not profile.enable_kiosk_ordering:
        _throw("ORDERING_UNAVAILABLE", _("Kiosk ordering is currently unavailable"))

    table = device.fixed_table if device.table_mode == "Fixed" else None
    source = "Table Tablet" if device.device_type == "Table Tablet" else "Kiosk"

    with _elevated():
        frappe.db.set_value("URY Ordering Device", device.name, "last_seen", now_datetime())

    return profile, table, source, device.name, device.layout


# ---------------------------------------------------------------------------
# Order types
# ---------------------------------------------------------------------------

def _enabled_order_types(profile):
    """Order types `profile` accepts: the enabled rows of its "Order Types"
    table, or DEFAULT_ORDER_TYPES when the table is empty."""
    rows = profile.get("order_types") or []
    if not rows:
        return DEFAULT_ORDER_TYPES
    return tuple(row.order_type for row in rows if row.enabled)


def _delivery_available():
    """Delivery needs a fee, a minimum and an address that only an app can
    supply, so it is offered only while some app registers the
    `self_ordering_resolve_order` hook."""
    return bool(frappe.get_hooks("self_ordering_resolve_order"))


def _session_order_type(session):
    """Order type of `session`. Sessions opened before the field existed
    have none and keep the old rule: Dine In at a table, Take Away without."""
    return session.order_type or ("Dine In" if session.table else "Take Away")


def _session_menu(session, branch):
    """Menu for a customer session, resolved server-side from the session's
    order type.

    This is the menu `_resolve_or_create_pos_invoice()` prices the order from:
    the room's at a table when the branch has "Room Wise Menu" on, the order
    type's without a table when it has "Order Type Wise Menu" on, else the
    branch's default menu."""
    with _elevated():
        own_menus = separate_menus_on(branch)
        room = frappe.db.get_value("URY Table", session.table, "restaurant_room") if own_menus and session.table else None
        menu = resolve_restaurant_menu(
            branch=branch,
            room=room,
            order_type=_session_order_type(session),
            cashier=own_menus,
        )
    return _without_disabled_items(menu)


def _without_disabled_items(menu):
    """`menu` without the Items that are disabled: URY Menu Item rows don't
    carry Item.disabled. Returns a new dict; `menu` is not changed."""
    item_codes = [row["item"] for row in menu.get("items") or []]
    if not item_codes:
        return menu
    disabled = {
        name for (name,) in frappe.db.sql(
            "select name from `tabItem` where disabled = 1 and name in %(items)s", {"items": item_codes}
        )
    }
    if not disabled:
        return menu
    return {**menu, "items": [row for row in menu["items"] if row["item"] not in disabled]}


def reprice_draft(invoice, order_type):
    """Price the lines of a draft order from the menu of its new `order_type`.

    Does nothing unless the branch has "Order Type Wise Menu" on and the type
    has another price list. Refused when that menu lacks an ordered item. A
    price staff set by hand is kept."""
    if not order_type_menus_on(invoice.branch):
        return
    menu = get_branch_menu(invoice.branch, order_type=order_type, cashier=True)
    price_list = frappe.db.get_value("Price List", {"restaurant_menu": menu, "enabled": 1})
    if price_list == invoice.selling_price_list:
        return
    offered = set(frappe.get_all("URY Menu Item", filters={"parent": menu, "disabled": 0}, pluck="item"))
    for row in invoice.items:
        if row.item_code not in offered:
            _throw("ITEM_UNAVAILABLE", _("{0} is not available for {1}").format(row.item_name, _(order_type)))
    lines = [{"item": row.item_code, "item_name": row.item_name, "qty": row.qty} for row in invoice.items]
    priced = price_items_for_invoice(lines, price_list, invoice.pos_profile, invoice.branch, menu)
    prices = ("rate", "price_list_rate", "base_price_list_rate")
    for row, line in zip(invoice.items, priced):
        fields = ("custom_course",) if price_set_by_hand(row) else ("custom_course", *prices)
        row.update({key: line[key] for key in fields if key in line})
    invoice.selling_price_list = price_list


# ---------------------------------------------------------------------------
# Resolve hook
# ---------------------------------------------------------------------------

RESOLVE_HOOK = "self_ordering_resolve_order"
# form_dict entries that are not the customer's own input to the hook.
RESOLVE_PAYLOAD_EXCLUDED = ("cmd", "session", "items", "idempotency_key")
RESOLVE_RESULT_KEYS = ("customer", "order_type", "charges", "min_total", "contact", "discounts")
RESOLVE_CONTACT_KEYS = ("name", "mobile")
RESOLVE_CHARGE_KEYS = ("account_head", "amount", "description")
# A loyalty reward reserved for this order: the glue binds the reservation to
# the invoice and recomputes the amount on submit; the hook's figure is a preview.
RESOLVE_DISCOUNT_KEYS = ("reservation_id", "label", "amount")
RESOLVE_ORDER_TYPES = ("Take Away", "Delivery")


def _resolve_order_types():
    """Order types a resolve hook may set: those of the registry's TAKEAWAY
    modes once the catalogue is seeded, else RESOLVE_ORDER_TYPES."""
    from ury.ury.api import self_ordering_modes as modes

    if not modes.registry_active():
        return RESOLVE_ORDER_TYPES
    types = frappe.get_all("URY Service Mode", {"group": "TAKEAWAY"}, pluck="order_type", distinct=True)
    return tuple(sorted(set(types))) or RESOLVE_ORDER_TYPES


def _resolve_hook_fn():
    hooks = frappe.get_hooks(RESOLVE_HOOK)
    return frappe.get_attr(hooks[-1]) if hooks else None


def _is_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _check_resolve_result(result):
    """Validate what a resolve hook returned and normalise it. A hook that
    returns anything else is a bug in that hook, not a customer error."""
    if result is None:
        return None
    if not isinstance(result, dict):
        raise TypeError("resolve hook must return a dict or None")
    unknown = set(result) - set(RESOLVE_RESULT_KEYS)
    if unknown:
        raise ValueError(f"resolve hook returned unknown keys {sorted(unknown)}")

    customer = result.get("customer")
    if customer is not None and not (isinstance(customer, str) and customer):
        raise ValueError("customer must be a customer name or None")
    order_type = result.get("order_type")
    allowed_order_types = _resolve_order_types()
    if order_type is not None and order_type not in allowed_order_types:
        raise ValueError(f"order_type must be one of {allowed_order_types} or None")
    min_total = result.get("min_total")
    if min_total is not None and not _is_number(min_total):
        raise ValueError("min_total must be a number or None")

    contact = result.get("contact")
    if contact is not None:
        if not isinstance(contact, dict) or set(contact) - set(RESOLVE_CONTACT_KEYS):
            raise ValueError(f"contact must be a dict with the keys {RESOLVE_CONTACT_KEYS} or None")
        for value in contact.values():
            if value is not None and not isinstance(value, str):
                raise ValueError("contact name and mobile must be strings")
        contact = {key: (contact.get(key) or "").strip()[:140] for key in RESOLVE_CONTACT_KEYS}

    charges = []
    for charge in result.get("charges") or []:
        if not isinstance(charge, dict) or set(charge) != set(RESOLVE_CHARGE_KEYS):
            raise ValueError(f"each charge needs exactly the keys {RESOLVE_CHARGE_KEYS}")
        if not (isinstance(charge["account_head"], str) and charge["account_head"]):
            raise ValueError("charge account_head must be an account name")
        if not _is_number(charge["amount"]):
            raise ValueError("charge amount must be a number")
        if not isinstance(charge["description"], str):
            raise ValueError("charge description must be a string")
        charges.append({**charge, "amount": float(charge["amount"])})

    discounts = []
    for discount in result.get("discounts") or []:
        if not isinstance(discount, dict) or set(discount) != set(RESOLVE_DISCOUNT_KEYS):
            raise ValueError(f"each discount needs exactly the keys {RESOLVE_DISCOUNT_KEYS}")
        if not (isinstance(discount["reservation_id"], str) and discount["reservation_id"]):
            raise ValueError("discount reservation_id must be a reservation id")
        if not isinstance(discount["label"], str):
            raise ValueError("discount label must be a string")
        if not _is_number(discount["amount"]) or discount["amount"] < 0:
            raise ValueError("discount amount must be a number not below zero")
        discounts.append({**discount, "label": discount["label"].strip()[:140], "amount": float(discount["amount"])})

    return {
        "customer": customer,
        "order_type": order_type,
        "charges": charges,
        "min_total": float(min_total) if min_total is not None else None,
        "contact": contact,
        "discounts": discounts,
    }


def _resolve_payload():
    """The customer's request fields for the hook. Read this outside
    `_elevated()`, which empties form_dict."""
    return {
        key: value for key, value in frappe.form_dict.items()
        if key not in RESOLVE_PAYLOAD_EXCLUDED and not key.startswith("_")
    }


def _run_resolve_hook(session, profile, payload, stage):
    """Ask the registered `self_ordering_resolve_order` hook (the last one
    registered wins) about this order. stage is "open" (a web session is being
    opened, `session` is None), "order" (items are being added) or "cancel"
    (the guest asked to cancel their order).

    At stage "cancel" the hook is a veto and nothing more: `payload` carries
    the request's `invoice` (the POS Invoice name) and the order is still
    open and cancellable. Raise a ValidationError (or PermissionError) to
    refuse; its message reaches the customer and the order is left as it is.
    Return None. Anything returned is ignored, so a hook must not create
    records at this stage. The hook runs after the server has checked that the
    order belongs to the session and that no kitchen ticket has started, so
    it never needs to repeat those checks.

    The hook is called as `resolve(session, profile, payload, stage)` where
    `payload` is the request's form_dict without cmd, session, items and
    idempotency_key. It returns None (no opinion) or a dict with the optional
    keys customer, order_type (Take Away or Delivery), charges (a list of
    {account_head, amount, description}), min_total and contact ({name,
    mobile}: the contact details the customer typed, kept on the invoice's
    contact fields only, never on a Customer) and discounts (a list of
    {reservation_id, label, amount}: loyalty rewards reserved for the
    order); any other key is an
    error. A ValidationError or PermissionError it raises reaches the customer
    as it is; any other failure is logged and the customer only sees that
    ordering is unavailable. Returns the checked result, or None."""
    fn = _resolve_hook_fn()
    if not fn:
        return None
    try:
        return _check_resolve_result(fn(session, profile, payload, stage))
    except (frappe.ValidationError, frappe.PermissionError):
        raise
    except Exception:
        _resolve_hook_failed()


def _resolve_hook_failed():
    """Log the exception being handled and tell the customer only that
    ordering is unavailable. The request is rolled back by the throw, which
    would take the log with it, so roll back, log and commit first."""
    frappe.db.rollback()
    frappe.log_error(title="Self ordering resolve hook failed")
    frappe.db.commit()
    _throw("ORDERING_UNAVAILABLE", _("Ordering is currently unavailable"))


EXTRAS_HOOK = "self_ordering_context_extras"
MEMBER_HOOK = "self_ordering_member_lookup"
CLOSE_SESSIONS_ATTEMPTS = 3


def _context_extras(session, profile):
    """Ask the registered `self_ordering_context_extras` hook (the last one
    registered wins) for extra, customer-safe context for a portal (Web)
    session. It is called as `extras(session, profile)` and returns a dict
    (or None for nothing). The dict is JSON-serialised as given into the
    `portal` key of the ordering context. Without a hook nothing is added.
    A failing hook is logged and the customer only sees that ordering is
    unavailable."""
    hooks = frappe.get_hooks(EXTRAS_HOOK)
    if not hooks:
        return None
    try:
        with _elevated():
            extras = frappe.get_attr(hooks[-1])(session, profile)
        if extras is None:
            return None
        if not isinstance(extras, dict):
            raise TypeError("context extras hook must return a dict or None")
        frappe.as_json(extras)
        return extras or None
    except (frappe.ValidationError, frappe.PermissionError):
        raise
    except Exception:
        _resolve_hook_failed()


def _kiosk_extras(source):
    """Member lookup for a kiosk, as declared by an installed app in its hooks.py:

        self_ordering_member_lookup = {"identify": "app.api.identify"}

    Optional keys: `otp_request`, `card_qr_prefix`, `phone_qr_prefix`. The last
    app wins per key. Without `identify` the kiosk shows no member step."""
    if source != "Kiosk":
        return None
    declared = frappe.get_hooks(MEMBER_HOOK) or {}
    member = {key: value[-1] if isinstance(value, list) else value for key, value in declared.items()}
    return {"member": member} if member.get("identify") else None


def _load_tax_template(invoice, charges):
    """Put the rows of the tax template on `invoice` before any charge.

    ERPNext loads the template only while the taxes table is empty, so a charge
    added first would keep the tax off the bill. The branch's template is used,
    else the POS Profile's. A draft that holds nothing but these charges gets
    its missing template rows as well."""
    if not invoice.taxes_and_charges:
        invoice.taxes_and_charges = frappe.db.get_value("POS Profile", invoice.pos_profile, "taxes_and_charges")
    heads = {charge["account_head"] for charge in charges}
    if all(row.charge_type == "Actual" and row.account_head in heads for row in invoice.get("taxes")):
        invoice.set("taxes", [])
        invoice.append_taxes_from_master()


def _apply_charges(invoice, charges):
    """Add each charge to the invoice's taxes as an Actual row, replacing the
    Actual rows of these account heads from an earlier order. Charges of one
    order may share an account, so all old rows go before the first is added."""
    for charge in charges:
        if not frappe.db.exists("Account", charge["account_head"]):
            raise ValueError(f"unknown account {charge['account_head']}")
    _load_tax_template(invoice, charges)
    heads = {charge["account_head"] for charge in charges}
    for row in [r for r in invoice.get("taxes") if r.charge_type == "Actual" and r.account_head in heads]:
        invoice.remove(row)
    for charge in charges:
        invoice.append("taxes", {
            "charge_type": "Actual",
            "account_head": charge["account_head"],
            "description": charge["description"] or charge["account_head"],
            "tax_amount": charge["amount"],
        })


# ---------------------------------------------------------------------------
# Call-site hooks
# ---------------------------------------------------------------------------

# Extension points so table, remote and device features live in their own
# modules (self_ordering_{table,remote,device}.py) instead of this file. A
# module registers a function under the hook `ury_self_ordering_<call site>`
# in hooks.py; every registered function runs, in order, with the arguments
# listed. A hook refuses by raising (use `_throw` for a contract code).
CALL_SITES = {
    "after_open_session": "(session, profile): a session was just opened",
    "before_add_items": "(session, profile, items): before an order is checked and placed",
    "after_add_items": "(session, profile, invoice): the order was saved and sent to the kitchen",
    "join_approved": "(session, profile, invoice) -> truthy to let a first join through",
    "order_status": "(session, result) -> dict of extra keys merged into get_order_status",
}


def run_call_site(name, *args):
    """Run every `ury_self_ordering_<name>` hook and return their results."""
    if name not in CALL_SITES:
        raise ValueError(f"unknown call site {name}")
    return [frappe.get_attr(fn)(*args) for fn in frappe.get_hooks(f"ury_self_ordering_{name}")]


# ---------------------------------------------------------------------------
# First join onto a running table order
# ---------------------------------------------------------------------------

# When `allow_add_to_running_table` is on, a guest whose session is not yet
# on the table's open order can be asked to prove they sit at the table before
# adding to it: the 4-digit table PIN that guests already on the order see, or a
# staff approval. The profile's `table_join_policy` decides: "Open" (default,
# no check), "Table PIN" (table PIN or staff) or "Staff Approval" (staff only).
JOIN_POLICIES = {"Open": [], "Table PIN": ["table_pin", "staff"], "Staff Approval": ["staff"]}
LOCKOUT_SCOPE_TABLE_PIN = "Table PIN"
JOIN_REQUEST_TTL_SECONDS = 15 * 60


def _join_methods(profile):
    return JOIN_POLICIES[profile.table_join_policy or "Open"]


def _running_table_invoice(table):
    """Name of the table's open (draft, unprinted) POS Invoice, or None."""
    with _elevated():
        rows = _invoices_holding_table(table, unprinted_only=True)
    return rows[0].name if rows else None


def table_join_pin(profile_name, invoice_name):
    """The join PIN of a running order: derived from the profile's signing
    secret and the invoice, so nothing is stored and it ends with the order."""
    digest = hmac.new(_get_profile_secret(profile_name).encode(), f"join:{invoice_name}".encode(), hashlib.sha256)
    return f"{int(digest.hexdigest(), 16) % 10000:04d}"


def _join_request_key(session_name):
    return f"ury_join_request:{session_name}"


def _check_table_join(session, profile, invoice_name, table_pin):
    """Refuse a first join onto `invoice_name` unless the guest gives the
    table PIN or staff approved this session. Wrong PINs count against the
    table (URY Lockout), not the caller's IP."""
    from ury.ury.doctype.ury_lockout import ury_lockout

    methods = _join_methods(profile)
    if not methods:
        return
    if frappe.cache.get_value(_join_request_key(session.name)) == "approved":
        return
    if any(run_call_site("join_approved", session, profile, invoice_name)):
        return

    if table_pin and "table_pin" in methods:
        with _elevated():
            until = ury_lockout.locked_until(LOCKOUT_SCOPE_TABLE_PIN, session.table)
        if until:
            frappe.local.response["retry_after"] = cint(time_diff_in_seconds(until, now_datetime()))
            _throw("LOCKED_OUT", _("Too many wrong codes. Please ask staff for help."))
        if hmac.compare_digest(str(table_pin), table_join_pin(profile.name, invoice_name)):
            return
        with _elevated():
            ury_lockout.register_failure(LOCKOUT_SCOPE_TABLE_PIN, session.table)
        # The refusal rolls the request back; keep the failure count.
        frappe.db.commit()
        _throw("TABLE_PIN_INVALID", _("That table code is not right"), frappe.PermissionError)

    if "staff" in methods and frappe.cache.get_value(_join_request_key(session.name)) != "denied":
        frappe.cache.set_value(_join_request_key(session.name), "pending", expires_in_sec=JOIN_REQUEST_TTL_SECONDS)
    frappe.local.response["error_details"] = {"methods": methods, "join_request": session.name}
    _throw("JOIN_APPROVAL_REQUIRED", _("Enter the table code shown to your table, or ask staff to let you join."))


@frappe.whitelist(allow_guest=True)
def get_join_status(session):
    """Guest poll of a pending join: pending, approved, denied or expired."""
    session = _resolve_session(session)
    return {"join_request": session.name, "status": frappe.cache.get_value(_join_request_key(session.name)) or "expired"}


@frappe.whitelist(methods=["POST"])
def approve_join(join_request, approve=1):
    """Staff-only: grant or deny a pending first join (the guest's session)."""
    table = frappe.db.get_value("URY Ordering Session", join_request, "table")
    if not table:
        _throw("NOT_FOUND", _("Join request not found"), frappe.DoesNotExistError)
    if not frappe.has_permission("URY Table", "write", table):
        _throw("FORBIDDEN", _("Not permitted"), frappe.PermissionError)
    key = _join_request_key(join_request)
    if frappe.cache.get_value(key) not in ("pending", "approved", "denied"):
        _throw("NOT_FOUND", _("Join request expired"), frappe.DoesNotExistError)
    status = "approved" if cint(approve) else "denied"
    frappe.cache.set_value(key, status, expires_in_sec=JOIN_REQUEST_TTL_SECONDS)
    if status == "approved":
        from ury.ury.doctype.ury_lockout import ury_lockout
        ury_lockout.clear(LOCKOUT_SCOPE_TABLE_PIN, table)
    return {"join_request": join_request, "status": status}


@frappe.whitelist(methods=["POST"])
def unlock_table_join(table):
    """Staff-only: lift a table PIN lockout."""
    if not frappe.has_permission("URY Table", "write", table):
        _throw("FORBIDDEN", _("Not permitted"), frappe.PermissionError)
    from ury.ury.doctype.ury_lockout import ury_lockout
    ury_lockout.clear(LOCKOUT_SCOPE_TABLE_PIN, table)
    return {"table": table, "unlocked": True}


# ---------------------------------------------------------------------------
# Ordering session lifecycle
# ---------------------------------------------------------------------------

def _open_session(profile, source, table, device=None, order_type=None, service_mode=None):
    """Open a session. The service mode comes from the registry: the one asked
    for, or the first enabled mode for the order type at the source's location
    (TABLE at a table, COUNTER/PICKUP in store, PICKUP/DELIVERY away)."""
    from ury.ury.api import self_ordering_modes as modes

    raw_session_token = frappe.generate_hash(length=SESSION_TOKEN_BYTES_HASH_LEN)
    token_hash = hashlib.sha256(raw_session_token.encode()).hexdigest()
    timeout_minutes = profile.session_idle_timeout_minutes or 30

    order_type = order_type or ("Dine In" if table else "Take Away")
    mode_values = modes.resolve_session_mode(profile, source, service_mode=service_mode, order_type=order_type)
    if mode_values:
        order_type = mode_values["order_type"]
    if order_type not in _enabled_order_types(profile):
        _throw("SM_MODE_DISABLED", _("{0} ordering is not enabled").format(_(order_type)))

    if device:
        from ury.ury.api.self_ordering_device import close_earlier_sessions

        close_earlier_sessions(device)
    if table:
        _check_table_session_cap(profile, table)

    with _elevated():
        session = frappe.get_doc({
            "doctype": "URY Ordering Session",
            "ordering_profile": profile.name,
            "source": source,
            "order_type": order_type,
            "device": device,
            "table": table,
            "token_hash": token_hash,
            "status": "Active",
            "opened_at": now_datetime(),
            "expires_at": add_to_date(now_datetime(), minutes=timeout_minutes),
            "last_activity": now_datetime(),
            **(mode_values or {}),
        })
        session.insert(ignore_permissions=True)
        # Explicit commit rather than relying on Frappe's implicit
        # end-of-request commit. Found live: a client that immediately
        # uses the returned session token in its very next request (the
        # real customer flow -- bootstrap then menu fetch, back-to-back
        # with no human-scale delay) could get "session expired or
        # invalid" because that next request's own transaction didn't yet
        # see this insert. Manual sequential curl calls (with real-world
        # latency between them) never showed this; an atomic
        # bootstrap-then-fetch promise chain in the browser reproduced it
        # reliably. This session is the customer's ONLY handle on their
        # ordering context — every subsequent call depends on it existing
        # the instant it's returned, so it must be durably committed
        # before the response is, not just eventually consistent.
        frappe.db.commit()

    run_call_site("after_open_session", session, profile)
    return raw_session_token, session


def _check_table_session_cap(profile, table):
    """Refuse a new session when `table` already has its cap of live (Active,
    not yet expired) sessions; 0 on the profile means no cap. The URY Table
    row is locked first so two concurrent scans cannot both pass the count;
    the lock is released by the commit in `_open_session`."""
    cap = cint(profile.max_open_sessions_per_table)
    if not cap:
        return
    frappe.db.sql("select name from `tabURY Table` where name = %s for update", table)
    live = frappe.db.count(
        "URY Ordering Session",
        {"table": table, "status": "Active", "expires_at": [">", now_datetime()]},
    )
    if live >= cap:
        frappe.db.rollback()
        _throw("SESSION_FULL", _("Too many devices are ordering at this table. Please ask staff."))


def _close_sessions(filters):
    """Set the ordering sessions matching `filters` to Closed: the Active ones,
    unless `filters` names another status."""
    names = frappe.get_all(
        "URY Ordering Session", filters={"status": "Active", **filters}, pluck="name",
    )
    if names:
        frappe.db.set_value(
            "URY Ordering Session", {"name": ["in", names]}, "status", "Closed", update_modified=True,
        )
    return names


def close_sessions_for_invoice(doc, method=None):
    """POS Invoice on_submit / on_cancel: the order is settled or cancelled,
    so its sessions end, as do order-less sessions on the same table. The
    next scan opens a fresh session on a free table.

    Done in a background job once the bill is saved. Guests write to their
    session at any moment, and a clash on that row inside the cashier's
    transaction would undo the bill. The queue is only touched after the
    commit, so one that is down or full cannot stop the bill either: the
    failure is logged, and a settled order refuses further items anyway."""
    if not self_ordering_in_use():
        return
    job = {
        "invoice": doc.name,
        "table": doc.get("restaurant_table"),
        "opened_before": now_datetime(),
        "keep_session": frappe.flags.ordering_session_kept,
    }

    def queue_job():
        messages = len(frappe.local.message_log)
        try:
            frappe.enqueue("ury.ury.api.self_ordering.close_invoice_sessions", queue="short", **job)
        except Exception:
            del frappe.local.message_log[messages:]  # the bill is saved; nothing for the cashier to do
            frappe.log_error(title="Self ordering: sessions of a bill not closed")
            frappe.db.commit()

    frappe.db.after_commit.add(queue_job)


def close_invoice_sessions(invoice, table=None, opened_before=None, keep_session=None):
    """Job: end the sessions of a settled or cancelled bill. Tried again when a
    guest wrote to one of them at the same moment."""
    for attempt in range(CLOSE_SESSIONS_ATTEMPTS):
        try:
            _close_invoice_sessions(invoice, table, opened_before, keep_session)
            frappe.db.commit()
            return
        except frappe.QueryDeadlockError:
            frappe.db.rollback()
            if attempt == CLOSE_SESSIONS_ATTEMPTS - 1:
                raise


def _close_invoice_sessions(invoice, table, opened_before, keep_session):
    """`keep_session` is the session of a guest who cancelled their own order:
    it stays open so they can order again."""
    others = {"name": ["!=", keep_session]} if keep_session else {}
    _close_sessions({**others, "invoice": invoice})
    if table:
        orderless = {**others, "table": table, "invoice": ["is", "not set"]}
        if opened_before:
            orderless["creation"] = ["<=", opened_before]
        _close_sessions(orderless)
        # A guest who browsed and left: an Expired session may be opened again
        # from the page, and would then order onto the next party's bill.
        _close_sessions({**orderless, "status": "Expired"})


def purge_ordering_sessions():
    """Hourly: expire lapsed Active sessions, then delete Expired/Closed
    sessions without an invoice that are older than their profile's
    `session_retention_days` (0 keeps them)."""
    now = now_datetime()
    frappe.db.set_value(
        "URY Ordering Session",
        {"status": "Active", "expires_at": ["<", now]},
        "status", "Expired", update_modified=True,
    )
    for profile in frappe.get_all(
        "URY Self Ordering Profile", filters={"session_retention_days": [">", 0]},
        fields=["name", "session_retention_days"],
    ):
        frappe.db.delete("URY Ordering Session", {
            "ordering_profile": profile.name,
            "status": ["in", ["Expired", "Closed"]],
            "modified": ["<", add_to_date(now, days=-profile.session_retention_days)],
            "invoice": ["is", "not set"],
        })
    frappe.db.commit()


def _settled(invoice):
    return bool(invoice and cint(frappe.db.get_value("POS Invoice", invoice, "docstatus")))


def _refuse_dead_session(token_hash):
    """`error_code` in the response tells the page the two apart: it may open a
    new session for a guest whose session expired, never for a closed one or
    one whose order is settled."""
    status, invoice = frappe.db.get_value(
        "URY Ordering Session", {"token_hash": token_hash}, ["status", "invoice"],
    ) or (None, None)
    closed = status == "Closed" or _settled(invoice)
    frappe.local.response["error_code"] = "SESSION_CLOSED" if closed else "SESSION_EXPIRED"
    if closed:
        _throw("SESSION_CLOSED", _("This order is closed. Please rescan the QR code."), frappe.PermissionError)
    _throw(
        "SESSION_EXPIRED",
        _("Ordering session expired or invalid. Please rescan the QR code."),
        frappe.PermissionError,
    )


def _lock_session(session_token, invoice=None, then=None):
    """Take a row lock on the Active session for `session_token`
    (SELECT ... FOR UPDATE) so concurrent orders on one session run one after
    the other until the first commits. Returns the locked row's name and
    raises PermissionError when there is no Active session for the token.

    MariaDB fixes a transaction's snapshot at its first plain read, and the
    request may already have read (the site, the user, rate limit settings)
    before it gets here. A request that then waits on the lock would keep
    that old snapshot and miss what the request ahead of it committed (the
    session's invoice). So the transaction is ended first: nothing has been
    written yet, and the next statement, the locking read, starts a fresh
    one.

    The tables are locked before it (see `lock_tables`): the session's and
    those of its order, or of `invoice`. `then(name)` takes the caller's
    further row locks. Rows are locked by name."""
    if not session_token:
        _throw("SESSION_EXPIRED", _("Missing ordering session"), frappe.PermissionError)
    token_hash = hashlib.sha256(session_token.encode()).hexdigest()
    name, table, session_invoice = frappe.db.get_value(
        "URY Ordering Session", {"token_hash": token_hash}, ["name", "table", "invoice"],
    ) or (None, None, None)

    def lock_session():
        rows = name and frappe.db.sql(
            "select name from `tabURY Ordering Session` where name = %s and status = 'Active' for update", name,
        )
        if not rows:
            _refuse_dead_session(token_hash)
        if then:
            then(name)

    # The tables first, as the till takes them: the merged ones, and those of the bill this call may change.
    # Nothing is written yet: the commit only gives the lock wait a fresh snapshot.
    lock_tables([table], invoice or session_invoice, commit=True, then=lock_session)
    return name


def _resolve_session(session_token, read_only=False, extend=True):
    """The session of `session_token`. With `read_only`, a closed session whose
    order is billed or cancelled still resolves until it expires, so the guest
    can keep following that order. Without `extend` the call does not count as
    activity of the guest."""
    if not session_token:
        _throw("SESSION_EXPIRED", _("Missing ordering session"), frappe.PermissionError)

    token_hash = hashlib.sha256(session_token.encode()).hexdigest()
    session_name = frappe.db.get_value(
        "URY Ordering Session",
        {"token_hash": token_hash, "status": "Active"},
        "name",
    )
    if not session_name and read_only:
        closed = frappe.db.get_value(
            "URY Ordering Session",
            {
                "token_hash": token_hash, "status": "Closed",
                "invoice": ["is", "set"], "expires_at": [">=", now_datetime()],
            },
            ["name", "invoice"], as_dict=True,
        )
        if closed:
            bill = frappe.db.get_value("POS Invoice", closed.invoice, ["docstatus", "invoice_printed"], as_dict=True)
            if bill and (bill.docstatus or bill.invoice_printed):
                with _elevated():
                    return frappe.get_doc("URY Ordering Session", closed.name)
    if not session_name:
        _refuse_dead_session(token_hash)

    with _elevated():
        session = frappe.get_doc("URY Ordering Session", session_name)
        now = now_datetime()
        if session.expires_at and session.expires_at < now:
            # Commit before throwing: frappe.throw() rolls the request back,
            # which would undo the flip and leave the session Active.
            session.db_set("status", "Expired", commit=True)
            _refuse_dead_session(token_hash)

        timeout_minutes = frappe.db.get_value(
            "URY Self Ordering Profile", session.ordering_profile, "session_idle_timeout_minutes"
        ) or 30
        # Status polling calls this many times a minute; writing the row each
        # time is wasted work. Slide the window at most once per
        # LAST_ACTIVITY_WRITE_INTERVAL_SECONDS (less for very short timeouts).
        write_interval = min(LAST_ACTIVITY_WRITE_INTERVAL_SECONDS, timeout_minutes * 30)
        due = not session.last_activity or time_diff_in_seconds(now, session.last_activity) >= write_interval
        # A settled order's session is about to be closed by a job: not extended.
        if extend and due and not _settled(session.invoice):
            session.last_activity = now
            session.expires_at = add_to_date(now, minutes=timeout_minutes)
            session.save(ignore_permissions=True)

    return session


# ---------------------------------------------------------------------------
# Bootstrap
# ---------------------------------------------------------------------------

def _use_till_currency(invoice, profile):
    """A new document takes the site's default currency; a bill is in the currency of its POS Profile."""
    invoice.currency = _profile_currency(profile) or invoice.currency


def _profile_currency(profile):
    """Currency the orders of `profile` are billed in."""
    if profile.get("pos_profile"):
        currency = frappe.db.get_value("POS Profile", profile.pos_profile, "currency")
        if currency:
            return currency
    company = frappe.db.get_value("Branch", profile.branch, "company")
    return frappe.db.get_value("Company", company, "default_currency") if company else None


def _ordering_context_response(raw_session_token, source, profile, table, layout, order_type=None, portal=None,
        session=None):
    """Shared response shape for every bootstrap-style entry point
    (get_ordering_context, assign_device_table) — never raw branch/table
    names the client didn't already have a right to see. `portal` is what the
    context extras hook returned for a Web session; it is added as given."""
    response = {
        "session": raw_session_token,
        "source": source,
        "branch": profile.branch,
        # Deprecated alias of "branch" (URY Restaurant removed); kept for one release for old self-order clients.
        "restaurant": profile.branch,
        # Company for the V3-44 availability display check (get_item_availability
        # requires branch+company; see self-order's lib/availability.ts). Derived
        # from profile.branch the same way _resolve_or_create_pos_invoice() already
        # does (see this file's invoice.company fallback), never guessed client-side.
        "company": frappe.db.get_value("Branch", profile.branch, "company"),
        "currency": _profile_currency(profile),
        "table": table,
        "order_type": order_type or ("Dine In" if table else "Take Away"),
        # "Mobile" for QR sessions (no device involved); otherwise the
        # provisioned URY Ordering Device's configured layout (Tablet /
        # Landscape Kiosk / Portrait Kiosk) — the frontend layout shell
        # selector uses this, never a client-guessed value.
        "layout": layout,
        "capabilities": {
            "product_detail_enabled": bool(profile.enable_product_detail_page),
            "show_item_images": bool(profile.show_item_images),
            "show_item_descriptions": bool(profile.show_item_descriptions),
            "item_notes_enabled": bool(profile.enable_item_notes),
            "request_bill_enabled": bool(profile.enable_request_bill) and bool(table),
            "customer_payment_enabled": bool(profile.enable_customer_payment),
            "payment_link_enabled": bool(profile.enable_payment_link),
            "pay_at_counter_enabled": bool(profile.enable_pay_at_counter),
            "add_to_running_table_enabled": bool(profile.allow_add_to_running_table),
            "offline_menu_enabled": bool(profile.get("enable_offline_menu")),
        },
        # Surfaced so the frontend's idle-reset timer (Phase 3) reads the
        # real per-profile value instead of hardcoding one — same field
        # _open_session()/_resolve_session() already use server-side to
        # expire the session itself, so the two can't drift.
        "session_idle_timeout_minutes": profile.session_idle_timeout_minutes or 30,
    }
    if session is not None:
        from ury.ury.api import self_ordering_modes as modes

        if session.get("device"):
            from ury.ury.api.self_ordering_device import device_idle_timeout_seconds

            response["idle_timeout_seconds"] = device_idle_timeout_seconds(session.device)
        response.update(modes.session_mode_context(session))
    if portal:
        response["portal"] = portal
    return response


@frappe.whitelist(allow_guest=True)
def get_ordering_context(token=None, device_id=None, device_credential=None):
    """Entry point for every customer-facing surface. Resolves a QR token
    or a device credential into a fresh ordering session and returns only
    customer-safe channel configuration — never raw branch/table names the
    client didn't already have a right to see."""

    if token:
        return _context_from_link(token)
    if device_id and device_credential:
        return _context_from_device(device_id, device_credential)
    frappe.throw(_("Missing ordering token or device credentials"), frappe.PermissionError)


def _key_on_link_or_device(fn):
    """Put a hash of the first argument (link token or device id) in form_dict
    for rate_limit() to key on. The argument and not the request field: other
    apps call this with their own field names, and guests behind one Wi-Fi
    address would then all share one counter."""
    @functools.wraps(fn)
    def wrapper(opened_with, *args, **kwargs):
        frappe.form_dict["_opened_with"] = hashlib.sha256(str(opened_with).encode()).hexdigest()[:32]
        return fn(opened_with, *args, **kwargs)
    return wrapper


# Counted apart: a device sends no token, so one shared counter would put every
# kiosk and tablet in the restaurant on the same limit.
@_key_on_link_or_device
@rate_limit(key="_opened_with", limit=lambda: _limit("context_open_per_minute"), seconds=RATE_LIMIT_WINDOW_SECONDS)
def _context_from_link(token):
    profile, table, source = _verify_qr_token(token)
    return _open_context(profile, source, table, "Mobile")


@_key_on_link_or_device
@rate_limit(key="_opened_with", limit=lambda: _limit("context_open_per_minute"), seconds=RATE_LIMIT_WINDOW_SECONDS)
def _context_from_device(device_id, device_credential):
    profile, table, source, device_name, layout = _resolve_device(device_id, device_credential)
    return _open_context(profile, source, table, layout, device_name)


def _open_context(profile, source, table, layout, device_name=None):
    raw_session_token, session = _open_session(profile, source, table, device_name)
    return _ordering_context_response(
        raw_session_token, source, profile, table, layout, order_type=session.order_type, session=session,
        portal=_kiosk_extras(source),
    )


def _count_pin_attempt(device_name):
    key = frappe.cache.make_key(f"ury_staff_pin_attempts:{device_name}")
    attempts = frappe.cache.incrby(key, 1)
    # also repairs a counter that lost its expiry, which would never unlock
    if frappe.cache.ttl(key) < 0:
        frappe.cache.expire(key, WRONG_PIN_WINDOW)
    if attempts > WRONG_PIN_LIMIT:
        frappe.throw(
            _("Too many wrong PIN attempts. Please wait a few minutes and try again."),
            frappe.RateLimitExceededError,
        )
    return key


@frappe.whitelist(allow_guest=True)
def assign_device_table(device_id, device_credential, staff_pin, table):
    """Bind a shared/portable tablet (`table_mode = "Selectable"`) to a
    table for the duration of a session. Used by `PortableTabletAssignment`
    when staff hand the tablet to a table — the tablet has no fixed table
    of its own, so a staff member authorizes the binding with a shared PIN
    rather than a full desk login on a customer-facing device.

    MVP note: `staff_pin` is one shared PIN per ordering profile (see
    `URY Self Ordering Profile.staff_pin`), not per-staff-member. A natural
    next iteration would link PINs to individual `Employee` records for
    per-staff attribution/audit — out of scope for this pass.
    """
    profile, existing_table, source, device_name, layout = _resolve_device(device_id, device_credential)

    table_mode = frappe.db.get_value("URY Ordering Device", device_name, "table_mode")
    if table_mode != "Selectable":
        frappe.throw(_("This device is not configured for table selection"), frappe.ValidationError)

    configured_pin = frappe.db.get_value("URY Self Ordering Profile", profile.name, "staff_pin")
    # Only wrong PINs count, so staff moving a tablet are never held up. The
    # attempt is counted first and given back on success, so that guesses sent
    # together cannot all slip under the limit.
    attempts_key = _count_pin_attempt(device_name)
    # Shared-secret equality check, not a password hash — acceptable for
    # this MVP (see class/module docstring conventions elsewhere in this
    # file for the same "don't over-engineer" bar). hmac.compare_digest
    # avoids trivial short-circuit timing leaks at negligible cost.
    if not configured_pin or not hmac.compare_digest(str(configured_pin), str(staff_pin or "")):
        _throw("STAFF_PIN_INVALID", _("Incorrect staff PIN"), frappe.PermissionError)
    frappe.cache.decrby(attempts_key, 1)

    if not frappe.db.exists("URY Table", table):
        frappe.throw(_("Invalid table"), frappe.ValidationError)
    table_branch = frappe.db.get_value("URY Table", table, "branch")
    if table_branch != profile.branch:
        frappe.throw(_("Invalid table"), frappe.ValidationError)

    raw_session_token, session = _open_session(profile, source, table, device_name)

    return _ordering_context_response(
        raw_session_token, source, profile, table, layout, order_type=session.order_type, session=session,
    )


def _web_session_limit():
    return cint(frappe.conf.get("ury_web_session_rate_limit")) or DEFAULT_WEB_SESSION_LIMIT_PER_MINUTE


def _resolve_web_profile(profile_or_branch):
    """The enabled, web-ordering profile named `profile_or_branch` or, when
    no profile has that name, the one for the branch of that name. A branch
    with several such profiles is ambiguous and refused."""
    filters = {"enabled": 1, "enable_web_ordering": 1}
    names = []
    if profile_or_branch:
        names = frappe.get_all(
            "URY Self Ordering Profile", filters={**filters, "name": profile_or_branch}, pluck="name",
        ) or frappe.get_all(
            "URY Self Ordering Profile", filters={**filters, "branch": profile_or_branch}, pluck="name", limit=2,
        )
    if len(names) != 1:
        _throw("SM_MODE_DISABLED", _("Web ordering is not available"))
    name = names[0]
    return frappe.get_doc("URY Self Ordering Profile", name)


@frappe.whitelist(allow_guest=True)
def open_web_session(profile_or_branch, mode):
    """Open an ordering session for a guest on the web, with no QR code or
    device. `mode` is the order type, Take Away or Delivery.

    Only profiles with "Enable Web Ordering" accept it, the order type must be
    enabled on the profile, and calls are rate limited per client IP and
    profile (`ury_web_session_rate_limit` in site config, default 10 a
    minute). The limit is keyed on the profile the target resolves to, so the
    branch name and the profile name of one profile share a counter. Delivery
    is refused unless an app registers a `self_ordering_resolve_order` hook
    (see `_delivery_available`), which is also asked, with stage "open", and
    may refuse the session or set its order type.

    The session is a fresh random token like any other session; the
    profile's QR signing secret is never involved, so a QR link cannot be
    turned into a web link or the other way round."""
    try:
        resolved = _resolve_web_profile(profile_or_branch).name
    except frappe.ValidationError:
        resolved = ""  # counted per IP only; the call below refuses it
    # rate_limit() keys on a form_dict entry; always overwrite it so a client
    # cannot choose its own counter.
    frappe.form_dict["_web_profile"] = resolved
    return _open_web_session(profile_or_branch, mode)


@rate_limit(key="_web_profile", limit=_web_session_limit, seconds=60)
def _open_web_session(profile_or_branch, mode):
    from ury.ury.api import self_ordering_modes as modes

    service_mode = None
    if mode not in WEB_ORDER_TYPES and modes.registry_active():
        # A registry code (PICKUP, DELIVERY, ...): unknown, disabled and
        # unprovable codes are refused below with their SM_* code.
        service_mode = modes.get_mode(mode).code
        mode = modes.service_mode_to_order_type(service_mode)["order_type"]
    if mode not in WEB_ORDER_TYPES:
        if service_mode:
            _throw("SM_LOCATION_UNPROVEN", _("{0} is not available from here").format(service_mode))
        frappe.throw(_("Invalid order type"), frappe.ValidationError)

    profile = _resolve_web_profile(profile_or_branch)
    if mode == "Delivery" and not _delivery_available():
        _throw("SM_MODE_DISABLED", _("Delivery ordering is not available"))

    resolved = _run_resolve_hook(None, profile, _resolve_payload(), "open")
    if resolved and resolved["order_type"] and resolved["order_type"] != mode:
        mode, service_mode = resolved["order_type"], None
    raw_session_token, session = _open_session(profile, "Web", None, order_type=mode, service_mode=service_mode)

    return _ordering_context_response(
        raw_session_token, "Web", profile, None, "Mobile", order_type=session.order_type,
        portal=_context_extras(session, profile), session=session,
    )


# ---------------------------------------------------------------------------
# Menu / product (customer-safe DTOs)
# ---------------------------------------------------------------------------

@frappe.whitelist(allow_guest=True)
def get_customer_menu(session):
    session = _resolve_session(session)
    menu = _session_menu(
        session, frappe.db.get_value("URY Self Ordering Profile", session.ordering_profile, "branch"),
    )

    # resolve_restaurant_menu() already returns a sanitized item list
    # (item/item_name/rate/course/image) — no raw Item doc fields leak here.
    # Items configured as a variant or add-on of another item on this menu are
    # flagged `option_only`: they stay in the list (the cart prices them and
    # add_customer_items checks them against the menu) but are not dishes of
    # their own in the menu grid.
    with _elevated():
        options = _option_item_codes({row.get("item") for row in (menu.get("items") or [])})
    for row in menu.get("items") or []:
        row["option_only"] = 1 if row.get("item") in options else 0
    return menu


def _option_item_codes(menu_codes):
    """Item codes that are a variant ("POS Item Variants") or an add-on
    ("Item Add On") of another item in `menu_codes`."""
    codes = set()
    if not menu_codes:
        return codes
    for child_doctype in ("POS Item Variants", "Item Add On"):
        if not frappe.db.exists("DocType", child_doctype):
            continue
        for row in frappe.get_all(
            child_doctype,
            filters={"parenttype": "Item", "parent": ["in", list(menu_codes)]},
            fields=["parent", "item"],
        ):
            if row.item and row.item != row.parent:
                codes.add(row.item)
    return codes


@frappe.whitelist(allow_guest=True)
def get_web_branches():
    """Branches a guest can order from on the web, for the portal landing page
    (a link with no branch). Only enabled profiles with "Enable Web Ordering"
    are listed, each with the web order types it accepts; Delivery only while
    an app supplies it (see `_delivery_available`). Returns branch names and
    order types only, nothing else of the profile."""
    delivery = _delivery_available()
    branches = {}
    with _elevated():
        for name in frappe.get_all(
            "URY Self Ordering Profile", filters={"enabled": 1, "enable_web_ordering": 1}, pluck="name", order_by="branch asc",
        ):
            profile = frappe.get_doc("URY Self Ordering Profile", name)
            if not profile.branch or profile.branch in branches:
                continue
            modes = [
                t for t in _enabled_order_types(profile)
                if t in WEB_ORDER_TYPES and (t != "Delivery" or delivery)
            ]
            if modes:
                branches[profile.branch] = {"branch": profile.branch, "order_types": modes}
    return list(branches.values())


@frappe.whitelist(allow_guest=True)
def get_customer_availability(session, item_code):
    """Whether a menu item can be ordered now, without internal stock details."""
    session = _resolve_session(session)
    branch = frappe.db.get_value("URY Self Ordering Profile", session.ordering_profile, "branch")
    menus = frappe.get_all("URY Menu", filters={"branch": branch}, pluck="name")
    if not frappe.db.exists("URY Menu Item", {"parent": ["in", menus], "item": item_code}):
        _throw("NOT_FOUND", _("Item not found"), frappe.DoesNotExistError)
    # A disabled Item stays on the menu rows. Return not sellable rather than
    # throwing: the guest app soft-fails a thrown error (item shown as available).
    if frappe.db.get_value("Item", item_code, "disabled"):
        return {"sellable": False, "available_qty": 0, "reason_code": "FG_OUT_OF_STOCK"}

    company = frappe.db.get_value("Branch", branch, "company")
    with _elevated():
        availability = get_item_availability(item_code, branch, company)
    return {key: availability[key] for key in ("sellable", "available_qty", "reason_code")}


@frappe.whitelist(allow_guest=True)
def get_customer_product(session, item_code):
    session = _resolve_session(session)
    profile = frappe.get_doc("URY Self Ordering Profile", session.ordering_profile)

    with _elevated():
        # Resolve the same price list add_customer_items()/price_items_for_invoice()
        # would end up using for this session, so variant/add-on rates aren't
        # null: resolve_restaurant_menu() picks the active menu the same way
        # get_customer_menu() does, then "Price List" is looked up the same
        # way ury_order.py resolves invoice.selling_price_list (a Price List
        # doc linked to that menu via restaurant_menu). No client input
        # involved — same server-side resolution path, just done ahead of an
        # invoice existing yet.
        branch = frappe.db.get_value("URY Self Ordering Profile", session.ordering_profile, "branch")
        menu = _session_menu(session, branch)

        # U12: a guest session must only be able to fetch metadata for an
        # Item that's actually on its active menu -- not any arbitrary Item
        # in the system.
        menu_item_codes = {row.get("item") for row in (menu.get("items") or [])}
        if item_code not in menu_item_codes:
            _throw("NOT_FOUND", _("Item not found"), frappe.DoesNotExistError)

        item = frappe.db.get_value(
            "Item", item_code,
            ["item_code", "item_name", "description", "image"],
            as_dict=True,
        )
        if not item:
            _throw("NOT_FOUND", _("Item not found"), frappe.DoesNotExistError)

        price_list = frappe.db.get_value(
            "Price List", {"restaurant_menu": menu["name"], "enabled": 1}, "name"
        )

        # Both `POS Item Variants` and `Item Add On` are child-table doctypes
        # whose only field is a Link to another Item (the variant/add-on is
        # itself a priced Item) — see ury/ury/doctype/{pos_item_variants,
        # item_add_on}/*.json. Resolve each linked item's own price rather
        # than trusting any client-supplied amount.
        variants = _linked_item_options("POS Item Variants", item_code, price_list, menu_item_codes)
        addons = _linked_item_options("Item Add On", item_code, price_list, menu_item_codes)

    return {
        "item_code": item.item_code,
        "item_name": item.item_name,
        "description": item.description if profile.show_item_descriptions else None,
        "image": item.image if profile.show_item_images else None,
        "variants": variants,
        "addons": addons,
    }


def _linked_item_options(child_doctype, parent_item_code, invoice_price_list, menu_item_codes):
    if not frappe.db.exists("DocType", child_doctype):
        return []

    rows = frappe.get_all(
        child_doctype,
        filters={
            "parenttype": "Item",
            "parent": parent_item_code,
            # add_customer_items() refuses an order with an item that is not on the menu.
            "item": ["in", list(menu_item_codes)],
        },
        fields=["item"],
    )
    rates = get_selling_rates([row.item for row in rows], invoice_price_list)

    options = []
    for row in rows:
        linked = frappe.db.get_value("Item", row.item, ["item_code", "item_name", "image"], as_dict=True)
        if not linked:
            continue
        options.append({
            "item_code": linked.item_code,
            "item_name": linked.item_name,
            "image": linked.image,
            "rate": rates.get(linked.item_code),
        })
    return options


# ---------------------------------------------------------------------------
# Current order / append-only mutation
# ---------------------------------------------------------------------------

def _charges_from_invoice(invoice):
    """The Actual charge rows on `invoice`, as {description, amount}."""
    return [
        {"description": row.description, "amount": row.tax_amount}
        for row in invoice.get("taxes") if row.charge_type == "Actual"
    ]


def _sanitize_invoice_for_customer(invoice, min_total=None, with_charges=False):
    """Customer-safe view of `invoice`. With `with_charges` (the order call)
    it also carries the server-side extras charges and min_total, so a client
    can show them without working them out itself."""
    response = {
        "invoice": invoice.name,
        "table": invoice.restaurant_table,
        "order_type": invoice.order_type,
        # No table-specific bill to hand a pickup customer, so the invoice
        # name itself doubles as their pickup reference — reusing the
        # existing invoice identity rather than minting a new field/value.
        "pickup_code": invoice.name,
        "items": [
            {
                "item_code": row.item_code,
                "item_name": row.item_name,
                "qty": row.qty,
                "comment": row.comment,
                "rate": row.rate,
                "amount": row.amount,
            }
            for row in invoice.items
        ],
        "grand_total": invoice.grand_total,
        "rounded_total": invoice.rounded_total,
        "amount_due": _known_amount_due(invoice),
        "billed": bool(invoice.invoice_printed),
    }
    if with_charges:
        charges = _charges_from_invoice(invoice)
        response["charges"] = charges
        response["charges_total"] = sum(c["amount"] for c in charges)
        response["min_total"] = min_total
    return response


def _wait_for_order_in_progress(session_token):
    """Wait for an order call that holds the session's row lock, and start a
    fresh snapshot so the caller sees what it wrote. Unlike `_lock_session`
    this also serves a session that is closed by now."""
    name = isinstance(session_token, str) and frappe.db.get_value(
        "URY Ordering Session", {"token_hash": hashlib.sha256(session_token.encode()).hexdigest()}, "name",
    )
    if name:
        frappe.db.commit()  # nothing written yet
        frappe.db.sql("select name from `tabURY Ordering Session` where name = %s for update", name)


def _received_with(session, idempotency_key, items):
    if isinstance(items, str):
        items = frappe.parse_json(items)
    last = session.last_idempotency_key or ""
    fingerprint = _idempotency_fingerprint(str(idempotency_key), items)
    if last == fingerprint:
        return "same"
    return "different" if last.split(":")[0] == fingerprint.split(":")[0] else None


def _expired_session(session_token):
    """The session of this token when it has expired, marked so or not yet."""
    session = isinstance(session_token, str) and frappe.db.get_value(
        "URY Ordering Session", {"token_hash": hashlib.sha256(session_token.encode()).hexdigest()},
        ["status", "expires_at", "invoice", "last_idempotency_key"], as_dict=True,
    )
    if not session:
        return None
    lapsed = session.status == "Active" and session.expires_at and session.expires_at < now_datetime()
    return session if lapsed or session.status == "Expired" else None


def _close_abandoned_session(session, close):
    if cint(close) and _close_sessions({"name": session.name}):
        frappe.db.commit()  # before the row lock is released


@frappe.whitelist(allow_guest=True)
def get_customer_order(session, idempotency_key=None, items=None, close_if_missing=0):
    """The guest's running order. A client whose order call got no reply sends
    that call's `idempotency_key` and `items` as well: `received` then says
    whether the key placed an order, with these items ("same") or with others
    ("different"), or None when it did not.

    With `close_if_missing` the client is about to go on in a new session: when
    the key placed no order, this one is closed under the same row lock, so
    that call cannot still place its order here when it arrives late.

    An expired session takes no more orders, but still answers for the key of
    its last one (`session_expired`): the client asks before it sends the same
    cart in a new session."""
    no_order = {"invoice": None, "pickup_code": None, "items": [], "grand_total": 0, "billed": False}
    if idempotency_key:
        _wait_for_order_in_progress(session)
        expired = _expired_session(session)
        if expired:
            order = no_order
            received = _received_with(expired, idempotency_key, items) if expired.invoice else None
            if received:
                with _elevated():
                    invoice = frappe.get_doc("POS Invoice", expired.invoice)
                order = _sanitize_invoice_for_customer(invoice, with_charges=True)
            return {**order, "received": received, "session_expired": True}
    session = _resolve_session(session, read_only=True)
    if not session.invoice:
        order = no_order
        if idempotency_key:
            order["received"] = None
            _close_abandoned_session(session, close_if_missing)
        return order

    with _elevated():
        invoice = frappe.get_doc("POS Invoice", session.invoice)

    order = _sanitize_invoice_for_customer(invoice, with_charges=bool(idempotency_key))
    if idempotency_key:
        order["received"] = _received_with(session, idempotency_key, items)
        if not order["received"]:
            _close_abandoned_session(session, close_if_missing)
    if session.status == "Active" and session.table and invoice.docstatus == 0 and not invoice.invoice_printed:
        # Guests already on the order share the code that lets the next
        # guest at the table join it.
        order["join_pin"] = table_join_pin(session.ordering_profile, invoice.name)
    return order


def _order_failed(title, message):
    """Log the exception being handled and tell the customer only `message`,
    never the cause. The throw rolls the request back, which would take the
    log with it, so roll back, log and commit first."""
    frappe.db.rollback()
    frappe.log_error(title=title)
    frappe.db.commit()
    frappe.throw(message, frappe.ValidationError)


def _whole_qty(value):
    """The quantity as an int when it is a whole number from 1 to
    MAX_QTY_PER_ITEM (an int, a whole float or a digit string), else None."""
    if isinstance(value, bool):
        return None
    if isinstance(value, str):
        value = value.strip()
        if not value.isdigit():
            return None
        value = int(value)
    elif isinstance(value, float):
        if not value.is_integer():
            return None
        value = int(value)
    if not isinstance(value, int) or not 1 <= value <= MAX_QTY_PER_ITEM:
        return None
    return value


def _max_lines(profile):
    return cint(profile.get("max_lines_per_order")) or DEFAULT_MAX_LINES_PER_ORDER


def _check_open_web_orders(profile, session):
    """A Web session about to place its first order is refused while the
    profile already has its cap of open (draft) Web invoices, so anonymous
    sessions cannot fill the till with drafts."""
    if session.invoice or session.source != "Web":
        return
    cap = cint(profile.get("max_open_web_orders")) or DEFAULT_MAX_OPEN_WEB_ORDERS
    open_orders = frappe.db.count("POS Invoice", {
        "docstatus": 0, "custom_order_source": "Web", "pos_profile": profile.pos_profile,
    })
    if open_orders >= cap:
        _throw(
            "BRANCH_BUSY",
            _("We are receiving a lot of online orders right now. Please try again in a few minutes, or order at the counter."),
        )


def _allowed_options(child_doctype, item_code):
    """Item codes configured on `item_code` in the child table `child_doctype`."""
    if not frappe.db.exists("DocType", child_doctype):
        return []
    return [
        row.item for row in frappe.get_all(
            child_doctype, filters={"parenttype": "Item", "parent": item_code}, fields=["item"],
        ) if row.item
    ]


def _line_options(raw, item_code, menu_names):
    """Validated (variant, add-ons) of one order line, as item codes.

    The selection is ids only. A variant must be one of the item's variants and
    an add-on one of its add-ons, each present on the session's menu. At most
    one variant; each add-on at most once, and no more add-ons than the item
    offers. Any client price field is never read."""
    variant = raw.get("variant") or None
    addons = raw.get("addons") or []
    if variant is None and not addons:
        return None, []

    if variant is not None:
        if not isinstance(variant, str) or variant not in _allowed_options("POS Item Variants", item_code):
            _throw("OPTION_INVALID", _("Variant {0} is not available for item {1}").format(variant, item_code))
        if variant not in menu_names:
            _throw("ITEM_UNAVAILABLE", _("Item {0} is not available on this menu").format(variant))

    if not isinstance(addons, list) or any(not isinstance(a, str) for a in addons):
        frappe.throw(_("Invalid add-ons for item {0}").format(item_code), frappe.ValidationError)
    allowed = _allowed_options("Item Add On", item_code)
    if len(set(addons)) != len(addons) or len(addons) > len(allowed):
        frappe.throw(_("Invalid add-ons for item {0}").format(item_code), frappe.ValidationError)
    for addon in addons:
        if addon not in allowed:
            _throw("OPTION_INVALID", _("Add-on {0} is not available for item {1}").format(addon, item_code))
        if addon not in menu_names:
            _throw("ITEM_UNAVAILABLE", _("Item {0} is not available on this menu").format(addon))
    return variant, addons


def _order_limit():
    return cint(frappe.conf.get("ury_self_order_rate_limit")) or DEFAULT_ORDER_LIMIT_PER_MINUTE


def _key_on_session_hash(fn):
    """Put a hash of the session token in form_dict for rate_limit() to key
    on, so the raw token never ends up in a cache key. Always overwritten, so
    a client cannot choose its own counter."""
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        token = kwargs.get("session") or (args[0] if args else None) or frappe.form_dict.get("session")
        frappe.form_dict["_session_hash"] = (
            hashlib.sha256(token.encode()).hexdigest()[:32] if isinstance(token, str) and token else ""
        )
        return fn(*args, **kwargs)
    return wrapper


def _idempotency_fingerprint(key, items):
    """`<sha256 of key>:<sha256 of key and the canonical items>`: the first
    half says which key was used, the second which order it was used for. The
    order of the lines does not matter: the same cart may list them differently."""
    if isinstance(items, list):
        items = sorted(items, key=lambda row: json.dumps(row, sort_keys=True, default=str))
    canonical = json.dumps(items, sort_keys=True, separators=(",", ":"), default=str)
    return (
        f"{hashlib.sha256(key.encode()).hexdigest()}:"
        f"{hashlib.sha256((key + chr(0) + canonical).encode()).hexdigest()}"
    )


@frappe.whitelist(allow_guest=True)
@_key_on_session_hash
@rate_limit(key="_session_hash", limit=_order_limit, seconds=60)
@plain_when_busy
def add_customer_items(session, items, idempotency_key=None, table_pin=None):
    """Place or extend the guest's order (see `_add_customer_items`), one send
    per table at a time, staff sends included."""
    with _order_lock(session):
        return _add_customer_items(session, items, idempotency_key=idempotency_key, table_pin=table_pin)


@contextmanager
def _order_lock(session_token):
    """Hold the lock staff sends (`sync_order`) take for the session's table,
    or for its running order without a table, and commit before releasing it.

    The session's row lock only orders calls of one session. Without this lock
    a guest and staff, or two guests, could both find the table free and each
    create an invoice. A first order without a table has nothing to share."""
    row = None
    if session_token and isinstance(session_token, str):
        row = frappe.db.get_value(
            "URY Ordering Session",
            {"token_hash": hashlib.sha256(session_token.encode()).hexdigest(), "status": "Active"},
            ["table", "invoice"], as_dict=True,
        )
    if not row or not (row.table or row.invoice):
        yield
        return
    with _serialized_order_sync(_sync_order_lock_name(row.table, row.invoice, None)):
        yield
        # Publish the invoice before the lock is released so the next send sees it.
        if not frappe.flags.in_test:
            frappe.db.commit()


def _add_customer_items(session, items, idempotency_key=None, table_pin=None):
    """Append-only customer order mutation. `items` is a list of
    {"item": <item_code>, "qty": <number>, "comment": <optional str>} —
    same shape sync_order()/price_items_for_invoice() already expect. A row may
    also carry `variant` (an item code from the item's variants) and `addons`
    (item codes from its add-ons), ids only: the variant replaces the item on
    the invoice line and each add-on becomes its own line with the row's
    quantity, as the staff POS does. Both are checked against the item and the
    menu and priced from the price list; any client price is ignored.

    Calls on one session run one at a time (row lock on the session), so a
    double tap cannot create two invoices. A client may also send an
    `idempotency_key` (at most 140 characters, longer ones are refused).
    Only the last key of a session is remembered, together with a hash of the
    items it was sent with: repeating that key with the same items returns
    the order again without adding items, repeating it with different items
    is refused, and a key older than the last one is treated as new.

    Calls are rate limited per client IP and session
    (`ury_self_order_rate_limit` in site config, default 30 a minute, on by
    default). The client IP is `frappe.local.request_ip`, which behind a
    proxy is the proxy's address unless the proxy passes X-Forwarded-For
    through, in which case all customers behind one proxy share one limit.

    The response is the customer view of the invoice plus `charges`
    ([{description, amount}], the invoice's Actual charges, e.g. a delivery
    fee), `charges_total` and `min_total` (what the resolve hook asked for on
    this call, else None), all worked out server-side.

    Never trusts client-supplied price/tax/discount/warehouse/cost-center —
    price_items_for_invoice() re-derives price server-side from Item Price,
    exactly as it does for staff orders.
    """
    _lock_session(session)
    session = _resolve_session(session)
    profile = frappe.get_doc("URY Self Ordering Profile", session.ordering_profile)

    idempotency_key = idempotency_key or None
    if idempotency_key is not None and (
        not isinstance(idempotency_key, str) or len(idempotency_key) > MAX_IDEMPOTENCY_KEY_LEN
    ):
        frappe.throw(_("Invalid idempotency key"), frappe.ValidationError)

    if isinstance(items, str):
        try:
            items = json.loads(items)
        except ValueError:
            frappe.throw(_("No items provided"), frappe.ValidationError)

    fingerprint = None
    if idempotency_key:
        fingerprint = _idempotency_fingerprint(idempotency_key, items)
        last = session.last_idempotency_key or ""
        if session.invoice and last.split(":")[0] == fingerprint.split(":")[0]:
            if last != fingerprint:
                frappe.throw(_("This idempotency key was already used for a different order"), frappe.ValidationError)
            with _elevated():
                # The minimum is not stored with the order, so a repeat does
                # not report it.
                return _sanitize_invoice_for_customer(
                    frappe.get_doc("POS Invoice", session.invoice), with_charges=True,
                )

    if session.invoice and cint(frappe.db.get_value("POS Invoice", session.invoice, "docstatus")):
        # Settled a moment ago; the job that closes the session has not run yet.
        _throw("SESSION_CLOSED", _("This order is closed. Please rescan the QR code."), frappe.PermissionError)
    if not profile.enabled:
        _throw("ORDERING_UNAVAILABLE", _("Ordering is currently unavailable"))
    if session.invoice and not profile.allow_add_to_running_table:
        frappe.throw(_("Adding further items to this order is not allowed"), frappe.ValidationError)

    # session.invoice is only set after THIS session has placed an order —
    # it's None on a session's very first call even when the table already
    # has an open invoice from staff (POS/Captain) or an earlier customer
    # session. Without this check, allow_add_to_running_table=False could
    # be silently bypassed by a customer's first request attaching to (and
    # mutating pos_profile/order_source on) an order they didn't start.
    if session.table and not session.invoice:
        existing_invoice = _running_table_invoice(session.table)
        if existing_invoice and not profile.allow_add_to_running_table:
            frappe.throw(
                _("This table already has an order in progress. Please ask staff for assistance."),
                frappe.ValidationError,
            )
        if existing_invoice:
            _check_table_join(session, profile, existing_invoice, table_pin)

    # The items are checked before the resolve hook runs: a hook may create
    # records (a Customer), which an empty or invalid order must not leave behind.
    if not items or not isinstance(items, list):
        frappe.throw(_("No items provided"), frappe.ValidationError)
    if len(items) > MAX_ITEMS_PER_REQUEST:
        frappe.throw(_("Too many items in a single request"), frappe.ValidationError)

    run_call_site("before_add_items", session, profile, items)

    shown_menu = _session_menu(session, profile.branch)
    menu_names = {m.get("item") for m in shown_menu["items"]}

    clean_items = []
    for raw in items:
        if not isinstance(raw, dict):
            frappe.throw(_("No items provided"), frappe.ValidationError)
        if CLIENT_PRICE_FIELDS.intersection(raw):
            _throw("PRICE_FIELD_REJECTED", _("Prices are set by the restaurant; remove {0} from the order line").format(
                ", ".join(sorted(CLIENT_PRICE_FIELDS.intersection(raw)))))
        item_code = raw.get("item")
        comment = (raw.get("comment") or "")[:MAX_COMMENT_LEN]

        if not item_code or item_code not in menu_names:
            _throw("ITEM_UNAVAILABLE", _("Item {0} is not available on this menu").format(item_code))
        qty = _whole_qty(raw.get("qty"))
        if qty is None:
            frappe.throw(
                _("Invalid quantity for item {0}: use a whole number from 1 to {1}").format(item_code, MAX_QTY_PER_ITEM),
                frappe.ValidationError,
            )

        # Variant and add-ons arrive as item codes only. They become lines the
        # same way the staff POS sends them: the variant replaces the item, and
        # each add-on is its own line with the same quantity. Prices come from
        # the price list like any other line; nothing price-like is read here.
        variant, addons = _line_options(raw, item_code, menu_names)
        clean_items.append({"item": variant or item_code, "item_name": variant or item_code, "qty": qty, "comment": comment})
        for addon in addons:
            clean_items.append({"item": addon, "item_name": addon, "qty": qty, "comment": ""})

    if len(clean_items) > _max_lines(profile):
        frappe.throw(_("Too many items in one order"), frappe.ValidationError)
    _check_open_web_orders(profile, session)

    payload = _resolve_payload()
    with _elevated():
        resolved = _run_resolve_hook(session, profile, payload, "order") or {
            "customer": None, "order_type": None, "charges": [], "min_total": None, "contact": None,
        }

    order_type = _session_order_type(session)
    if resolved["order_type"]:
        if session.table:
            frappe.throw(_("The order type of a table order cannot be changed"), frappe.ValidationError)
        order_type = resolved["order_type"]
    by_type = order_type_menus_on(profile.branch)
    if by_type and order_type != _session_order_type(session) and get_branch_menu(
        profile.branch, order_type=order_type, cashier=True
    ) != shown_menu["name"]:
        # The guest saw the prices of the session's order type.
        _throw("PRICE_CHANGED", _("{0} has its own menu and prices. Please choose {0} and check your order again.").format(_(order_type)))
    # The profile may have changed since the session opened.
    if order_type not in _enabled_order_types(profile):
        _throw("SM_MODE_DISABLED", _("{0} ordering is not enabled").format(_(order_type)))
    if order_type == "Delivery" and not _delivery_available():
        _throw("SM_MODE_DISABLED", _("Delivery ordering is not available"))
    from ury.ury.api import self_ordering_modes as modes

    modes.check_session_mode(profile, session)

    with _elevated():
        _ensure_admin_branch_mapping(profile.branch)

        invoice, invoice_name = _resolve_or_create_pos_invoice(
            table=session.table, invoiceNo=session.invoice, order_type=order_type, is_payment=None,
            check_permission=False, override_branch=profile.branch,
        )

        # _resolve_or_create_pos_invoice() never sets restaurant_table on a
        # brand-new invoice — sync_order() does that itself after the call
        # (its own caller-side responsibility, same pattern here). Missing
        # this meant the SECOND add_customer_items() call for the same
        # table couldn't find the first call's invoice by name at all:
        # _resolve_or_create_pos_invoice's table-path query AND-combines an
        # exact `name` match with an OR-group requiring restaurant_table (or
        # custom_merged_tables) to equal the table — with restaurant_table
        # still null, that OR-group is false and the whole query returns
        # nothing, so a second invoice got created instead of the running
        # order being updated. Confirmed live: two separate invoices for
        # the same table/session instead of one.
        if session.table and not invoice.restaurant_table:
            invoice.restaurant_table = session.table

        # Same gap for order_type on the pickup (no-table) path:
        # _resolve_or_create_pos_invoice() only derives order_type from the
        # table's is_take_away flag in the table branch — the non-table
        # branch leaves it untouched, expecting the caller to set it
        # (sync_order() does `if order_type: invoice.order_type =
        # order_type` itself). Confirmed live: a pickup order's invoice had
        # an empty order_type instead of "Take Away" before this. A Web
        # session's Delivery type is carried the same way.
        if not session.table:
            invoice.order_type = order_type
        from ury.ury.api import self_ordering_modes as modes

        modes.stamp_invoice(invoice, session)

        if not invoice.customer and resolved["customer"]:
            try:
                if not frappe.db.exists("Customer", resolved["customer"]):
                    raise ValueError(f"unknown customer {resolved['customer']}")
            except ValueError:
                _resolve_hook_failed()
            invoice.customer = resolved["customer"]
        if not invoice.customer:
            if not profile.default_customer:
                frappe.throw(_("Self ordering profile has no default customer configured"), frappe.ValidationError)
            invoice.customer = profile.default_customer

        if resolved["contact"]:
            invoice.contact_display = resolved["contact"]["name"] or invoice.contact_display
            invoice.contact_mobile = resolved["contact"]["mobile"] or invoice.contact_mobile

        if len(invoice.items) + len(clean_items) > _max_lines(profile):
            frappe.throw(_("Too many items in one order"), frappe.ValidationError)

        invoice.pos_profile = profile.pos_profile
        _use_till_currency(invoice, profile)
        invoice.custom_order_source = session.source
        invoice.custom_ordering_session = session.name
        if session.device:
            invoice.custom_ordering_device = session.device

        # Aggregated by item_code, same as current_items_for_kot below (built
        # after the append). This symmetry matters: add_customer_items()
        # always appends a NEW row rather than merging into an existing
        # same-item_code row (simpler, safer for concurrent requests), so a
        # table's invoice routinely ends up with multiple separate rows for
        # the same item_code after a few rounds of ordering. kot_execute's
        # compare_two_array() does an exact-match-then-delta comparison
        # assuming ONE row per item_code on each side — if `previous_items`
        # were left as raw per-row entries while `current_items` was
        # aggregated (as an earlier version of this function had it), a
        # repeat item_code's several qty=1 previous rows would never
        # exact-match the aggregated current total, and
        # compare_two_array's delta loop overwrites (not accumulates)
        # across multiple matching previous rows -- producing a bogus
        # cancellation KOT for an item nobody cancelled. Confirmed live via
        # a real second-order-on-a-multi-round-invoice test.
        past_qty_by_item = {}
        past_name_by_item = {}
        for row in invoice.items:
            past_qty_by_item[row.item_code] = past_qty_by_item.get(row.item_code, 0) + row.qty
            past_name_by_item[row.item_code] = row.item_name
        past_item = [
            {"item_code": code, "item_name": past_name_by_item[code], "qty": past_qty_by_item[code], "comments": ""}
            for code in past_qty_by_item
        ]

        # Mirror sync_order()'s reservation gate (ury_order.py ~L1644) so a
        # self-order cannot silently save/KOT an item whose production
        # config is PLAN_EXHAUSTED / FG_OUT_OF_STOCK / NOT_PRODUCED /
        # DEPARTMENT_DISABLED. `clean_items` already carries the same
        # {"item": ..., "qty": ...} shape sync_order() passes as
        # accepted_items, and `past_item` the same {"item_code": ...}
        # shape it passes as previous_items, so this call reuses the exact
        # same reconciliation/pre-flight path staff POS orders go through.
        # reconcile_order_reservations() raises a clean frappe.throw(...,
        # frappe.ValidationError) naming the item and reason on rejection
        # (see _check_line_availability / the rejections block in
        # ury_order_reservation_service.py) -- no raw traceback reaches the
        # customer, consistent with this module's other ValidationError
        # throws.
        _self_order_company = invoice.company or frappe.db.get_value("Branch", invoice.branch, "company")
        if get_branch_stock_policy(branch=invoice.branch, company=_self_order_company).reservation_control_enabled:
            reconcile_order_reservations(
                order_ref=_ensure_invoice_reservation_ref(invoice),
                previous_items=past_item,
                accepted_items=clean_items,
                branch=invoice.branch,
                company=_self_order_company,
                actor=frappe.session.user,
            )
        elif _self_order_company:
            # The guest app checks sellable before sending, but that check can
            # be bypassed or stale, so the server enforces it here as well.
            # An item without production setup (CONFIGURATION_ERROR) is not refused:
            # staff orders take it too, and the guest app treats it as unknown.
            for item_code in {row["item"] for row in clean_items}:
                availability = get_item_availability(item_code, invoice.branch, _self_order_company)
                if not availability["sellable"] and availability.get("reason_code") != "CONFIGURATION_ERROR":
                    names = {row.get("item"): row.get("item_name") for row in shown_menu["items"]}
                    _throw(
                        "ITEM_UNAVAILABLE",
                        _("{0} is not available right now").format(names.get(item_code) or item_code),
                    )

        # The menu the guest was shown; not just any menu of the branch.
        menu = shown_menu["name"]
        priced_items = price_items_for_invoice(
            clean_items, invoice.selling_price_list, profile.pos_profile, invoice.branch, menu,
        )
        for item_dict in priced_items:
            invoice.append("items", item_dict)

        # Charges go on the invoice only, never on the KOT (built from items).
        try:
            _apply_charges(invoice, resolved["charges"])
        except ValueError:
            _resolve_hook_failed()
        if resolved["min_total"] is not None:
            invoice.calculate_taxes_and_totals()
            # `total` is what the menu prices add up to; `net_total` leaves out
            # tax that those prices include.
            if flt(invoice.total) < resolved["min_total"]:
                frappe.throw(
                    _("The minimum order total is {0}").format(resolved["min_total"]),
                    frappe.ValidationError,
                )

        if invoice.invoice_created == 0:
            posprofile = frappe.get_doc("POS Profile", profile.pos_profile)
            default_mode = posprofile.payments[0].mode_of_payment if posprofile.payments else None
            if not default_mode:
                frappe.throw(_("POS Profile has no mode of payment configured"), frappe.ValidationError)
            # Only a placeholder: nothing is paid yet, so an amount here would
            # make the bill look paid and block closing one paid online.
            invoice.append("payments", dict(mode_of_payment=default_mode, amount=0))
            invoice.invoice_created = 1

        try:
            invoice.save(ignore_permissions=True)
        except (frappe.ValidationError, frappe.PermissionError):
            raise
        except Exception:
            _order_failed("Self-order placement failed", _("We could not place your order. Please try again or ask our team for help."))

        if not session.invoice or idempotency_key:
            session.invoice = invoice.name
            if fingerprint:
                session.last_idempotency_key = fingerprint
            session.save(ignore_permissions=True)

        if invoice.invoice_printed == 0 and invoice.restaurant_table:
            frappe.db.set_value(
                "URY Table", invoice.restaurant_table,
                {"occupied": 1, "latest_invoice_time": invoice.creation},
            )
            publish_table_occupancy_update(invoice.restaurant_table)

        try:
            # kot_execute()'s diff (compare_two_array) expects `current_items`
            # to be the COMPLETE desired per-item-code quantity state, one
            # row per item_code — not just the newly-added rows. Passing
            # clean_items alone here made every pre-existing item look
            # "removed" (present in previous_items, absent from current),
            # generating spurious cancellation KOTs for food nobody
            # cancelled. Aggregate invoice.items (which now includes both
            # the untouched old rows and the just-appended new ones) by
            # item_code to build the correct current-state view.
            qty_by_item = {}
            name_by_item = {}
            for row in invoice.items:
                qty_by_item[row.item_code] = qty_by_item.get(row.item_code, 0) + row.qty
                name_by_item[row.item_code] = row.item_name
            current_items_for_kot = [
                {"item_code": code, "item_name": name_by_item[code], "qty": qty_by_item[code], "comments": ""}
                for code in qty_by_item
            ]
            kot_execute(invoice.name, invoice.customer, invoice.restaurant_table, current_items_for_kot, past_item, None)
        except (frappe.ValidationError, frappe.PermissionError):
            raise
        except Exception:
            # Same class of bug as sa-post-373-review-fixes Blocker 2 in
            # sync_order(): swallowing this exception let a QR self-order be
            # fully accepted (invoice saved, customer sees confirmation)
            # while the kitchen silently never received one or more items.
            # Log for diagnostics, then re-raise so the whole confirm
            # request -- including the invoice.save() above -- rolls back.
            _order_failed("KOT Error", _("We could not send your order to the kitchen. Please try again or ask our team for help."))

    run_call_site("after_add_items", session, profile, invoice)
    return _sanitize_invoice_for_customer(invoice, min_total=resolved["min_total"], with_charges=True)


# ---------------------------------------------------------------------------
# Cancel
# ---------------------------------------------------------------------------

# A KOT is waiting in the kitchen while its order_status is this value; every
# other status means the kitchen has taken it up.
KOT_NOT_STARTED = "Ready For Prepare"
# A ticket held by the pay-before-fire gate (fire_gate.HELD_STATUS) has not reached the kitchen either.
KOT_UNSTARTED = (KOT_NOT_STARTED, "Awaiting Payment")
EXECUTION_NOT_STARTED = "QUEUED"
KOT_EXECUTION_DOCTYPES = ("URY KOT Execution", "URY KOT Item Execution")
CANCEL_REASON = "Cancelled by the guest"


def _cancel_limit():
    return cint(frappe.conf.get("ury_self_order_cancel_rate_limit")) or DEFAULT_CANCEL_LIMIT_PER_MINUTE


def _is_guest_order(session_token, invoice_name):
    """True when the invoice is an order of this session."""
    return bool(frappe.db.sql(
        "select 1 from `tabPOS Invoice` invoice "
        "join `tabURY Ordering Session` session on session.name = invoice.custom_ordering_session "
        "where invoice.name = %s and session.token_hash = %s",
        (invoice_name, hashlib.sha256(session_token.encode()).hexdigest()),
    ))


def _guest_ticket_rows(session_token, invoice_name):
    """[(doctype, name)] of the kitchen tickets of the invoice and their
    execution rows; empty when the invoice is not an order of this session."""
    kots = frappe.db.sql(
        "select kot.name from `tabURY KOT` kot "
        "join `tabPOS Invoice` invoice on invoice.name = kot.invoice "
        "join `tabURY Ordering Session` session on session.name = invoice.custom_ordering_session "
        "where kot.invoice = %s and kot.docstatus = 1 and kot.type in ('New Order', 'Order Modified') "
        "and session.token_hash = %s order by kot.name",
        (invoice_name, hashlib.sha256(session_token.encode()).hexdigest()), pluck=True,
    )
    rows = [("URY KOT", name) for name in kots]
    for doctype in KOT_EXECUTION_DOCTYPES if kots else ():
        names = frappe.get_all(doctype, filters={"kot": ["in", kots]}, pluck="name", order_by="name")
        rows += [(doctype, name) for name in names]
    return rows


def _lock_session_and_tickets(session_token, invoice_name):
    """Lock the tables, the session, the invoice and its tickets, in that order, waiting for a kitchen
    action in progress on one of them. A kitchen action that comes later waits
    until this request has finished, and then finds the tickets cancelled.

    The locks come before the transaction's first plain read. That read fixes
    its snapshot, and MariaDB refuses (error 1020) to lock a row that changed
    after the snapshot. Every later read here sees what the kitchen committed.
    Rows are locked one by one by name: `invoice` and `kot` have no index, so a
    locking search on them would lock the tickets of every order."""
    invoice, rows = None, []
    if session_token and isinstance(session_token, str) and invoice_name and isinstance(invoice_name, str):
        if _is_guest_order(session_token, invoice_name):
            invoice = invoice_name
            # Billing and the staff release lock the invoice before its tickets too.
            rows = [("POS Invoice", invoice), *_guest_ticket_rows(session_token, invoice)]

    def lock_rows(_session):
        for doctype, name in rows:
            frappe.db.sql(f"select name from `tab{doctype}` where name = %s for update", name)

    # ends the transaction of the reads above
    _lock_session(session_token, invoice=invoice, then=lock_rows)


def _lock_session_and_invoice(session_token, or_table_bill=False):
    """Lock the session and its invoice, in that order, before the first plain
    read, so a call that waited sees what the one ahead of it committed. Guests
    at one table have their own sessions but share the invoice. With
    `or_table_bill` a session without an order locks the open bill of its table."""
    table_bills = []
    if or_table_bill and session_token:
        table = frappe.db.get_value(
            "URY Ordering Session", {"token_hash": hashlib.sha256(session_token.encode()).hexdigest()}, "table",
        )
        table_bills = sorted(row.name for row in _invoices_holding_table(table))

    def lock_bills(name):
        invoice = frappe.db.sql("select invoice from `tabURY Ordering Session` where name = %s for update", name)[0][0]
        for bill in [invoice] if invoice else table_bills:
            lock_bill(bill)

    _lock_session(session_token, then=lock_bills)  # ends the transaction of the reads above


def _kitchen_started(invoice_name):
    """True when the kitchen has started, printed or served any ticket of the
    invoice."""
    kots = frappe.get_all(
        "URY KOT",
        filters={"invoice": invoice_name, "docstatus": 1, "type": ["in", ["New Order", "Order Modified"]]},
        fields=["name", "order_status"],
    )
    if any(kot.order_status not in KOT_UNSTARTED for kot in kots):
        return True
    names = [kot.name for kot in kots]
    return bool(names) and any(
        frappe.db.exists(doctype, {"kot": ["in", names], "state": ["!=", EXECUTION_NOT_STARTED]})
        for doctype in KOT_EXECUTION_DOCTYPES
    )


@frappe.whitelist(allow_guest=True)
@_key_on_session_hash
@rate_limit(key="_session_hash", limit=_cancel_limit, seconds=60)
@plain_when_busy
def cancel_customer_order(session, invoice):
    """Cancel the guest's own order, while the kitchen has not touched it.

    `invoice` must be an order placed by this session. It is refused once the
    bill is printed or the invoice is submitted, and once any kitchen ticket
    of it has been started, made ready, served or printed; a cancel that races
    the kitchen's first action on a ticket takes the ticket's row lock first
    or finds it started, never both. The cancellation is the staff one
    (`cancel_order`): the kitchen gets a cancellation ticket, the table is
    freed, stock reservations are released and the draft is cancelled with its
    reason. A comment on the invoice records who asked and when.

    Repeating the call for an invoice this session already cancelled returns
    the same answer. Calls are rate limited per client IP and session
    (`ury_self_order_cancel_rate_limit`, default 5 a minute). A registered
    `self_ordering_resolve_order` hook is asked at stage "cancel" first and
    can refuse (see `_run_resolve_hook`).

    Returns {"invoice", "cancelled": True, "already_cancelled": bool}. The
    session is left Active with no order, so the guest can order again."""
    _lock_session_and_tickets(session, invoice)
    session = _resolve_session(session)
    profile = frappe.get_doc("URY Self Ordering Profile", session.ordering_profile)
    if not isinstance(invoice, str) or not invoice:
        frappe.throw(_("Missing order"), frappe.ValidationError)
    payload = _resolve_payload()

    with _elevated():
        row = frappe.db.get_value(
            "POS Invoice", invoice,
            ["docstatus", "invoice_printed", "custom_ordering_session"], as_dict=True,
        )
        # Not found and not yours look the same, so names cannot be probed.
        if not row or row.custom_ordering_session != session.name:
            frappe.throw(_("This order does not belong to your session"), frappe.PermissionError)
        if row.docstatus == 2:
            return {"invoice": invoice, "cancelled": True, "already_cancelled": True}
        if row.docstatus != 0 or row.invoice_printed:
            frappe.throw(_("This order has been billed and can no longer be cancelled here"), frappe.ValidationError)
        if _kitchen_started(invoice):
            frappe.throw(
                _("The kitchen has already started on this order. Please ask our team for help."),
                frappe.ValidationError,
            )

        payload["invoice"] = invoice
        _run_resolve_hook(session, profile, payload, "cancel")

        frappe.get_doc("POS Invoice", invoice).add_comment(
            "Comment", _("Cancelled by the guest from ordering session {0}.").format(session.name),
        )
        frappe.flags.ordering_session_kept = session.name
        try:
            cancel_order(invoice, CANCEL_REASON)
        except (frappe.ValidationError, frappe.PermissionError, frappe.QueryDeadlockError, frappe.QueryTimeoutError):
            raise
        except Exception:
            _order_failed("Self-order cancel failed", _("We could not cancel your order. Please ask our team for help."))
        finally:
            frappe.flags.ordering_session_kept = None

        if session.invoice == invoice:
            frappe.db.set_value("URY Ordering Session", session.name, {
                "invoice": None, "last_idempotency_key": None, "status": "Active",
            })

    return {"invoice": invoice, "cancelled": True, "already_cancelled": False}


# ---------------------------------------------------------------------------
# Request bill
# ---------------------------------------------------------------------------

def _on_table_since(bill):
    """When `bill` came to its own table: when it was made, or last moved."""
    moved = frappe.get_all(
        "Version",
        filters={"ref_doctype": "POS Invoice", "docname": bill, "data": ["like", '%["restaurant_table",%']},
        pluck="creation", order_by="creation desc", limit=1,
    )
    return moved[0] if moved else frappe.db.get_value("POS Invoice", bill, "creation")


def table_of_guests(session, invoice):
    """Where staff find the guests of `session`: its table, unless their bill
    `invoice` was moved to another one since."""
    bill = invoice and frappe.db.get_value(
        "POS Invoice", invoice, ["restaurant_table", "custom_merged_tables"], as_dict=True,
    )
    if not bill or not bill.restaurant_table or _table_in_invoice(bill, session.table):
        return session.table
    return bill.restaurant_table


def _refuse_bill_request(code, message):
    frappe.local.response["error_code"] = code  # the page words it in the guest's language
    _throw(code, message)


def bill_to_ask_about(session):
    """The bill a guest at a table may call staff about: the order of the
    session, or else the table's open bill, for a guest who joined the table
    again or has not ordered. Refused when it is not clear that the bill is
    theirs. The session is not put on that bill, so it shows them nothing of it.

    Only a session opened with the table's code can use the table's bill, and
    only one opened after the bill came to the table: an older one may be left
    from the party before. Scanning the code again opens a new session.
    At a table merged with the bill's table the session must also be newer than
    the merge."""
    if session.table and session.invoice:
        if _settled(session.invoice):
            # The job that closes the session has not run yet; new guests may sit there.
            _throw("SESSION_CLOSED", _("This order is closed. Please rescan the QR code."), frappe.PermissionError)
        return session.invoice

    bills = []
    if session.table and session.source == "QR Table":
        bills = _invoices_holding_table(session.table)
    if not bills:
        _refuse_bill_request("NO_ACTIVE_ORDER", _("No active order for this table"))
    if len(bills) > 1:
        _refuse_bill_request("TABLE_SEVERAL_BILLS", _("This table has more than one open bill. Please ask our staff."))
    bill = bills[0]
    if bill.invoice_printed:
        _refuse_bill_request("TABLE_BILL_PRINTED", _("The bill for this table is already printed. Please ask our staff."))
    since = _on_table_since(bill.name)
    if bill.restaurant_table != session.table:
        # No time means the tables were never merged (the migrate gave older merges one).
        merged_at = frappe.db.get_value("URY Table", session.table, "merged_at")
        since = max(since, merged_at) if merged_at else None
    if not since or session.opened_at <= since:
        _refuse_bill_request("TABLE_SCAN_AGAIN", _("Please scan the table code again, then repeat your request."))
    _check_table_join(session, frappe.get_doc("URY Self Ordering Profile", session.ordering_profile), bill.name, None)
    return bill.name


@frappe.whitelist(allow_guest=True)
@_key_on_session_hash
@rate_limit(key="_session_hash", limit=lambda: _limit("table_request_per_minute"), seconds=RATE_LIMIT_WINDOW_SECONDS)
@plain_when_busy
def request_bill(session):
    _lock_session_and_invoice(session, or_table_bill=True)
    session = _resolve_session(session)
    profile = frappe.get_doc("URY Self Ordering Profile", session.ordering_profile)

    if not profile.enable_request_bill:
        _throw("FEATURE_DISABLED", _("Requesting the bill is not enabled"))
    invoice = bill_to_ask_about(session)

    with _elevated():
        existing = frappe.db.exists(
            "URY Service Request",
            {"invoice": invoice, "request_type": "Bill", "status": ["!=", "Resolved"]},
        )
        table = table_of_guests(session, invoice)
        if existing:
            asked_from = frappe.db.get_value("URY Service Request", existing, "table")
            if asked_from and table_of_guests(frappe._dict(table=asked_from), invoice) != asked_from:
                # Asked before the bill was moved.
                frappe.db.set_value("URY Service Request", existing, "table", table)
            return {"status": "Already Requested", "request": existing}

        req = frappe.get_doc({
            "doctype": "URY Service Request",
            "request_type": "Bill",
            "table": table,
            "invoice": invoice,
            "session": session.name,
            "status": "Open",
            "requested_at": now_datetime(),
        })
        req.insert(ignore_permissions=True)

    return {"status": "Requested", "request": req.name}


# ---------------------------------------------------------------------------
# Status
# ---------------------------------------------------------------------------

@frappe.whitelist(allow_guest=True, methods=["POST"])
def keep_session_open(session):
    """The order status, asked because the guest is active: it moves the end of
    the session. Only a POST can: Frappe rolls back what a GET writes, so
    polling get_order_status does not keep an abandoned page's session open."""
    return get_order_status(session)


@frappe.whitelist(allow_guest=True)
def get_order_status(session):
    session = _resolve_session(session, read_only=True)
    result = {"session_status": session.status, "invoice": session.invoice}

    if session.invoice:
        with _elevated():
            invoice_fields = frappe.db.get_value(
                "POS Invoice", session.invoice, ["docstatus", "invoice_printed"], as_dict=True,
            )
            paid_online = bool(
                invoice_fields and invoice_fields.docstatus == 0 and _is_paid_online(session.invoice)
            )
            open_requests = frappe.get_all(
                "URY Service Request",
                filters={"invoice": session.invoice, "status": ["!=", "Resolved"]},
                fields=["name", "request_type", "status"],
            )
        result["billed"] = bool(invoice_fields and invoice_fields.invoice_printed)
        result["submitted"] = bool(invoice_fields and invoice_fields.docstatus == 1)
        # A cancelled order (by the guest, a verified member or staff) is final.
        result["cancelled"] = bool(invoice_fields and invoice_fields.docstatus == 2)
        # Online money covers the whole open bill. A further round makes it False again.
        result["fully_paid_online"] = paid_online
        result["open_requests"] = open_requests

    for extras in run_call_site("order_status", session, result):
        if extras:
            # Extras add keys; they never overwrite the core status fields.
            result.update({k: v for k, v in extras.items() if k not in result})
    return result


# ---------------------------------------------------------------------------
# Payment (Phase 6)
#
# Reuses ERPNext's own Payment Request doctype/flow rather than building a
# parallel payments implementation — "POS Invoice" is already in its
# ALLOWED_DOCTYPES_FOR_PAYMENT_REQUEST list. A gateway-redirect checkout and
# a shareable/QR "payment link" are the SAME Payment Request underneath;
# they only differ in how the frontend presents payment_url (auto-redirect
# vs. copyable/QR link) — no need for two backend code paths.
#
# Settlement-on-payment (webhook -> Payment Entry -> invoice submit) is
# ERPNext core's own responsibility once a real Payment Gateway Account is
# configured (PaymentRequest.set_as_paid() / its gateway callbacks) — this
# module does not reimplement or verify gateway webhooks itself. Without a
# configured gateway (true for this track's dev/test bench — no real
# Razorpay/Stripe credentials available), get_payment_url() has nothing to
# return; create_payment_request() still creates a real, correctly-priced
# Payment Request against the invoice, which is what's actually verifiable
# without live gateway credentials.
# ---------------------------------------------------------------------------

def _online_payment_row(invoice, account):
    """The draft's payment row to price an online request to `account` with, or None.

    ERPNext takes the price from the first Phone row on that account. An
    order's only row has the first mode of the POS Profile, so when the online
    mode is another one of the profile, that row stands in for it."""
    rows = invoice.get("payments")
    row = next((r for r in rows if r.type == "Phone" and r.account == account), None)
    if row:
        return row
    modes = frappe.get_all(
        "POS Payment Method",
        filters={"parent": invoice.pos_profile, "parenttype": "POS Profile"},
        pluck="mode_of_payment",
    )
    phone_modes = frappe.get_all("Mode of Payment", filters={"name": ["in", modes], "type": "Phone"}, pluck="name")
    if not frappe.db.exists(
        "Mode of Payment Account",
        {"parent": ["in", phone_modes], "company": invoice.company, "default_account": account},
    ):
        return None
    return rows[0] if rows else None


def _is_paid_online(invoice_name):
    # Polled by every open order page: read the whole bill only when money came in.
    if not (
        frappe.db.exists("Sales Invoice Payment", {
            "parenttype": "POS Invoice", "parent": invoice_name, "reference_no": ["is", "set"],
        })
        or frappe.db.exists("Payment Request", {
            "reference_doctype": "POS Invoice", "reference_name": invoice_name,
            "status": ["in", ["Paid", "Partially Paid"]],
        })
    ):
        return False
    held = paid_online_by_invoice([invoice_name]).get(invoice_name, 0)
    if held is None:
        return False  # an app could not say what is still held: never claim it is paid
    return _online_amount_due(frappe.get_doc("POS Invoice", invoice_name), held) <= 0


def _online_amount_due(invoice, held=None):
    """What is left to pay: the bill less the money received online and not
    refunded. `held` is that amount for the rows on the bill, when known; else
    it is asked for as the till does, which refuses when it cannot be told."""
    received = paid_online(invoice) if held is None else held
    return flt(amount_due(invoice) - received - pay_online.received(invoice), get_currency_precision())


def _known_amount_due(invoice):
    """What Pay Online would ask for now, or None when an app cannot say how
    much online money the bill still holds."""
    if invoice.docstatus != 0:
        return 0
    held = paid_online_by_invoice([invoice.name]).get(invoice.name, 0)
    return None if held is None else max(_online_amount_due(invoice, held), 0)


def _get_reusable_payment_request(invoice, gateway_account, amount):
    """Return the bill's open Payment Request if a new one would only repeat it.

    Not reused once the default gateway account has changed, or once the
    gateway has recorded a payment, so that ERPNext still refuses a second one.
    For a "Phone" gateway a new request is what sends the guest another prompt,
    so there only the request of a moment ago is reused (a double tap).
    """
    from erpnext.accounts.doctype.payment_request.payment_request import get_irequest_status

    open_request = frappe.db.get_value(
        "Payment Request",
        {
            "reference_doctype": "POS Invoice",
            "reference_name": invoice.name,
            "docstatus": 1,
            "status": "Requested",
        },
        ["name", "grand_total", "payment_gateway_account", "payment_channel", "creation"],
        as_dict=True,
    )
    if not open_request or open_request.payment_gateway_account != gateway_account.name:
        return None
    if (
        open_request.payment_channel == "Phone"
        and time_diff_in_seconds(now_datetime(), open_request.creation) > PHONE_PROMPT_REPEAT_SECONDS
    ):
        return None
    if flt(open_request.grand_total, get_currency_precision()) != amount:
        return None
    if get_irequest_status([open_request.name]):
        return None

    return frappe.get_doc("Payment Request", open_request.name)


def _make_payment_request(invoice):
    """The Payment Request for all that is left to pay on `invoice`, an open one
    if it still fits. Taps at the same moment share one request."""
    from erpnext.accounts.doctype.payment_request.payment_request import (
        cancel_old_payment_requests,
        get_gateway_details,
        make_payment_request,
    )

    gateway_account = get_gateway_details(frappe._dict(company=invoice.company))
    if not gateway_account or not _online_payment_row(invoice, gateway_account.payment_account):
        raise frappe.ValidationError("POS Profile has no Phone mode of payment on the default payment gateway account")

    with pay_online.one_at_a_time(invoice.name):
        for _attempt in range(3):
            invoice = frappe.get_doc("POS Invoice", invoice.name)
            if invoice.docstatus != 0:
                frappe.throw(_("This order is already settled"), frappe.ValidationError)
            amount = _online_amount_due(invoice)
            if amount <= 0:
                _throw("ALREADY_PAID", _("This order is already paid"))
            if pay_online.unanswered(invoice.name):
                _throw("PAYMENT_NOT_CHECKED", _(
                    "We could not tell whether your last payment went through. Please ask our team before you pay again."
                ))
            reusable = _get_reusable_payment_request(invoice, gateway_account, amount)
            if reusable:
                return reusable
            pay_online.drop_unsent(invoice.name)
            # Not `order_type="Shopping Cart"`, which would also drop the old requests:
            # it answers with a redirect instead of JSON.
            cancel_old_payment_requests("POS Invoice", invoice.name)
            row = _online_payment_row(invoice, gateway_account.payment_account)
            with pay_online.priced_at(row, gateway_account.payment_account, amount) as priced:
                pr = make_payment_request(
                    dt="POS Invoice", dn=invoice.name, ref_doc=priced, submit_doc=0, mute_email=1, return_doc=1,
                )
                if pay_online.send(pr, lambda: _bill_still_costs(invoice.name, amount)):
                    return pr
    raise frappe.ValidationError(f"The bill {invoice.name} kept changing while its online payment was made")


def _bill_still_costs(name, amount):
    invoice = frappe.get_doc("POS Invoice", name)
    return invoice.docstatus == 0 and _online_amount_due(invoice) == amount


@frappe.whitelist(allow_guest=True)
@_key_on_session_hash
@rate_limit(key="_session_hash", limit=lambda: _limit("payment_per_minute"), seconds=RATE_LIMIT_WINDOW_SECONDS)
def create_payment_request(session):
    _lock_session_and_invoice(session)
    session = _resolve_session(session)
    profile = frappe.get_doc("URY Self Ordering Profile", session.ordering_profile)

    if not (profile.enable_customer_payment or profile.enable_payment_link):
        _throw("FEATURE_DISABLED", _("Online payment is not enabled"))
    if not session.invoice:
        _throw("NO_ACTIVE_ORDER", _("No active order for this session"))

    with _elevated():
        invoice = frappe.get_doc("POS Invoice", session.invoice)
        if invoice.docstatus == 1:
            frappe.throw(_("This order is already settled"), frappe.ValidationError)

        # The amount is worked out on the server; the client never supplies one.
        # It needs a default Payment Gateway Account and a "Phone" Mode of
        # Payment on its account in the POS Profile. Without them ERPNext says
        # "Payment Entry is already created", as if the bill were paid, so any
        # failure is answered with a plain "not set up yet".
        try:
            pr = _make_payment_request(invoice)
        except UryError:
            raise
        except Exception as e:
            # Deferred, so that the refusal below does not roll the log back.
            frappe.log_error("Self-Order Payment", f"create_payment_request failed: {e}", defer_insert=True)
            # ERPNext's make_payment_request() queues its own raw msgprint
            # (e.g. "Payment Entry is already created") via frappe.throw
            # before we ever get a chance to catch it — that message stays
            # queued in frappe.local.message_log even after we catch the
            # exception here, so it would still reach the client's
            # _server_messages alongside our clean one below. Clear it so
            # only the customer-appropriate message is ever queued.
            frappe.clear_messages()
            frappe.throw(
                _("Online payment isn't set up for this restaurant yet. Please pay at the counter."),
                frappe.ValidationError,
            )

        payment_url = None
        try:
            payment_url = pr.get_payment_url()
        except Exception as e:
            # A Payment Request was created but the configured gateway
            # rejected the URL request — the Payment Request itself is
            # still real and valid; only the redirect/link URL is
            # unavailable. Surface this plainly instead of fabricating a
            # fake link.
            frappe.log_error(f"Payment Request created but no payment URL available: {e}", "Self-Order Payment")

    return {
        "payment_request": pr.name,
        "amount": pr.grand_total,
        "currency": pr.currency,
        "payment_url": payment_url,
        "status": pr.status,
    }


@frappe.whitelist(allow_guest=True)
def get_payment_status(session):
    """The last online payment request. `settled`: nothing is left to pay online.
    Call it with POST: money not yet on the bill is added, which a GET rolls back.
    Does not extend the session: an abandoned kiosk asks this until the payment
    is settled or the session has ended."""
    session = _resolve_session(session, extend=False)
    if not session.invoice:
        return {"status": None}

    with _elevated():
        pay_online.book_paid(session.invoice)
        pr = frappe.db.get_value(
            "Payment Request",
            {"reference_doctype": "POS Invoice", "reference_name": session.invoice},
            ["name", "status", "grand_total"],
            as_dict=True,
            order_by="creation desc",
        )
        settled = bool(pr) and (_settled(session.invoice) or _is_paid_online(session.invoice))

    if not pr:
        return {"status": None}
    return {"payment_request": pr.name, "status": pr.status, "amount": pr.grand_total, "settled": settled}


# ---------------------------------------------------------------------------
# Communication provider (Phase 6.5) — extensible, not hardcoded to any one
# channel. No messaging integration (WhatsApp/SMS/email) is installed in
# this app today, so the default provider only logs; a future installed
# app/plugin can register a real one instead of this module hardcoding it.
# ---------------------------------------------------------------------------

def _default_communication_provider(recipient, message):
    frappe.log_error(f"[self-ordering communication stub] to={recipient}: {message}", "Self-Order Notify")


_communication_provider = _default_communication_provider


def register_communication_provider(fn):
    """Install a real communication provider: fn(recipient: str, message: str) -> None.
    Call this from a future installed app's hooks.py (e.g. a WhatsApp
    integration) rather than editing this module directly."""
    global _communication_provider
    _communication_provider = fn


@frappe.whitelist(allow_guest=True)
def share_payment_link(session, recipient):
    """Send the current Payment Request's link to `recipient` (whatever
    format the active communication provider expects — a phone number for
    an SMS/WhatsApp provider, an email address for an email provider) via
    the registered provider. The default provider only logs — this is a
    genuine extension point (register_communication_provider), not a
    real send, since no messaging integration is installed in this app.
    `recipient` is customer-supplied input, not derived from the session,
    so validate it's at least non-empty before handing it to the provider.
    """
    session = _resolve_session(session)
    profile = frappe.get_doc("URY Self Ordering Profile", session.ordering_profile)
    if not profile.enable_payment_link:
        _throw("FEATURE_DISABLED", _("Payment links are not enabled"))
    if not recipient or not isinstance(recipient, str):
        frappe.throw(_("A valid recipient is required"), frappe.ValidationError)

    with _elevated():
        pr = frappe.db.get_value(
            "Payment Request",
            {"reference_doctype": "POS Invoice", "reference_name": session.invoice},
            ["name", "grand_total"],
            as_dict=True,
            order_by="creation desc",
        )
        if not pr:
            frappe.throw(_("No payment request found for this order — create one first"), frappe.ValidationError)

        pr_doc = frappe.get_doc("Payment Request", pr.name)
        try:
            payment_url = pr_doc.get_payment_url()
        except Exception:
            payment_url = None

    message = _(
        "Your order total is {0}. {1}"
    ).format(pr.grand_total, payment_url or _("A staff member will assist with payment shortly."))
    _communication_provider(recipient, message)

    return {"status": "Sent", "payment_request": pr.name}
