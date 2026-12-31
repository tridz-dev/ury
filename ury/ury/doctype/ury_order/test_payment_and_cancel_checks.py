"""make_invoice() takes only a POS Profile of the bill's branch, and a paid bill
is cancelled only by a manager, with a reason, before its shift closes.

Mock-based, matching the other cancel_order tests in test_ury_order.py. The
standard Frappe cancel routes are covered in test_standard_cancel.py.
"""

from unittest.mock import MagicMock, patch

import frappe
from frappe.tests.utils import FrappeTestCase

from ury.ury.doctype.ury_order.ury_order import (
	_check_payment_profile,
	_prepare_invoice_for_payment,
	can_cancel_order,
	cancel_kot,
	cancel_order,
)
from ury.ury.utils.refund_access import PAID_CANCEL_ROLES

ORDER = "ury.ury.doctype.ury_order.ury_order"
ACCESS = "ury.ury.utils.refund_access"


def _bill(docstatus=1, consolidated_invoice=None, branch="Branch A"):
	doc = MagicMock()
	doc.name = "POS-INV-001"
	doc.branch = branch
	doc.docstatus = docstatus
	doc.consolidated_invoice = consolidated_invoice
	doc.restaurant_table = None
	doc.custom_merged_pos_invoice = None
	return doc


class TestPaymentProfile(FrappeTestCase):
	def check(self, profile_branch, saved_branch="Branch A"):
		branches = {"POS Invoice": saved_branch, "POS Profile": profile_branch}
		with patch(f"{ORDER}.frappe.db.get_value", side_effect=lambda doctype, *a: branches[doctype]):
			_check_payment_profile("Profile", _bill(docstatus=0, branch="Branch B"))

	def test_profile_of_the_bills_branch_is_accepted(self):
		self.check("Branch A")

	def test_profile_of_another_branch_is_refused(self):
		# The loaded bill says Branch B, as it does when a Branch B user pays it.
		with self.assertRaises(frappe.PermissionError):
			self.check("Branch B")

	def test_a_payment_asks_for_it(self):
		with patch(f"{ORDER}.frappe.get_value", return_value=("Take Away", 0)), patch(
			f"{ORDER}.get_order_invoice", return_value=_bill(docstatus=0)
		), patch(f"{ORDER}._check_payment_profile", side_effect=frappe.PermissionError) as check:
			with self.assertRaises(frappe.PermissionError):
				_prepare_invoice_for_payment("Profile", invoice="POS-INV-001")
		self.assertEqual(check.call_args.args[0], "Profile")


@patch(f"{ORDER}.release_order_reservations")
@patch(f"{ORDER}.cancel_kot")
@patch(f"{ORDER}.lock_tables")
@patch(f"{ORDER}.paid_by_payment_request", return_value=0)
@patch(f"{ORDER}.paid_online", return_value=0)
@patch(f"{ACCESS}.refund_roles", return_value=PAID_CANCEL_ROLES)
@patch(f"{ACCESS}._tills", return_value=[("Profile", "Branch A")])
@patch(f"{ACCESS}.may_use_branch", return_value=True)
@patch(f"{ORDER}.may_use_branch", return_value=True)
@patch(f"{ORDER}.frappe.has_permission", return_value=True)
class TestCancelPaidBill(FrappeTestCase):
	def cancel(self, bill, roles, reason="wrong bill", in_closing=False):
		with patch(f"{ORDER}.frappe.session", frappe._dict(user="staff@example.com")), patch(f"{ORDER}.frappe.get_doc", return_value=bill), patch(
			f"{ORDER}.frappe.get_roles", return_value=roles
		), patch(f"{ORDER}.frappe.db.exists", side_effect=lambda doctype, *a: doctype == in_closing):
			cancel_order(bill.name, reason)

	def assert_refused(self, bill, roles, error=frappe.PermissionError, **kwargs):
		with self.assertRaises(error):
			self.cancel(bill, roles, **kwargs)
		bill.cancel.assert_not_called()

	def test_cashier_cannot_cancel_a_paid_bill(self, *mocks):
		self.assert_refused(_bill(), ["URY Cashier"])
		mocks[-2].assert_not_called()  # cancel_kot

	def test_manager_cancels_a_paid_bill(self, *_):
		for role in ("URY Manager", "Restaurant Manager", "Accounts Manager"):
			bill = _bill()
			self.cancel(bill, [role])
			bill.cancel.assert_called_once()

	def test_cashier_still_cancels_an_unpaid_order(self, *_):
		bill = _bill(docstatus=0)
		with patch(f"{ORDER}._fill_full_payment"):
			self.cancel(bill, ["URY Cashier"])
		bill.cancel.assert_called_once()

	def test_the_closing_is_told_whether_the_bill_was_paid(self, *_):
		for docstatus in (0, 1):
			bill = _bill(docstatus=docstatus)
			with patch(f"{ORDER}._fill_full_payment"):
				self.cancel(bill, ["URY Manager"])
			self.assertIs(bill.flags.ury_cancel_unpaid, docstatus == 0)

	def test_reason_is_required(self, *_):
		for reason in ("", "  ", None):
			self.assert_refused(_bill(), ["URY Manager"], error=frappe.ValidationError, reason=reason)

	def test_consolidated_bill_cannot_be_cancelled(self, *_):
		self.assert_refused(_bill(consolidated_invoice="SINV-1"), ["URY Manager"])

	def test_bill_in_a_closed_shift_cannot_be_cancelled(self, *_):
		self.assert_refused(_bill(), ["URY Manager"], in_closing="POS Invoice Reference")

	def test_a_bill_in_a_cashier_closing_or_with_a_return_says_why(self, *_):
		for doctype, text in (("Sub POS Invoices", "cashier closing"), ("POS Invoice", "has a return")):
			with self.assertRaisesRegex(frappe.PermissionError, text):
				self.cancel(_bill(), ["URY Manager"], in_closing=doctype)

	def offered(self, bill, role):
		with patch(f"{ORDER}.frappe.get_doc", return_value=bill), patch(
			f"{ORDER}.frappe.db.exists", return_value=False
		), patch(f"{ORDER}.frappe.get_roles", return_value=[role]), patch(
			f"{ORDER}.frappe.session", frappe._dict(user="staff@example.com")
		):
			return can_cancel_order(bill.name)

	def test_screens_are_told_the_same(self, *_):
		self.assertIs(self.offered(_bill(), "URY Cashier"), False)
		self.assertIs(self.offered(_bill(), "URY Manager"), True)
		self.assertIs(self.offered(_bill(docstatus=0), "URY Cashier"), True)
		self.assertIs(self.offered(_bill(docstatus=2), "URY Manager"), False)

	def test_cancel_is_not_offered_without_ticket_permission(self, has_permission, *_):
		has_permission.side_effect = lambda doctype, *a, **k: doctype != "URY KOT"
		self.assertIs(self.offered(_bill(), "Accounts Manager"), False)

	def test_a_listed_role_without_the_cancel_right_is_not_offered_cancel(self, has_permission, *mocks):
		mocks[3].return_value = {"Shift Lead"}  # refund_roles
		self.assertIs(self.offered(_bill(), "Shift Lead"), True)
		for missing in ("POS Invoice", "URY KOT"):
			has_permission.side_effect = lambda doctype, *a, **k: doctype != missing
			self.assertIs(self.offered(_bill(), "Shift Lead"), False)
			self.assert_refused(_bill(), ["Shift Lead"])

	def test_cancel_is_not_offered_in_another_branch(self, _perm, may_use_branch, *_):
		may_use_branch.return_value = False
		self.assertIs(self.offered(_bill(), "URY Manager"), False)

	def test_an_open_order_with_online_money_is_offered_to_a_manager_only(self, _perm, _branch, _access, _tills, _roles, paid_online, *_):
		paid_online.return_value = 40
		self.assertIs(self.offered(_bill(docstatus=0), "URY Cashier"), False)
		self.assertIs(self.offered(_bill(docstatus=0), "URY Manager"), True)

	def test_cancel_is_not_offered_when_the_online_money_is_unknown(self, _perm, _branch, _access, _tills, _roles, paid_online, *_):
		paid_online.side_effect = lambda bill: frappe.throw("Could not check the online payment")
		with patch(f"{ORDER}.frappe.clear_last_message") as clear:
			self.assertIs(self.offered(_bill(docstatus=0), "URY Manager"), False)
		clear.assert_called_once()


class TestCancelTickets(FrappeTestCase):
	@patch(f"{ORDER}.process_items_for_cancel_kot")
	@patch(f"{ORDER}.frappe.db.get_list", return_value=[frappe._dict(name="KOT-001")])
	@patch(f"{ORDER}.frappe.db.exists", return_value=True)
	def test_tickets_are_cancelled_without_asking_for_rights_again(self, _exists, _list, _process):
		bill, profile, kot = _bill(docstatus=0), MagicMock(custom_kot_naming_series="KOT-"), MagicMock()
		bill.items = []
		kot.flags = frappe._dict()
		docs = {"POS Invoice": bill, "POS Profile": profile, "URY KOT": kot}
		with patch(f"{ORDER}.frappe.get_doc", side_effect=lambda doctype, name: docs[doctype]):
			cancel_kot(bill.name)

		self.assertTrue(kot.flags.ignore_permissions)
		kot.save.assert_called_once()
