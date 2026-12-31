# Copyright (c) 2023, Tridz Technologies Pvt. Ltd. and contributors
# See license.txt

"""Payments that sync_merged_invoice() writes on the other bill of a merged pair.

Runs when a merged bill is saved or submitted outside make_invoice(), such as
from Desk. Mock-based, no database writes.
"""

import unittest
from unittest.mock import patch

import frappe

from ury.ury.hooks.ury_pos_invoice import before_validate, check_online_payment, sync_merged_invoice

MODULE = "ury.ury.hooks.ury_pos_invoice"


class _Bill(frappe._dict):
	def __init__(self, name, total, payments, docstatus=0, previous=None):
		super().__init__(
			name=name,
			docstatus=docstatus,
			rounded_total=total,
			grand_total=total,
			payments=[frappe._dict(mode_of_payment=m, amount=a) for m, a in payments],
			paid_amount=sum(a for _m, a in payments),
			invoice_printed=1,
			custom_merged_pos_invoice="OTHER",
			flags=frappe._dict(),
		)
		self["_previous"] = previous
		self["saved"] = self["submitted"] = 0

	def get_doc_before_save(self):
		return self["_previous"]

	def precision(self, fieldname):
		return 2

	def set(self, key, value):
		self[key] = value

	def append(self, key, value):
		self[key].append(frappe._dict(value))

	def save(self, **kwargs):
		self["saved"] += 1

	def submit(self):
		self["submitted"] += 1
		self["docstatus"] = 1

	@property
	def split(self):
		return [(p.mode_of_payment, p.amount) for p in self.payments]


class TestSyncMergedInvoicePayments(unittest.TestCase):
	def sync(self, doc, target):
		with (
			patch(f"{MODULE}.frappe.get_doc", return_value=target),
			patch(f"{MODULE}.frappe.db.exists", return_value=True),
			patch(f"{MODULE}.publish_to_branch"),
			patch(f"{MODULE}.frappe.log_error") as log_error,
		):
			sync_merged_invoice(doc)
		log_error.assert_not_called()

	def test_mixed_payment_pays_the_other_bill_once(self):
		target = _Bill("OTHER", 400, [])
		self.sync(_Bill("A", 600, [("Cash", 300), ("Card", 300)]), target)
		self.assertEqual(target.split, [("Cash", 200), ("Card", 200)])
		self.assertEqual(target.paid_amount, 400)

	def test_rounding_stays_within_the_total(self):
		target = _Bill("OTHER", 100, [])
		self.sync(_Bill("A", 300, [("Cash", 100), ("Card", 100), ("UPI", 100)]), target)
		self.assertEqual(target.split, [("Cash", 33.33), ("Card", 33.33), ("UPI", 33.34)])

	def test_rounding_disabled_uses_the_grand_total(self):
		target = _Bill("OTHER", 40.5, [])
		target.rounded_total = 0
		self.sync(_Bill("A", 60, [("Cash", 60)]), target)
		self.assertEqual(target.split, [("Cash", 40.5)])

	def test_submitting_a_pos_draft_keeps_its_split(self):
		payments = [("Cash", 500), ("Card", 1)]
		doc = _Bill("A", 498, payments, docstatus=1, previous=_Bill("A", 498, payments))
		target = _Bill("OTHER", 499, [("Card", 499)])
		self.sync(doc, target)
		self.assertEqual(target.split, [("Card", 499)])
		self.assertEqual(target.submitted, 1)

	def test_changed_payment_is_mirrored_again(self):
		doc = _Bill("A", 498, [("Card", 498)], previous=_Bill("A", 498, [("Cash", 498)]))
		target = _Bill("OTHER", 499, [("Cash", 499)])
		self.sync(doc, target)
		self.assertEqual(target.split, [("Card", 499)])

	def test_submitted_bill_is_not_paid_again(self):
		doc = _Bill("A", 498, [("Card", 498)], docstatus=1)
		target = _Bill("OTHER", 499, [("Cash", 499)], docstatus=1)
		self.sync(doc, target)
		self.assertEqual(target.split, [("Cash", 499)])


ONLINE = "urysquare:PAY-1"


def _bill(name, total, rows, **kwargs):
	"""A merged bill; a row is (mode, amount) or (mode, amount, reference)."""
	bill = _Bill(name, total, [row[:2] for row in rows], **kwargs)
	for payment, row in zip(bill.payments, rows, strict=True):
		payment.reference_no = row[2] if len(row) > 2 else None
	return bill


class TestSyncMergedInvoiceOnlinePayment(unittest.TestCase):
	"""Money paid online belongs to one bill of the pair (RS-01)."""

	sync = TestSyncMergedInvoicePayments.sync

	def submit(self, doc, target, held=None, partial=0):
		hooks = {"return_value": ["held"] if held is not None else []}
		with (
			patch(f"{MODULE}.frappe.get_doc", return_value=target),
			patch(f"{MODULE}.frappe.db.exists", return_value=True),
			patch(f"{MODULE}.frappe.db.get_value", return_value=partial),
			patch(f"{MODULE}.frappe.get_cached_value", side_effect=lambda dt, mode, field: "Cash" if mode == "Cash" else "Bank"),
			patch("ury.ury.utils.online_payments.frappe.get_hooks", **hooks),
			patch("ury.ury.utils.online_payments.frappe.get_attr", return_value=lambda refs: {ONLINE: held}),
			patch(f"{MODULE}.check_answered"),  # bills without Payment Requests; test_pay_online covers the check itself
		):
			doc.docstatus = 1
			before_validate(doc, "before_validate")
			check_online_payment(doc)

	def test_online_payment_does_not_pay_the_other_bill(self):
		target = _bill("OTHER", 400, [])
		self.sync(_bill("A", 600, [("Online", 600, ONLINE)]), target)
		self.assertEqual((target.split, target.paid_amount), ([], 0))

	def test_saving_the_other_bill_keeps_the_online_payment(self):
		target = _bill("OTHER", 400, [("Online", 400, ONLINE)])
		self.sync(_bill("A", 600, [("Cash", 600)]), target)
		self.assertEqual(target.split, [("Online", 400)])
		self.assertEqual(target.payments[0].reference_no, ONLINE)

	def test_after_a_refund_neither_bill_is_changed(self):
		# The row stays on the bill when the money goes back.
		target = _bill("OTHER", 400, [])
		self.sync(_bill("A", 600, [("Online", 600, ONLINE)], previous=_bill("A", 600, [])), target)
		self.assertEqual(target.split, [])

	def fails(self, doc, target, error):
		with (
			patch.object(type(target), "submit", side_effect=error),
			patch(f"{MODULE}.frappe.get_doc", return_value=target),
			patch(f"{MODULE}.frappe.db.exists", return_value=True),
			patch(f"{MODULE}.publish_to_branch"),
			patch(f"{MODULE}.frappe.log_error") as self.log,
		):
			sync_merged_invoice(doc)

	def test_both_bills_close_or_none(self):
		busy = (frappe.TimestampMismatchError, frappe.QueryDeadlockError, frappe.QueryTimeoutError)
		for error in busy:
			with self.assertRaises(error):
				self.fails(_bill("A", 600, [("Cash", 600)], docstatus=1), _bill("OTHER", 400, [("Cash", 400)]), error)
		online = [("Online", 400, ONLINE)]
		for rows, other in ((online, []), ([("Cash", 400)], online)):
			with self.assertRaises(frappe.ValidationError):
				self.fails(_bill("A", 400, rows, docstatus=1), _bill("OTHER", 400, other), frappe.ValidationError)

	def test_other_failures_do_not_stop_a_bill_without_online_money(self):
		doc = _bill("A", 600, [("Cash", 600)], docstatus=1)
		self.fails(doc, _bill("OTHER", 400, [("Cash", 400)]), frappe.ValidationError)
		self.log.assert_called_once()

	def test_submit_is_refused_while_the_other_bill_is_unpaid(self):
		for doc, other in (
			(_bill("A", 600, [("Online", 600, ONLINE)]), _bill("OTHER", 400, [("Cash", 0)])),
			(_bill("A", 600, [("Cash", 600)]), _bill("OTHER", 400, [("Online", 150, ONLINE)])),
		):
			with self.assertRaises(frappe.ValidationError):
				self.submit(doc, other)

	def test_submit_is_refused_after_a_refund(self):
		online, cash = [("Online", 400, ONLINE)], [("Cash", 400)]
		for held in (0, 150):
			for rows, other in ((online, cash), (cash, online)):
				with self.assertRaises(frappe.ValidationError):
					self.submit(_bill("A", 400, rows), _bill("OTHER", 400, other), held=held)

	def test_submit_passes_when_both_bills_are_paid(self):
		doc = _bill("A", 600, [("Online", 600, ONLINE)])
		self.submit(doc, _bill("OTHER", 400, [("Cash", 400)]), held=600)
		self.submit(doc, _bill("OTHER", 400, [("Cash", 0)], docstatus=1), held=600)  # already closed
		self.submit(doc, _bill("OTHER", 400, []), partial=1)
		other = _bill("OTHER", 400, [])
		other.write_off_amount = 400
		self.submit(doc, other)

	def test_bills_without_an_online_payment_are_not_checked(self):
		self.submit(_bill("A", 600, [("Cash", 600)]), _bill("OTHER", 400, []))
