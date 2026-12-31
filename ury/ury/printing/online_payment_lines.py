"""The "Paid online" and "Left to pay" lines of a printed bill.

They are added to the finished page and not written in one print format, because each POS Profile names its own format.
Every POS Invoice print passes one of two places: the `pdf_body_html` hook (HTML and standard formats) or Frappe's
`print_format.html` template (formats made in the Print Format Builder). A bill without an online payment prints
unchanged. Not covered: raw printing formats and formats drawn by Typst. URY's own printing uses neither.
"""

import frappe
from frappe import _
from frappe.utils import escape_html, flt, fmt_money

from ury.ury.utils.online_payments import online_rows, paid_online
from ury.ury.utils.totals import amount_due

OWN_HOOK = "ury.ury.printing.online_payment_lines.pdf_body_html"


def pdf_body_html(template, args, **kwargs):
	"""Hook `pdf_body_html`: the page as it was rendered before, with the lines at its end."""
	others = [path for path in frappe.get_hooks("pdf_body_html") if path != OWN_HOOK]
	html = frappe.get_attr(others[-1])(template=template, args=args, **kwargs)
	print_format = kwargs.get("print_format")
	if print_format and print_format.get("raw_printing"):
		return html
	return html + lines(args.get("doc"))


def ury_add_online_payment_lines(page, doc):
	"""The same for a whole page from the Print Format Builder (templates/print_format/print_format.html)."""
	added = lines(doc)
	if not added:
		return page
	body, end, rest = page.rpartition("</body>")
	return body + added + end + rest if end else page + added


def lines(doc):
	if not doc or doc.get("doctype") != "POS Invoice" or doc.get("docstatus") == 2 or doc.get("is_return"):
		return ""
	if doc.get("ury_kitchen_ticket"):
		return ""
	messages = list(frappe.local.message_log)
	try:
		amounts = _amounts(doc)
	except Exception:
		# The reason is for the log. A message would stop a print that can go on with a clear line.
		frappe.local.message_log = messages
		frappe.log_error(title="Online payment not checked for a printed bill", defer_insert=True)
		return _table([(_("Online payment not checked"), ""), (_("Check it before taking payment"), "")])
	if not amounts:
		return ""
	return _table(
		[(label, fmt_money(amount, currency=doc.get("currency"))) for label, amount in amounts]
	)


def _amounts(doc):
	"""[(label, amount)], or nothing for a bill without an online payment. A merged bill is collected with its partner."""
	bills = [doc]
	if doc.get("custom_merged_pos_invoice"):
		bills.append(frappe.get_doc("POS Invoice", doc.custom_merged_pos_invoice))
	if not any(online_rows(bill) for bill in bills):
		return []
	paid = sum(paid_online(bill) for bill in bills)
	# A closed bill has its own answer: the till's payments are on it too.
	left = sum(
		flt(bill.get("outstanding_amount")) if bill.docstatus == 1 else amount_due(bill) - paid_online(bill)
		for bill in bills
	)
	return [(_("Paid online"), paid), (_("Left to pay"), max(flt(left, doc.precision("grand_total")), 0))]


def _table(rows):
	cells = "".join(
		f'<tr><td style="padding: 4px; text-align: left">{escape_html(label)}</td>'
		f'<td style="padding: 4px; text-align: right">{escape_html(amount)}</td></tr>'
		for label, amount in rows
	)
	return (
		'<table class="ury-online-payment" style="width: 100%; margin-top: 8px; border: 2px solid #000;'
		f' color: #000; font-weight: bold; page-break-inside: avoid"><tbody>{cells}</tbody></table>'
	)
