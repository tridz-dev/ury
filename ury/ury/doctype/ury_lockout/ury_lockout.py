# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# For license information, please see license.txt
#
# Failure counter with a lockout, one row per (scope, subject). Used for the
# table join PIN, staff PINs and hand-off codes. The subject is what is
# counted (a table, a staff user), never the caller's IP, so rotating IPs
# does not reset it. Staff unlock a subject by clearing `locked_until`.

import frappe
from frappe.model.document import Document
from frappe.utils import add_to_date, get_datetime, now_datetime

MAX_FAILURES = 5
LOCKOUT_MINUTES = 15
WINDOW_MINUTES = 15


class URYLockout(Document):
	pass


def _row(scope, subject, for_update=False):
	name = frappe.db.get_value(
		"URY Lockout", {"scope": scope, "subject": subject}, "name", for_update=for_update
	)
	return frappe.get_doc("URY Lockout", name) if name else None


def locked_until(scope, subject):
	"""The datetime `subject` stays locked until, or None when it is not locked."""
	until = frappe.db.get_value("URY Lockout", {"scope": scope, "subject": subject}, "locked_until")
	if until and get_datetime(until) > now_datetime():
		return get_datetime(until)
	return None


def register_failure(scope, subject, max_failures=MAX_FAILURES, lockout_minutes=LOCKOUT_MINUTES):
	"""Count one failure. Failures older than the window start a new count.
	Returns the lock-until datetime when this failure locks the subject."""
	now = now_datetime()
	row = _row(scope, subject, for_update=True)
	if row is None:
		row = frappe.get_doc({"doctype": "URY Lockout", "scope": scope, "subject": subject, "failures": 0})
	if not row.window_started_at or get_datetime(row.window_started_at) < add_to_date(now, minutes=-WINDOW_MINUTES):
		row.failures = 0
		row.window_started_at = now
	row.failures = (row.failures or 0) + 1
	until = None
	if row.failures >= max_failures:
		until = add_to_date(now, minutes=lockout_minutes)
		row.locked_until = until
		row.failures = 0
		row.window_started_at = None
	row.save(ignore_permissions=True) if not row.is_new() else row.insert(ignore_permissions=True)
	return until


def clear(scope, subject):
	"""Reset the counter and lift any lock (a correct entry, or staff unlock)."""
	frappe.db.delete("URY Lockout", {"scope": scope, "subject": subject})
