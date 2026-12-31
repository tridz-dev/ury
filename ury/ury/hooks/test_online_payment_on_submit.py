"""An online payment is checked however the bill is saved or submitted: Desk, REST or ERPNext's own POS (UB-18)."""

import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.loyalty.tests.utils import FakeDoc
from ury.ury.doctype.ury_order import ury_order
from ury.ury.hooks import ury_pos_invoice as hooks
from ury.ury.utils import branch_access

ONLINE = "urysquare:PAY-1"


class Bill(FakeDoc):
	def get_doc_before_save(self):
		return self.get("before")


def row(mode, amount, reference=None):
	return frappe._dict(mode_of_payment=mode, amount=amount, reference_no=reference)


def bill(payments, total=184.0, **values):
	return Bill(
		dict(name="POS-1", grand_total=total, rounded_total=total, payments=payments, docstatus=0, pos_profile="Till 1",
			branch="Branch 1", change_amount=0) | values
	)


PAID = ("Card", 184.0, ONLINE)


class TestSubmit(unittest.TestCase):
	"""Runs URY's document events in the order of a real submit, without ERPNext's part."""

	def setUp(self):
		# read before frappe is replaced: without the rounding setting flt() answers 0 for every amount
		frappe.get_system_settings("rounding_method")
		self.held, self.user, self.roles, self.till_branch, self.docs = None, "cashier@example.com", ["URY Cashier"], "Branch 1", {}
		profile = lambda dt, name: frappe._dict(  # noqa: E731
			name=name, branch=self.till_branch, role_allowed_for_billing=[frappe._dict(role="URY Cashier")])
		others = ("calculate_and_set_times", "validate_invoice_print", "ro_reload_submit", "set_commission_attribution",
			"apply_disposable_items", "validate_invoice", "validate_customer", "validate_price_list")
		# whatever else validate() runs is not under test
		for name in {n for n in hooks.validate.__code__.co_names if n != "check_online_rows_kept"} | set(others[:5]):
			self.start(patch.object(hooks, name))
		self.start(patch.object(frappe, "get_roles", side_effect=lambda *a: self.roles))
		self.start(patch.object(frappe, "session", frappe._dict(user=self.user)))
		self.start(patch.object(frappe, "db", MagicMock(get_value=MagicMock(side_effect=self.value))))
		self.start(patch.object(frappe, "get_cached_doc", side_effect=profile))
		self.start(patch.object(frappe, "get_doc", side_effect=lambda dt, name: self.docs[name]))
		self.start(patch.object(frappe, "get_all", return_value=["Branch 1"]))
		self.start(patch.object(branch_access, "get_permitted_documents", return_value=[]))
		self.start(patch.object(frappe, "get_cached_value", side_effect=lambda dt, mode, f: "Cash" if mode == "Cash" else "Bank"))
		self.start(patch.object(frappe, "log_error"))
		# a bill without Payment Requests; test_pay_online covers the check itself
		self.start(patch.object(hooks, "check_answered"))
		self.start(patch.object(frappe, "get_hooks", side_effect=lambda *a, **k: ["held"] if self.held is not None else []))
		self.start(patch.object(frappe, "get_attr", side_effect=lambda path: lambda refs: {ONLINE: self.held}))

	def start(self, patcher):
		self.addCleanup(patcher.stop)
		return patcher.start()

	def value(self, doctype, name, fieldname=None, *args, **kwargs):
		return "Till 1" if fieldname == "pos_profile" else 0

	def save(self, doc, before=None):
		doc.before = before
		hooks.before_validate(doc, "before_validate")
		hooks.validate(doc, "validate")

	def submit(self, doc, before=None):
		doc.docstatus = 1
		self.save(doc, before)
		hooks.before_submit(doc, "before_submit")

	def refused(self, words, doc, before=None, error=frappe.ValidationError, step=None):
		with self.assertRaisesRegex(error, words):
			(step or self.submit)(doc, before)

	def rows(self, doc):
		return [(p.mode_of_payment, p.amount) for p in doc.payments]

	def test_a_held_online_payment_cannot_be_dropped_or_lowered(self):
		for payments in ([row("Cash", 184.0)], [row("Card", 184.0)], [row("Card", 100.0, ONLINE), row("Cash", 84.0)], []):
			for step in (self.save, self.submit):
				self.refused("cannot be removed or lowered", bill(payments), bill([row(*PAID)]), step=step)

	def test_a_refunded_one_can(self):
		self.held = 0
		self.save(bill([row("Cash", 184.0)]), bill([row(*PAID)]))
		self.held = 100
		self.save(bill([row("Card", 100.0, ONLINE)]), bill([row(*PAID)]))
		self.refused("cannot be removed", bill([row("Card", 99.0, ONLINE)]), bill([row(*PAID)]), step=self.save)

	def test_other_changes_to_a_prepaid_order_are_saved(self):
		for total in (160.0, 184.0, 250.0):
			self.save(bill([row(*PAID)], total), bill([row(*PAID)]))
		self.save(bill([row("Card", 200.0, ONLINE)]), bill([row(*PAID)]))
		self.save(bill([row("Cash", 5.0)]), bill([row("Cash", 184.0)]))

	def test_the_full_amount_is_not_taken_twice(self):
		self.refused("already paid online", bill([row(*PAID), row("Cash", 184.0)]))
		self.refused("already paid online", bill([row(*PAID), row("UPI", 1.0)]))
		self.submit(bill([row(*PAID), row("Cash", 0)]))
		self.submit(bill([row(*PAID), row("Cash", 30.0)], 204.0))

	def test_a_bill_reduced_after_paying_is_closed_only_after_the_refund(self):
		self.held = 184
		self.refused("Refund 24.0", bill([row(*PAID)], 160.0))
		self.held = 160
		doc = bill([row(*PAID), row("Cash", 0)], 160.0)
		self.submit(doc, bill([row(*PAID)], 160.0))
		self.assertEqual(self.rows(doc), [("Card", 160.0), ("Cash", 0)])

	def test_a_refunded_bill_is_closed_only_with_other_money(self):
		self.held = 0
		self.refused("was refunded", bill([row(*PAID)]))
		doc = bill([row(*PAID), row("Cash", 184.0)])
		self.submit(doc)
		self.assertEqual(self.rows(doc), [("Cash", 184.0)])

	def test_nothing_is_closed_while_the_amount_is_unknown(self):
		self.held = "abc"
		self.refused("Could not check", bill([row(*PAID)]))

	def test_refunded_money_is_not_copied_to_the_merged_bill(self):
		self.held = 0
		self.docs = {"POS-2": bill([], 50.0, name="POS-2")}
		self.refused("still has 50.0 to pay", bill([row(*PAID), row("Cash", 184.0)], custom_merged_pos_invoice="POS-2"))

	def test_an_offer_priced_lower_while_closing_stops_the_submit(self):
		for name in ("sync_merged_invoice", "release_merged_tables"):
			self.start(patch.object(hooks, name))
		doc = bill([row(*PAID)])
		self.submit(doc)
		hooks.on_submit(doc, "on_submit")
		frappe.db.after_rollback.add.assert_not_called()

		doc.update(discount_amount=24.0, grand_total=160.0, rounded_total=160.0)  # another app's before_submit
		with self.assertRaisesRegex(frappe.ValidationError, "160.0 is due, but 184.0 was paid.*24.0"):
			hooks.on_submit(doc, "on_submit")
		# After the rollback the draft gets the new total, so it closes once 24 is refunded.
		draft = self.docs["POS-1"] = MagicMock(docstatus=0)
		self.start(patch.object(frappe, "get_doc", return_value=draft))
		frappe.db.after_rollback.add.call_args.args[0]()
		self.assertEqual(draft.update.call_args.args[0]["discount_amount"], 24.0)
		draft.save.assert_called_once()

	def test_change_and_plain_bills_are_not_mistaken_for_too_much(self):
		for name in ("sync_merged_invoice", "release_merged_tables"):
			self.start(patch.object(hooks, name))
		hooks.on_submit(bill([row(*PAID), row("Cash", 50.0)], 204.0, change_amount=30.0), "on_submit")
		hooks.on_submit(bill([row("Cash", 500.0)]), "on_submit")

	def test_cancelling_a_draft_and_returning_a_bill_are_not_checked(self):
		self.held, self.roles = 184, ["URY Captain"]
		self.start(patch.object(hooks, "check_refund_access"))  # its own test: test_refund_access
		for values in ({"flags": frappe._dict(ury_cancel_order=True)}, {"is_return": 1}):
			self.submit(bill([row("Cash", 184.0)], **values), bill([row(*PAID)]))

	def test_the_merged_bill_is_checked_with_the_first(self):
		self.docs = {"POS-2": bill([row("Card", 60.0, "urysquare:PAY-2")], 50.0, name="POS-2")}
		self.refused("for bill POS-2, but only 50.0 is due. Refund 10.0", bill([row("Cash", 184.0)], custom_merged_pos_invoice="POS-2"))
		# Submitted by the sync: the change stands on the other bill, the check there covered both.
		self.addCleanup(frappe.flags.pop, "in_bill_merge_sync", None)
		frappe.flags.in_bill_merge_sync = True
		self.submit(bill([row(*PAID), row("Cash", 20.0)]))

	def test_only_billing_roles_submit_a_bill_of_a_ury_till(self):
		cash = lambda **values: bill([row("Cash", 184.0)], **values)  # noqa: E731
		self.submit(cash())
		self.roles = ["URY Captain"]
		self.refused("not allowed to take payment", cash(), error=frappe.PermissionError)
		self.till_branch = None  # not a URY till
		self.submit(cash())

	def test_a_bill_without_an_online_payment_is_left_alone(self):
		self.held = "abc"
		doc = bill([row("Card", 500.0), row("Cash", 10.0)])
		self.submit(doc, bill([row("Cash", 184.0)]))
		self.assertEqual(self.rows(doc), [("Card", 500.0), ("Cash", 10.0)])


class TestEventsAreWired(unittest.TestCase):
	def test_document_events(self):
		from ury import hooks as app

		events = app.doc_events["POS Invoice"]
		self.assertEqual(events["before_validate"][0], "ury.ury.hooks.ury_pos_invoice.before_validate")
		self.assertEqual(events["validate"], "ury.ury.hooks.ury_pos_invoice.validate")
		self.assertEqual(events["before_submit"][0], "ury.ury.hooks.ury_pos_invoice.before_submit")


if __name__ == "__main__":
	unittest.main()
