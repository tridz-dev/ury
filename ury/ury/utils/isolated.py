# Copyright (c) 2026, Tridz Technologies Pvt. Ltd. and contributors
# For license information, please see license.txt

"""Run optional work inside someone else's transaction without endangering it."""

import frappe
from rq.timeouts import BaseTimeoutException


def run_isolated(title, func, *args):
	"""Run ``func(*args)`` in a savepoint. True when it worked.

	A failure undoes only what ``func`` wrote, is recorded in the Error Log under
	``title``, and shows the user nothing. The one failure passed on is a lost
	transaction (the database rolled all of it back, as on a deadlock): the
	caller's own writes are gone too, so reporting success would be wrong.
	"""
	save_point = f"isolated_{frappe.generate_hash(length=10)}"
	messages = len(frappe.local.message_log)
	frappe.db.savepoint(save_point)
	try:
		func(*args)
	except BaseTimeoutException:
		raise
	except Exception as error:
		traceback = frappe.get_traceback()
		try:
			frappe.db.rollback(save_point=save_point)
		except Exception:
			raise error
		del frappe.local.message_log[messages:]
		frappe.log_error(title=title, message=traceback)
		return False
	frappe.db.release_savepoint(save_point)
	return True


def self_ordering_in_use():
	"""True when the site has a self-ordering profile, enabled or not.

	Ordering sessions, service modes on a bill and held kitchen tickets all need
	one, so without it their hooks have nothing to do.
	"""
	return bool(frappe.db.exists("URY Self Ordering Profile", {}))
