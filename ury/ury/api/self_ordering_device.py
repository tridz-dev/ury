# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# For license information, please see license.txt
"""Kiosk and table-tablet backend, kept out of self_ordering.py.

- Per-device idle timeout (`idle_timeout_seconds`; Kiosk defaults to 90 s).
- A device has one guest at a time: a new session closes its earlier one.
- Per-staff PIN login on an enrolled device, with a lockout per staff user and
  device (URY Lockout, scope "Staff PIN"). Returns a short staff token bound to
  that device; it replaces the shared profile PIN for staff actions.
- Hand-off claim code: 10 Crockford base32 characters (50 bits), single use,
  valid 2 hours. 20 wrong tries per IP per hour lock the IP out; a code is
  unguessable at that rate, so there is no per-code counter.
- Branch table list and join approval for staff signed in on a device.
"""

import hashlib
import secrets

import frappe
from frappe import _
from frappe.utils import cint, now_datetime, time_diff_in_seconds
from frappe.utils.password import get_decrypted_password, passlibctx, set_encrypted_password

from ury.ury.api import self_ordering as so
from ury.ury.doctype.ury_lockout import ury_lockout
from ury.ury.utils import pay_online

DEFAULT_IDLE_SECONDS = {"Kiosk": 90}
PERSONAL_IDLE_SECONDS = None

LOCKOUT_SCOPE_STAFF_PIN = "Staff PIN"
LOCKOUT_SCOPE_HANDOFF = "Hand-off Code"
STAFF_PIN_FIELD = "ury_device_pin"
STAFF_TOKEN_TTL_SECONDS = 10 * 60
MIN_PIN_LENGTH = 4

HANDOFF_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"  # Crockford base32
HANDOFF_CODE_LENGTH = 10  # 50 bits
HANDOFF_TTL_SECONDS = 2 * 60 * 60
HANDOFF_FAILURES_PER_IP = 20
HANDOFF_IP_LOCK_MINUTES = 60


# ---------------------------------------------------------------------------
# Idle timeout
# ---------------------------------------------------------------------------

def device_idle_timeout_seconds(device_name):
	"""Idle timeout for a device in seconds; None for no device (a phone)."""
	if not device_name:
		return PERSONAL_IDLE_SECONDS
	seconds = 0
	if frappe.db.has_column("URY Ordering Device", "idle_timeout_seconds"):
		seconds = cint(frappe.db.get_value("URY Ordering Device", device_name, "idle_timeout_seconds"))
	if seconds > 0:
		return seconds
	device_type = frappe.db.get_value("URY Ordering Device", device_name, "device_type")
	if device_type in DEFAULT_IDLE_SECONDS:
		return DEFAULT_IDLE_SECONDS[device_type]
	profile = frappe.db.get_value("URY Ordering Device", device_name, "ordering_profile")
	minutes = cint(frappe.db.get_value("URY Self Ordering Profile", profile, "session_idle_timeout_minutes")) or 30
	return minutes * 60


@frappe.whitelist(allow_guest=True)
def get_device_config(device_id, device_credential):
	"""What an enrolled device needs before a guest touches it."""
	profile, table, source, device_name, layout = so._resolve_device(device_id, device_credential)
	return {
		"branch": profile.branch,
		"source": source,
		"layout": layout,
		"table": table,
		"idle_timeout_seconds": device_idle_timeout_seconds(device_name),
	}


# ---------------------------------------------------------------------------
# One guest at a time
# ---------------------------------------------------------------------------

def close_earlier_sessions(device_name):
	"""Before a device opens a session for the next guest: close the live ones it
	opened before, which no page uses any more and which would fill the table's
	cap. Sessions of other devices and of phones are left alone, and so is one
	with an unfinished online payment; that one ends by its idle timeout."""
	names = frappe.get_all("URY Ordering Session", filters={
		"device": device_name, "status": "Active", "expires_at": [">", now_datetime()],
	}, pluck="name")
	for name in names:
		# Commit, then lock: an order still being placed there is waited for and
		# its bill is seen. One row at a time, before the table is locked.
		frappe.db.commit()
		row = frappe.db.sql(
			"select invoice from `tabURY Ordering Session` where name = %s and status = 'Active' for update", name,
		)
		if row and not _payment_unfinished(row[0][0]):
			so._close_sessions({"name": name})
	if names:
		frappe.db.commit()


def _payment_unfinished(invoice):
	"""True while the guest may still pay the last online request for `invoice`."""
	if not invoice or so._settled(invoice):
		return False
	if pay_online.unanswered(invoice):
		return True
	status = frappe.db.get_value(
		"Payment Request", {"reference_doctype": "POS Invoice", "reference_name": invoice}, "status",
		order_by="creation desc",
	)
	return bool(status) and status not in ("Paid", "Failed", "Cancelled") and not so._is_paid_online(invoice)


# ---------------------------------------------------------------------------
# Per-staff PIN
# ---------------------------------------------------------------------------

def _staff_token_key(raw_token):
	return f"ury_device_staff:{hashlib.sha256(raw_token.encode()).hexdigest()}"


@frappe.whitelist(methods=["POST"])
def set_staff_pin(pin, user=None):
	"""Set the device PIN of the signed-in staff user (or, for a manager, of `user`)."""
	user = user or frappe.session.user
	if user != frappe.session.user and not frappe.has_permission("URY Ordering Device", "write"):
		so._throw("FORBIDDEN", _("Not permitted"), frappe.PermissionError)
	if user == "Guest":
		so._throw("FORBIDDEN", _("Not permitted"), frappe.PermissionError)
	pin = str(pin or "")
	if len(pin) < MIN_PIN_LENGTH or not pin.isdigit():
		frappe.throw(_("The PIN must be at least {0} digits").format(MIN_PIN_LENGTH))
	set_encrypted_password("User", user, passlibctx.hash(pin), STAFF_PIN_FIELD)
	return {"user": user, "pin_set": True}


def _check_staff_pin(user, pin):
	stored = get_decrypted_password("User", user, STAFF_PIN_FIELD, raise_exception=False)
	if not stored or not pin:
		return False
	try:
		return passlibctx.verify(str(pin), stored)
	except ValueError:
		return False


def _refuse_locked(scope, subject, message):
	until = ury_lockout.locked_until(scope, subject)
	if until:
		frappe.local.response["retry_after"] = cint(time_diff_in_seconds(until, now_datetime()))
		so._throw("LOCKED_OUT", message)


@frappe.whitelist(allow_guest=True, methods=["POST"])
def staff_pin_login(device_id, device_credential, user, pin):
	"""Per-staff PIN login on an enrolled device. Wrong PINs count against
	the staff user on this device, not the caller's IP."""
	profile, _table, _source, device_name, _layout = so._resolve_device(device_id, device_credential)
	subject = f"{user}@{device_name}"
	with so._elevated():
		_refuse_locked(LOCKOUT_SCOPE_STAFF_PIN, subject, _("Too many wrong PINs. Ask a manager to unlock."))
		enabled = frappe.db.get_value("User", user, "enabled")
		if not enabled or not _check_staff_pin(user, pin):
			ury_lockout.register_failure(LOCKOUT_SCOPE_STAFF_PIN, subject)
			frappe.db.commit()
			so._throw("STAFF_PIN_INVALID", _("Incorrect staff PIN"), frappe.PermissionError)
		ury_lockout.clear(LOCKOUT_SCOPE_STAFF_PIN, subject)
	raw = secrets.token_urlsafe(32)
	frappe.cache.set_value(
		_staff_token_key(raw),
		{"user": user, "device": device_name, "branch": profile.branch},
		expires_in_sec=STAFF_TOKEN_TTL_SECONDS,
	)
	return {"staff_token": raw, "user": user, "expires_in": STAFF_TOKEN_TTL_SECONDS}


def _staff_on_device(device_id, device_credential, staff_token):
	"""Resolve the device and its signed-in staff; refuse a token from another device."""
	profile, _table, _source, device_name, _layout = so._resolve_device(device_id, device_credential)
	staff = frappe.cache.get_value(_staff_token_key(staff_token)) if staff_token else None
	if not staff or staff.get("device") != device_name:
		so._throw("STAFF_PIN_INVALID", _("Staff sign-in expired"), frappe.PermissionError)
	return profile, device_name, staff


@frappe.whitelist(allow_guest=True, methods=["POST"])
def staff_logout(staff_token):
	frappe.cache.delete_value(_staff_token_key(staff_token))
	return {"ok": True}


@frappe.whitelist(methods=["POST"])
def unlock_staff_pin(user, device):
	"""Manager-only: lift a staff PIN lockout on a device."""
	if not frappe.has_permission("URY Ordering Device", "write", device):
		so._throw("FORBIDDEN", _("Not permitted"), frappe.PermissionError)
	ury_lockout.clear(LOCKOUT_SCOPE_STAFF_PIN, f"{user}@{device}")
	return {"unlocked": True}


# ---------------------------------------------------------------------------
# Branch tables and join approval (staff on a device)
# ---------------------------------------------------------------------------

@frappe.whitelist(allow_guest=True)
def list_branch_tables(device_id, device_credential, staff_token):
	"""Tables of the device's branch for a signed-in staff member."""
	profile, _device, _staff = _staff_on_device(device_id, device_credential, staff_token)
	with so._elevated():
		return frappe.get_all(
			"URY Table",
			filters={"branch": profile.branch},
			fields=["name", "occupied"] if frappe.db.has_column("URY Table", "occupied") else ["name"],
			order_by="name asc",
		)


@frappe.whitelist(allow_guest=True, methods=["POST"])
def approve_join_on_device(device_id, device_credential, staff_token, join_request, approve=1):
	"""Grant or deny a pending first join for a table of this device's branch."""
	profile, _device, staff = _staff_on_device(device_id, device_credential, staff_token)
	with so._elevated():
		table = frappe.db.get_value("URY Ordering Session", join_request, "table")
		branch = frappe.db.get_value("URY Table", table, "branch") if table else None
	if not table or branch != profile.branch:
		so._throw("NOT_FOUND", _("Join request not found"), frappe.DoesNotExistError)
	key = so._join_request_key(join_request)
	if frappe.cache.get_value(key) not in ("pending", "approved", "denied"):
		so._throw("NOT_FOUND", _("Join request expired"), frappe.DoesNotExistError)
	status = "approved" if cint(approve) else "denied"
	frappe.cache.set_value(key, status, expires_in_sec=so.JOIN_REQUEST_TTL_SECONDS)
	if status == "approved":
		with so._elevated():
			ury_lockout.clear(so.LOCKOUT_SCOPE_TABLE_PIN, table)
	return {"join_request": join_request, "status": status, "by": staff["user"]}


# ---------------------------------------------------------------------------
# Hand-off claim code
# ---------------------------------------------------------------------------

def _normalise_code(code):
	code = str(code or "").upper().replace("-", "").replace(" ", "")
	return code.replace("O", "0").replace("I", "1").replace("L", "1")


def _code_hash(code):
	return hashlib.sha256(_normalise_code(code).encode()).hexdigest()


def _handoff_key(code_hash):
	return f"ury_handoff:{code_hash}"


def _claimed_key(code_hash):
	return f"ury_handoff_claimed:{code_hash}"


def issue_handoff_code(invoice, order_type=None):
	"""Make a single-use claim code for `invoice`. Only the hash is kept."""
	code = "".join(secrets.choice(HANDOFF_ALPHABET) for _i in range(HANDOFF_CODE_LENGTH))
	frappe.cache.set_value(
		_handoff_key(_code_hash(code)),
		{"invoice": invoice, "order_type": order_type},
		expires_in_sec=HANDOFF_TTL_SECONDS,
	)
	return {"code": code, "expires_in": HANDOFF_TTL_SECONDS}


@frappe.whitelist(allow_guest=True, methods=["POST"])
def create_handoff_code(session):
	"""Guest on a kiosk asks for a claim code for the order of its session."""
	session = so._resolve_session(session)
	if not session.invoice:
		so._throw("NOT_FOUND", _("No order to hand off yet"), frappe.DoesNotExistError)
	return issue_handoff_code(session.invoice, session.order_type)


def claim_handoff_code(code, ip=None):
	"""Claim a hand-off code once. Returns {invoice, order_type}.
	Raises HANDOFF_ALREADY_CLAIMED on reuse, HANDOFF_INVALID when unknown."""
	ip = ip or getattr(frappe.local, "request_ip", None) or "unknown"
	code_hash = _code_hash(code)
	with so._elevated():
		_refuse_locked(LOCKOUT_SCOPE_HANDOFF, f"ip:{ip}", _("Too many wrong codes. Try again later."))

	key = frappe.cache.make_key(_handoff_key(code_hash))
	payload = frappe.cache.get_value(_handoff_key(code_hash))
	# Atomic: of two concurrent claims only one deletes the key.
	if payload and frappe.cache.delete(key):
		frappe.cache.set_value(_claimed_key(code_hash), 1, expires_in_sec=HANDOFF_TTL_SECONDS)
		frappe.cache.delete_value(_handoff_key(code_hash))  # drop the local cache copy too
		return payload
	if frappe.cache.get_value(_claimed_key(code_hash)):
		so._throw("HANDOFF_ALREADY_CLAIMED", _("This code was already used"), frappe.ValidationError)

	with so._elevated():
		ury_lockout.register_failure(
			LOCKOUT_SCOPE_HANDOFF, f"ip:{ip}",
			max_failures=HANDOFF_FAILURES_PER_IP, lockout_minutes=HANDOFF_IP_LOCK_MINUTES,
		)
		frappe.db.commit()
	so._throw("HANDOFF_INVALID", _("That code is not valid"), frappe.DoesNotExistError)


@frappe.whitelist(methods=["POST"])
def claim_handoff(code):
	"""Signed-in member claims a hand-off code (the glue's session.claim wraps this)."""
	if frappe.session.user == "Guest":
		so._throw("FORBIDDEN", _("Sign in to claim an order"), frappe.PermissionError)
	return claim_handoff_code(code)

