"""URY's own Pay Online: the ERPNext Payment Request a guest pays for an open bill.

A request is not a payment, so nothing is written to the bill while it is made. When the gateway reports the money, it
becomes a payment row of the bill with a reference (see `online_payments`), so the till counts it.

A "Phone" gateway asks the guest for the money while the request is made. That call can time out after the guest was
asked. The request is therefore saved as a draft, with a ToDo for the managers, before the gateway is called. If no
answer comes both stay: the guest cannot ask again online, and the bill cannot be closed, until a manager has looked at
the gateway and closed the ToDo. A payment that was found is then entered at the till like any other.
"""

import hashlib
from contextlib import contextmanager

import frappe
from frappe import _
from frappe.utils import flt

from ury.ury.utils.isolated import run_isolated
from ury.ury.utils.online_payments import online_rows

REQUEST = "Payment Request"
MANAGER_ROLE = "URY Manager"
LOCK_SECONDS = 60


class BillPaymentRequest:
	"""Added to ERPNext's Payment Request (hook `extend_doctype_class`)."""

	def validate_payment_request_amount(self, ref_doc):
		_apply_price(ref_doc)
		super().validate_payment_request_amount(ref_doc)

	def set_as_paid(self):
		if self.reference_doctype != "POS Invoice":
			return super().set_as_paid()
		# Locked first, as the till and a new request do.
		bill = frappe.get_doc("POS Invoice", self.reference_name, for_update=True)
		if bill.docstatus == 1 and flt(bill.outstanding_amount) > 0 and self.payment_channel != "Phone":
			return super().set_as_paid()
		self.db_set({"status": "Paid", "outstanding_amount": 0})
		_drop_todos(self.name)
		if bill.docstatus == 0:
			run_isolated("Online payment not added to the bill", _book, self, bill)
		else:
			_tell_managers(self, _("{0} was paid online for bill {1} after it was closed. Refund it.").format(
				self.get_formatted("grand_total"), self.reference_name))


# the price ---------------------------------------------------------------------------------------------------------------


@contextmanager
def priced_at(row, account, amount):
	"""Let ERPNext read `amount` as the price of a request for the bill of `row`.

	It takes the price from the bill's first Phone row on the gateway's account and offers no other way in. Only the copies
	it reads are changed: a gateway commits while it works, so a price stored on the bill could stay and look like money."""
	before = frappe.flags.ury_online_price
	frappe.flags.ury_online_price = frappe._dict(bill=row.parent, row=row.name, account=account, amount=amount)
	try:
		yield _apply_price(frappe.get_doc("POS Invoice", row.parent))
	finally:
		frappe.flags.ury_online_price = before


def _apply_price(bill):
	price = frappe.flags.ury_online_price
	if price and bill.doctype == "POS Invoice" and bill.name == price.bill:
		for row in bill.payments:
			if row.name == price.row:
				row.update({"type": "Phone", "account": price.account, "amount": price.amount})
	return bill


# asking the gateway ------------------------------------------------------------------------------------------------------


@contextmanager
def one_at_a_time(invoice):
	"""Taps for one bill wait for each other, also while the gateway is asked and the row lock is given up."""
	key = "ury-pay-" + hashlib.sha256(f"{frappe.local.site}:{invoice}".encode()).hexdigest()[:40]
	frappe.db.commit()  # give up the row lock: the one ahead needs it to finish
	if not frappe.db.sql("select get_lock(%s, %s)", (key, LOCK_SECONDS))[0][0]:
		raise frappe.ValidationError(f"Another online payment request for {invoice} is still being made")
	try:
		frappe.db.commit()  # read what the one ahead has saved
		lock_bill(invoice)
		yield
		frappe.db.commit()  # the guest was asked; the next one must see it
	finally:
		frappe.db.sql("select release_lock(%s)", key)


def lock_bill(invoice):
	frappe.db.sql("select name from `tabPOS Invoice` where name = %s for update", invoice)


def send(pr, still_due):
	"""Submit `pr`, which asks the gateway. `still_due` says whether the amount still fits once the bill is locked again."""
	if pr.is_new():
		pr.insert(ignore_permissions=True)
	asks_guest = pr.payment_channel == "Phone"
	if asks_guest:
		_tell_managers(pr, _(
			"The guest was asked to pay {0} online for bill {1}, and the payment gateway did not answer. Look there whether the "
			"money came in, then close this. Until then the bill cannot be closed. If it was paid, enter it at the till."
		).format(pr.get_formatted("grand_total"), pr.reference_name))
		frappe.db.commit()
		lock_bill(pr.reference_name)
		if not still_due():
			_drop(pr.name)
			return False
	try:
		pr.submit()
	except Exception:
		frappe.db.rollback()
		if frappe.db.exists(REQUEST, pr.name) and (not asks_guest or _refused(pr.name)):
			_drop(pr.name)
		frappe.db.commit()
		raise
	_drop_todos(pr.name)
	return True


def _refused(request):
	"""True when the gateway said no. A request it accepted, or an unknown answer, may still bring money."""
	if frappe.db.get_value(REQUEST, request, "status") != "Draft":
		return False
	answers = frappe.get_all("Integration Request", filters={"reference_doctype": REQUEST, "reference_docname": request},
		pluck="error")
	return bool(answers) and all(error and error.strip() != "null" for error in answers)  # no error is logged as null


def _drop(request):
	if frappe.db.get_value(REQUEST, request, "status") == "Draft":
		frappe.db.set_value(REQUEST, request, {"docstatus": 2, "status": "Cancelled"})
	_drop_todos(request)


def drop_unsent(invoice):
	"""Requests that never reached a guest, or that a manager has dealt with."""
	for request in _drafts(invoice):
		_drop(request)


# no answer ---------------------------------------------------------------------------------------------------------------


def _drafts(invoice):
	return frappe.get_all(REQUEST, filters={"reference_doctype": "POS Invoice", "reference_name": invoice, "docstatus": 0,
		"status": "Draft"}, pluck="name")


def unanswered(invoice):
	"""The request for this bill the gateway never answered and no manager has dealt with, or None."""
	drafts = _drafts(invoice)
	todos = frappe.get_all("ToDo", filters={"reference_type": REQUEST, "reference_name": ["in", drafts]},
		fields=["reference_name", "status"]) if drafts else []
	done = {todo.reference_name for todo in todos if todo.status != "Open"}
	return next((todo.reference_name for todo in todos if todo.reference_name not in done), None)


def check_answered(bill):
	"""Before a bill is closed: the guest may have paid a request that was never answered."""
	request = unanswered(bill.name)
	if request:
		frappe.throw(
			_("The guest was asked to pay bill {0} online ({1}), and the payment gateway did not answer. So that the guest does "
			"not pay twice, a URY Manager of this branch (or the Administrator) must check the gateway, then close the ToDo for "
			"this request in Desk.").format(bill.name, request),
			title=_("Online Payment Not Checked"),
		)


def _tell_managers(pr, text):
	branch = frappe.db.get_value("POS Invoice", pr.reference_name, "branch")
	users = frappe.get_all("URY User", filters={"parenttype": "Branch", "parent": branch}, pluck="user") if branch else []
	managers = frappe.get_all("Has Role", filters={"parenttype": "User", "parent": ["in", users], "role": MANAGER_ROLE},
		pluck="parent") if users else []
	for user in sorted(set(managers)) or ["Administrator"]:
		frappe.get_doc({"doctype": "ToDo", "status": "Open", "priority": "High", "allocated_to": user, "description": text,
			"reference_type": REQUEST, "reference_name": pr.name}).insert(ignore_permissions=True)


def _drop_todos(request):
	frappe.db.delete("ToDo", {"reference_type": REQUEST, "reference_name": request})
	frappe.db.set_value(REQUEST, request, "_assign", None, update_modified=False)


# money received ----------------------------------------------------------------------------------------------------------


def reference(request):
	return f"payment_request:{request}"


def received(invoice):
	"""Paid requests that are not a row of the bill (yet). Also a draft or a cancelled one: a guest can answer late."""
	booked = {row.reference_no for row in online_rows(invoice)}
	return flt(sum(
		flt(row.grand_total) - flt(row.outstanding_amount)
		for row in frappe.get_all(REQUEST, filters={"reference_doctype": "POS Invoice", "reference_name": invoice.name,
			"status": ["in", ["Paid", "Partially Paid"]]}, fields=["name", "grand_total", "outstanding_amount"])
		if reference(row.name) not in booked
	))


def book_paid(invoice):
	"""Add paid requests that could not be added to the bill when the gateway reported them."""
	names = frappe.get_all(REQUEST, filters={"reference_doctype": "POS Invoice", "reference_name": invoice, "status": "Paid"},
		pluck="name")
	if not names:
		return
	booked = frappe.get_all("Sales Invoice Payment", filters={"parenttype": "POS Invoice", "parent": invoice,
		"reference_no": ["in", [reference(name) for name in names]]}, pluck="reference_no")
	for name in names:
		if reference(name) in booked:
			continue
		bill = frappe.get_doc("POS Invoice", invoice, for_update=True)
		if bill.docstatus == 0:
			run_isolated("Online payment not added to the bill", _book, frappe.get_doc(REQUEST, name), bill)


def _book(pr, bill):
	if any(row.reference_no == reference(pr.name) for row in bill.payments):
		return
	mode = frappe.db.sql(
		"""select m.name from `tabMode of Payment` m join `tabMode of Payment Account` a on a.parent = m.name
		where m.type = 'Phone' and a.company = %s and a.default_account = %s order by m.name limit 1""",
		(bill.company, pr.payment_account),
	)
	if not mode:
		raise frappe.ValidationError(f"No Phone mode of payment on {pr.payment_account}")
	# Only the empty placeholder goes.
	bill.set("payments", [row for row in bill.payments if row.reference_no or flt(row.amount)])
	amount = flt(pr.grand_total)
	bill.append("payments", {"mode_of_payment": mode[0][0], "account": pr.payment_account, "amount": amount,
		"base_amount": amount * (flt(bill.conversion_rate) or 1), "reference_no": reference(pr.name)})
	bill.flags.ignore_permissions = True
	bill.flags.ignore_payment_sync = True
	bill.save()
