"""A printed bill says what was paid online and what is left, in every format and on every way to print it."""

import re
from unittest.mock import patch

import frappe
from frappe.tests import IntegrationTestCase
from frappe.www.printview import get_html_and_style, get_print_format_doc, get_rendered_template

from ury.ury.api.ury_kot_reprint import _build_reprint_doc
from ury.ury.printing import online_payment_lines
from ury.ury.utils import online_payments

REFERENCE = "urysquare:PAY-1"
MERGED = "Merged POS Invoice Format"
# HTML formats, Frappe's standard page, and a format of the Print Format Builder.
FORMATS = ("POS Invoice", MERGED, "Standard", "POS Invoice Modern")
HELD = "ury.ury.printing.test_online_payment_lines.held"
PDF = "ury.ury.printing.test_online_payment_lines.pdf"
answer = {}
pages = []


def pdf(html=None, **kwargs):
	"""In place of the PDF engines: a real one starts, or even downloads, a browser."""
	pages.append(html)
	return b"%PDF"


def held(references):
	if isinstance(answer.get("held"), Exception):
		raise answer["held"]
	return answer.get("held")


def text(html):
	"""The added lines as [label, amount, label, amount], or None."""
	found = re.search(r'<table class="ury-online-payment".*?</table>', html, re.S)
	return found and [cell for cell in re.findall(r"<td[^>]*>(.*?)</td>", found.group()) if cell]


class TestOnlinePaymentLines(IntegrationTestCase):
	def setUp(self):
		self.addCleanup(frappe.db.rollback)
		self.addCleanup(answer.clear)
		self.addCleanup(pages.clear)
		real, own = frappe.get_hooks, {online_payments.HELD_HOOK: [HELD], "pdf_generator": [PDF]}
		self.enterContext(patch.object(
			frappe, "get_hooks", side_effect=lambda key=None, *a, **k: own[key] if key in own else real(key, *a, **k)
		))
		for engine in ("frappe.utils.pdf.get_pdf", "frappe.utils.print_format_generator.render_html_pdf"):
			self.enterContext(patch(engine, side_effect=lambda *a, **k: pdf(a[1] if len(a) > 1 else a and a[0])))
		self.currency = frappe.db.get_value("Company", {}, "default_currency") or "INR"

	def bill(self, name="URY-PRINT-1", total=100.0, online=42.0, **values):
		# Written straight to the tables: the print must not depend on a till, a shift or stock.
		doc = frappe.new_doc("POS Invoice")
		doc.update({
			"customer_name": "Guest", "currency": self.currency, "conversion_rate": 1, "grand_total": total,
			"rounded_total": total, "posting_date": "2026-01-01", "outstanding_amount": total,
			"company": frappe.db.get_value("Company", {}), **values,
		})
		doc.append("items", {"item_code": "TEA", "item_name": "Tea", "qty": 1, "rate": total, "amount": total})
		doc.append("payments", {"mode_of_payment": "Cash", "amount": online, "reference_no": REFERENCE if online else None})
		doc.name = name
		doc.db_insert()
		for row in doc.get_all_children():
			row.parent, row.docstatus = name, doc.docstatus
			row.db_insert()
		return name

	def html(self, name, print_format="POS Invoice"):
		return get_html_and_style("POS Invoice", name, print_format=print_format, no_letterhead=1)["html"]

	def money(self, *amounts):
		return [frappe.utils.fmt_money(amount, currency=self.currency) for amount in amounts]

	def assert_lines(self, html, paid, left):
		paid, left = self.money(paid, left)
		self.assertEqual(text(html), ["Paid online", paid, "Left to pay", left])
		self.assertEqual(html.count("ury-online-payment"), 1)

	def test_every_format_shows_the_payment_and_the_rest(self):
		name = self.bill()
		for print_format in FORMATS:
			with self.subTest(print_format=print_format):
				self.assert_lines(self.html(name, print_format), 42, 58)

	def test_the_network_printer_gets_the_lines_too(self):
		# service.submit_and_monitor_print_job renders with frappe.get_print; so does /printview for the browser.
		name = self.bill()
		for print_format in FORMATS:
			with self.subTest(print_format=print_format):
				self.assertIn("Left to pay", frappe.get_print("POS Invoice", name, print_format, no_letterhead=0))

	def test_the_pdf_of_the_network_printer_gets_the_lines_too(self):
		name = self.bill()
		for print_format in ("POS Invoice", MERGED, "POS Invoice Modern"):
			with self.subTest(print_format=print_format):
				pages.clear()
				frappe.get_print("POS Invoice", name, print_format, as_pdf=True, no_letterhead=0)
				self.assertEqual([page.count("Left to pay") for page in pages], [1])

	def test_nothing_paid_online_prints_as_before(self):
		name = self.bill(online=0)
		for print_format in FORMATS:
			with self.subTest(print_format=print_format):
				now = self.html(name, print_format)
				with patch.object(online_payment_lines, "lines", return_value=""):
					self.assertEqual(now, self.html(name, print_format))
				self.assertNotIn("ury-online-payment", now)

	def test_frappes_own_pages_are_not_changed(self):
		name = self.bill(online=0)
		doc = frappe.get_doc("POS Invoice", name)
		html_format = get_print_format_doc("POS Invoice", doc.meta)
		now = get_rendered_template(doc, html_format, no_letterhead=1)
		real = frappe.get_hooks
		with patch.object(frappe, "get_hooks", side_effect=lambda key=None, *a, **k: (
			["frappe.utils.pdf.pdf_body_html"] if key == "pdf_body_html" else real(key, *a, **k)
		)):
			self.assertEqual(now, get_rendered_template(doc, html_format, no_letterhead=1))

		builder = self.html(name, "POS Invoice Modern")
		render = frappe.render_template
		with patch.object(frappe, "render_template", side_effect=lambda template, *a, **k: render(
			"frappe/" + template if template == "templates/print_format/print_format.html" else template, *a, **k
		)):
			self.assertEqual(builder.strip(), self.html(name, "POS Invoice Modern").strip())

	def test_a_refund_is_taken_off(self):
		name = self.bill()
		answer["held"] = {REFERENCE: 12}
		self.assert_lines(self.html(name), 12, 88)
		answer["held"] = {REFERENCE: 0}
		self.assert_lines(self.html(name), 0, 100)

	def test_a_payment_that_cannot_be_checked_says_so_and_still_prints(self):
		name = self.bill()
		for problem in (RuntimeError("down"), frappe.ValidationError("down")):
			answer["held"] = problem
			for print_format in FORMATS:
				with self.subTest(print_format=print_format):
					messages = len(frappe.local.message_log)
					html = self.html(name, print_format)
					self.assertEqual(text(html), ["Online payment not checked", "Check it before taking payment"])
					self.assertNotIn("Left to pay", html)
					self.assertEqual(len(frappe.local.message_log), messages)

	def test_points_come_off_what_is_left(self):
		name = self.bill(redeem_loyalty_points=1, loyalty_amount=8)
		self.assert_lines(self.html(name), 42, 50)

	def test_a_merged_bill_counts_both_bills(self):
		self.bill("URY-PRINT-2", total=30.0, online=0)
		name = self.bill(custom_merged_pos_invoice="URY-PRINT-2", custom_merged_total=30)
		self.assert_lines(self.html(name, MERGED), 42, 88)

	def test_the_partner_of_the_paid_bill_shows_it_too(self):
		self.bill("URY-PRINT-2", total=30.0, online=30.0)
		name = self.bill(online=0, custom_merged_pos_invoice="URY-PRINT-2", custom_merged_total=30)
		self.assert_lines(self.html(name, MERGED), 30, 100)

	def test_a_closed_bill_owes_what_its_books_say(self):
		name = self.bill(docstatus=1, outstanding_amount=0)
		self.assert_lines(self.html(name), 42, 0)

	def test_kitchen_tickets_and_cancelled_bills_have_no_payment_lines(self):
		doc = frappe.get_doc("POS Invoice", self.bill())
		self.assertIn("Left to pay", online_payment_lines.lines(doc))
		self.assertEqual(online_payment_lines.lines(_build_reprint_doc(doc, doc.items)), "")
		self.assertEqual(online_payment_lines.lines(frappe.get_doc("POS Invoice", self.bill("URY-PRINT-3", docstatus=2))), "")

	def test_other_documents_print_as_before(self):
		self.assertEqual(online_payment_lines.lines(frappe.get_doc("User", "Administrator")), "")
		self.assertEqual(online_payment_lines.ury_add_online_payment_lines("<p>x</p>", None), "<p>x</p>")
