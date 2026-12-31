"""Only cash may be more than what is due: change is given from cash alone."""

import csv
from unittest.mock import patch

import frappe

from ury.ury.doctype.ury_order import test_open_bill, ury_order
from ury.ury.doctype.ury_order.ury_order import _check_left_to_collect, make_invoice

# names that say the opposite of the type: the type must decide
CARD, DRAWER = "Cash Card", "Till Drawer"
REFUSED = "Only cash can be more than what is due"


class _Bill(frappe._dict):
	def precision(self, field):
		return 2


class TestSplitCashOnly(test_open_bill.TestOpenBill):
	def setUp(self):
		super().setUp()
		company = self.company
		account = frappe.db.get_value("Account", {"company": company, "account_type": "Cash", "is_group": 0})
		for name, kind in ((CARD, "Bank"), (DRAWER, "Cash")):
			if not frappe.db.exists("Mode of Payment", name):
				frappe.get_doc({
					"doctype": "Mode of Payment", "mode_of_payment": name, "type": kind,
					"accounts": [{"company": company, "default_account": account}],
				}).insert(ignore_permissions=True)
		profile = frappe.get_doc("POS Profile", self.a["pos_profile"])
		for name in (CARD, DRAWER):
			if name not in [row.mode_of_payment for row in profile.payments]:
				profile.append("payments", {"mode_of_payment": name})
		profile.account_for_change_amount = account
		profile.flags.ignore_validate = profile.flags.ignore_mandatory = True
		profile.save(ignore_permissions=True)
		frappe.db.commit()

	def pay(self, invoice, card=0, cash=0, submit=1):
		doc = frappe.get_doc("POS Invoice", invoice)
		payments = [{"mode_of_payment": mode, "amount": amount} for mode, amount in ((CARD, card), (DRAWER, cash)) if amount]
		return make_invoice(
			doc.customer, payments, "Administrator", self.a["pos_profile"], "Administrator",
			table=doc.restaurant_table, invoice=invoice, submit_invoice=submit,
		)

	def due(self, invoice):
		doc = frappe.get_doc("POS Invoice", invoice)
		return doc.rounded_total or doc.grand_total

	def state(self, invoice):
		doc = frappe.get_doc("POS Invoice", invoice)
		return doc.docstatus, doc.paid_amount, doc.change_amount, [(p.mode_of_payment, p.amount) for p in doc.payments]

	def assert_refused(self, action, invoice):
		frappe.db.commit()
		before = self.state(invoice)
		with self.assertRaisesRegex(frappe.ValidationError, REFUSED):
			action()
		frappe.db.rollback()
		self.assertEqual(self.state(invoice), before)

	def test_card_over_the_bill_is_refused(self):
		invoice = self.bill(printed=True)
		due = self.due(invoice)
		for card, cash, submit in ((due + 50, 0, 1), (due + 50, 0, 0), (due + 1, 10, 1)):
			self.assert_refused(lambda: self.pay(invoice, card=card, cash=cash, submit=submit), invoice)

	def test_cash_over_the_bill_gives_change(self):
		for card_share, over in ((0, 30), (80, 10), (1, 30)):
			self.clear_tables()
			invoice = self.bill(printed=True)
			due = self.due(invoice)
			card = due * card_share / 100
			self.pay(invoice, card=card, cash=due - card + over)
			docstatus, paid, change, _rows = self.state(invoice)
			self.assertEqual((docstatus, paid, change), (1, due + over, over))

	def test_card_of_the_exact_amount_and_a_repeated_send(self):
		invoice = self.bill(printed=True)
		due = self.due(invoice)
		self.pay(invoice, card=due, submit=0)
		self.pay(invoice, card=due, submit=0)
		self.assertEqual(self.state(invoice)[3], [(CARD, due)])
		self.pay(invoice, card=due)
		self.assertEqual(self.state(invoice)[:3], (1, due, 0))

	def test_an_app_that_reprices_its_discount_does_not_block_the_card(self):
		"""An app's offers can grow as it saves the bill (they were capped by a smaller bill): the next try shows it."""
		def reprice(bill, payload):
			bill.update({"apply_discount_on": "Grand Total", "additional_discount_percentage": 0, "discount_amount": 30})
			bill.calculate_taxes_and_totals()

		for disabled in (0, 1):
			self.clear_tables()
			frappe.db.set_single_value("Global Defaults", "disable_rounded_total", disabled)
			self.addCleanup(frappe.db.set_single_value, "Global Defaults", "disable_rounded_total", 0)
			invoice = self.bill(printed=True)
			doc = frappe.get_doc("POS Invoice", invoice)
			doc.update({"apply_discount_on": "Grand Total", "discount_amount": 25})
			doc.save(ignore_permissions=True)
			frappe.db.commit()
			shown = self.due(invoice)
			with patch.object(ury_order, "_run_make_invoice_extensions", side_effect=reprice):
				with self.assertRaisesRegex(frappe.ValidationError, REFUSED):
					self.pay(invoice, card=shown)
				frappe.db.rollback()
				self.assertEqual(self.due(invoice), shown - 5)
				self.assertEqual(self.state(invoice)[:2], (0, 0))
				self.pay(invoice, card=shown - 5)
			self.assertEqual(self.state(invoice)[:3], (1, shown - 5, 0))

	def test_a_bill_submitted_outside_the_till_is_checked(self):
		invoice = self.bill(printed=True)
		doc = frappe.get_doc("POS Invoice", invoice)
		doc.set("payments", [{"mode_of_payment": CARD, "amount": self.due(invoice) + 50}])
		doc.save(ignore_permissions=True)
		self.assert_refused(lambda: frappe.get_doc("POS Invoice", invoice).submit(), invoice)

	def test_what_is_due_counts_points_merged_bills_and_returns(self):
		def bill(total, **extra):
			return _Bill(name="B", rounded_total=total, grand_total=total - 0.4, payments=[], **extra)

		def rows(card, cash=0):
			return [{"mode_of_payment": CARD, "amount": card}, {"mode_of_payment": DRAWER, "amount": cash}]

		# the rounded total is what is due
		_check_left_to_collect([bill(100)], rows(100))
		points = bill(100, redeem_loyalty_points=1, loyalty_amount=30)
		_check_left_to_collect([points], rows(70, 50))
		with self.assertRaisesRegex(frappe.ValidationError, REFUSED):
			_check_left_to_collect([points], rows(71))
		# two merged bills are due together
		_check_left_to_collect([bill(100), bill(50)], rows(150))
		with self.assertRaisesRegex(frappe.ValidationError, REFUSED):
			_check_left_to_collect([bill(100), bill(50)], rows(151))
		_check_left_to_collect([bill(-100, is_return=1)], rows(-100))

	def test_the_refusal_is_translated(self):
		with open(frappe.get_app_path("ury", "translations", "ar.csv"), encoding="utf-8") as handle:
			texts = {row[0] for row in csv.reader(handle) if row}
		self.assertTrue(any(text.startswith(REFUSED) for text in texts))
		self.assertIn("Too Much Entered", texts)


# TestOpenBill is used for its fixtures; its tests run in test_open_bill.
for _name in dir(test_open_bill.TestOpenBill):
	if _name.startswith("test_") and _name not in TestSplitCashOnly.__dict__:
		setattr(TestSplitCashOnly, _name, None)
