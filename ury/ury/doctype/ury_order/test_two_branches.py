"""A user who works in two branches may act on the records of both.

`getBranch()` names one of a user's branches. Checks that ask "may this user act
on this record" must look at all of them, and still refuse everyone else.
"""

from unittest.mock import patch

import frappe

from ury.ury.api.self_ordering import add_customer_items
from ury.ury.api.ury_kot_display import require_cancel_kot_access
from ury.ury.api.ury_kot_execution_service import ExecutionError, _require_kot_branch_scope
from ury.ury.doctype.ury_order import test_open_bill
from ury.ury.doctype.ury_order.ury_order import (
	_refuse_other_branch_profile,
	cancel_order,
	get_order_invoice,
	get_table_order_context,
	split_bill,
)
from ury.ury_pos.api import getPosInvoiceItems

MANAGER = "two-branch-manager@ury.test"
CASHIER = "one-branch-cashier@ury.test"
NOBODY = "no-branch-manager@ury.test"


class TestTwoBranches(test_open_bill.TestOpenBill):
	def setUp(self):
		super().setUp()
		self.open_shift(self.b)
		users = {MANAGER: ("URY Manager", [self.a, self.b]), CASHIER: ("URY Cashier", [self.a]),
			NOBODY: ("URY Manager", [])}
		for email, (role, restaurants) in users.items():
			if not frappe.db.exists("User", email):
				frappe.get_doc({
					"doctype": "User", "email": email, "first_name": email.split("@")[0],
					"send_welcome_email": 0,
				}).insert(ignore_permissions=True)
			frappe.get_doc("User", email).add_roles(role)
			frappe.db.delete("URY User", {"user": email, "parenttype": "Branch"})
			for restaurant in restaurants:
				branch = frappe.get_doc("Branch", restaurant["branch"])
				branch.append("user", {"user": email})
				branch.save(ignore_permissions=True)
		for restaurant in (self.a, self.b):
			profile = frappe.get_doc("POS Profile", restaurant["pos_profile"])
			for table, role in (("role_allowed_for_billing", "URY Cashier"),
					("role_allowed_for_billing", "URY Manager"), ("transfer_role_permissions", "URY Manager")):
				if role not in [row.role for row in profile.get(table) or []]:
					profile.append(table, {"role": role})
			profile.flags.ignore_validate = profile.flags.ignore_mandatory = True
			profile.save(ignore_permissions=True)
		frappe.db.commit()
		self.addCleanup(frappe.set_user, "Administrator")

	def open_shift(self, restaurant):
		filters = {"pos_profile": restaurant["pos_profile"], "status": "Open", "docstatus": 1}
		for name in frappe.get_all("POS Opening Entry", filters=filters, pluck="name"):
			frappe.db.set_value("POS Opening Entry", name, {
				"period_start_date": frappe.utils.now_datetime(), "posting_date": frappe.utils.today()})
		if not frappe.db.exists("POS Opening Entry", filters):
			entry = frappe.get_doc({
				"doctype": "POS Opening Entry", "pos_profile": restaurant["pos_profile"],
				"company": self.company, "branch": restaurant["branch"], "user": "Administrator",
				"period_start_date": frappe.utils.now_datetime(), "posting_date": frappe.utils.today(),
				"balance_details": [{"mode_of_payment": self.mode_of_payment, "opening_amount": 0}],
			})
			entry.flags.ignore_mandatory = True
			entry.insert(ignore_permissions=True)
			entry.submit()

	def bill_in(self, restaurant, printed=False):
		"""A draft bill of two dishes in `restaurant`."""
		raw = self.open_real_session(restaurant, table=True)[0]
		with patch("ury.ury.api.self_ordering.kot_execute"):
			invoice = add_customer_items(raw, [{"item": restaurant["item"], "qty": 2}])["invoice"]
		self.addCleanup(frappe.db.delete, "POS Invoice", {"name": invoice})
		frappe.db.set_value("POS Invoice", invoice, "invoice_printed", int(printed))
		frappe.db.commit()
		# the next bill of this branch starts on its own
		self._close_fixture_sessions()
		return invoice

	def as_user(self, user):
		frappe.set_user(user)

	def split(self, invoice):
		row = frappe.db.get_value("POS Invoice Item", {"parent": invoice}, "name")
		return split_bill(invoice, [{"name": row, "qty": 1}])

	def test_manager_of_two_branches_cancels_on_both(self):
		for restaurant in (self.a, self.b):
			self.clear_tables()
			invoice = self.bill_in(restaurant)
			self.as_user(MANAGER)
			cancel_order(invoice, "test")
			self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "docstatus"), 2)
			self.as_user("Administrator")

	def test_manager_of_two_branches_splits_and_views_on_both(self):
		for restaurant in (self.a, self.b):
			invoice = self.bill_in(restaurant, printed=True)
			self.as_user(MANAGER)
			getPosInvoiceItems(invoice)
			self.split(invoice)
			self.as_user("Administrator")
			frappe.db.delete("POS Invoice", {"custom_split_from": invoice})
			frappe.db.delete("POS Invoice", {"name": invoice})
		for restaurant in (self.a, self.b):
			self.bill_in(restaurant)
			self.as_user(MANAGER)
			context = get_table_order_context(restaurant["table"])
			self.assertTrue(context["order"], restaurant["branch"])
			self.as_user("Administrator")
			frappe.db.delete("POS Invoice", {"restaurant_table": restaurant["table"], "docstatus": 0})

	def test_a_bill_without_a_table_keeps_its_branch(self):
		for restaurant in (self.a, self.b):
			invoice = self.bill_in(restaurant)
			frappe.db.set_value("POS Invoice", invoice, "restaurant_table", None)
			self.as_user(MANAGER)
			self.assertEqual(get_order_invoice(None, invoice, "Take Away").branch, restaurant["branch"])
			self.as_user("Administrator")
			frappe.db.delete("POS Invoice", {"name": invoice})

	def test_a_bill_without_a_table_takes_only_its_own_branch_profile(self):
		invoice = frappe._dict(branch=self.b["branch"])
		_refuse_other_branch_profile(invoice, self.b["pos_profile"])
		with self.assertRaises(frappe.PermissionError):
			_refuse_other_branch_profile(invoice, self.a["pos_profile"])

	def test_kitchen_checks_cover_both_branches(self):
		self.as_user(MANAGER)
		with patch.object(frappe, "has_permission", return_value=True):
			for restaurant in (self.a, self.b):
				_require_kot_branch_scope(restaurant["branch"])
				require_cancel_kot_access(frappe._dict(branch=restaurant["branch"]))

	def test_others_are_refused(self):
		invoice = self.bill_in(self.b, printed=True)
		for user in (CASHIER, NOBODY):
			self.as_user(user)
			for action in (lambda: cancel_order(invoice, "test"), lambda: self.split(invoice),
					lambda: getPosInvoiceItems(invoice)):
				with self.assertRaises((frappe.PermissionError, frappe.ValidationError)):
					action()
			with self.assertRaises(ExecutionError):
				_require_kot_branch_scope(self.b["branch"])
			with patch.object(frappe, "has_permission", return_value=True), self.assertRaises(frappe.PermissionError):
				require_cancel_kot_access(frappe._dict(branch=self.b["branch"]))
			self.as_user("Administrator")
		self.assertEqual(frappe.db.get_value("POS Invoice", invoice, "docstatus"), 0)


# TestOpenBill is used for its fixtures; its tests run in test_open_bill.
for _name in dir(test_open_bill.TestOpenBill):
	if _name.startswith("test_") and _name not in TestTwoBranches.__dict__:
		setattr(TestTwoBranches, _name, None)
