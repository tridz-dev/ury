"""Invoice side of the loyalty layer: make_invoice, POS / Sales Invoice hooks, returns.

- make_invoice: URY registers `on_make_invoice` on its own `ury_make_invoice_extension` hook. The till's payload key is
  `pos_loyalty`; the active provider re-checks the claim before the bill is saved.
- before_validate: the provider points the bill at the right program (shared program, earn) and moves shared points.
  With a provider that does not earn through ERPNext, the bill's `loyalty_program` is cleared so ERPNext cannot award
  points as well (the runtime half of the double-award guard).
- Returns of a bill paid partly with points: only a full return. It takes back the points the bill earned and gives
  back the points it redeemed, and for ERPNext points it carries the bill's redemption with a minus sign, so ERPNext's
  own ledger entries reverse the loyalty expense and the guest is left with no credit: the cash refund is what the
  guest paid in cash or card. A partial return of such a bill is refused for now (phase 2: partial refunds of redeemed
  points).
"""

import frappe
from frappe import _
from frappe.utils import cint, flt

from ury.loyalty import booking, modes, registry
from ury.loyalty.provider import PROVIDER_DOWN, LoyaltyError

PAYLOAD_KEY = "pos_loyalty"
CONTINUE = "Continue without points"


def _provider():
	try:
		return registry.active_provider()
	except Exception:
		frappe.log_error(title="ury loyalty: provider unavailable in an invoice hook")
		return None


def on_make_invoice(invoice, payload):
	"""`ury_make_invoice_extension`: hand the till's `pos_loyalty` claim to the active provider."""
	provider = _provider()
	if not provider or modes.off_for(invoice):
		return
	payload = payload if isinstance(payload, dict) else {}
	try:
		provider.on_make_invoice(invoice, payload.get(PAYLOAD_KEY), PAYLOAD_KEY in payload)
	except LoyaltyError as err:
		if (
			err.code == PROVIDER_DOWN
			and (provider.settings.get("fail_mode") if provider.settings else None) == CONTINUE
		):
			drop_redemption(invoice)
			frappe.msgprint(_("Loyalty is not answering: the bill was paid without points."), alert=True)
			return
		frappe.throw(err.message, title=_("Loyalty"))


def drop_redemption(invoice):
	"""Take the points off a draft that is being split (the provider releases any hold). The caller saves it."""
	if not (invoice.get("redeem_loyalty_points") or invoice.get("loyalty_points")):
		return False
	provider = _provider()
	if provider and hasattr(provider, "release_for_split"):
		provider.release_for_split(invoice)
	invoice.redeem_loyalty_points = 0
	invoice.loyalty_points = 0
	invoice.loyalty_amount = 0
	return True


def before_validate(doc, method=None):
	if doc.get("is_return"):
		_set_return_redemption(doc)
		_add_return_payment_row(doc)
		_return_keeps_system(doc)
		return
	if modes.off_for(doc):
		_keep_off(doc)
		return
	provider = _provider()
	if not provider:
		return
	if not provider.awards_through_erpnext():
		if modes.started_in_erpnext(doc):
			return
		# A provider that redeems as a discount never writes these fields: they are ERPNext points.
		if (
			getattr(provider, "redeem_mode", None) == "discount"
			and doc.get("redeem_loyalty_points")
			and doc.get("loyalty_program")
			and not doc.get("is_consolidated")
		):
			frappe.throw(
				_(
					"ERPNext loyalty is blocked because URY Loyalty Settings uses another loyalty provider. Untick "
					"Redeem Loyalty Points to save this invoice."
				),
				title=_("Loyalty"),
			)
		# An external provider awards points itself: ERPNext must not award them as well. Its redemption is a payment
		# line without an ERPNext program, booked to the account in URY Loyalty Settings.
		doc.loyalty_program = None
		if doc.get("redeem_loyalty_points"):
			settings = provider.settings or {}
			doc.loyalty_redemption_account = doc.get("loyalty_redemption_account") or settings.get(
				"redemption_account"
			)
			doc.loyalty_redemption_cost_center = doc.get("loyalty_redemption_cost_center") or settings.get(
				"redemption_cost_center"
			)
			if not doc.loyalty_redemption_account:
				frappe.throw(
					_("Set the Redemption Account in URY Loyalty Settings to take points as payment."),
					title=_("Loyalty"),
				)
	provider.on_invoice_validate(doc)


def _keep_off(doc):
	if modes.started_in_erpnext(doc):
		return
	# A consolidated invoice carries the points its bills already used: keep them for the ledger.
	if doc.get("redeem_loyalty_points") and doc.get("loyalty_program") and not doc.get("is_consolidated"):
		frappe.throw(_("Loyalty is off at this till: points cannot be used."), title=_("Loyalty"))
	doc.loyalty_program = None


def _return_keeps_system(doc):
	"""A return carries the original bill's program. ERPNext would otherwise fetch the customer's and work out an earn
	for an original that had none."""
	if doc.flags.get("ury_points_return") or doc.get("is_consolidated") or not doc.get("return_against"):
		return
	if modes.ury_till(doc):
		doc.loyalty_program = frappe.db.get_value(doc.doctype, doc.return_against, "loyalty_program")


def on_submit(doc, method=None):
	if doc.get("is_return"):
		_on_return(doc, cancelled=False)
		return
	booking.record(doc)
	provider = _provider()
	if provider:
		provider.on_invoice_submit(doc)


def before_cancel(doc, method=None):
	if not doc.get("is_return"):
		refuse_if_points_moved(doc.doctype, doc.name)


def on_cancel(doc, method=None):
	if doc.get("is_return"):
		_on_return(doc, cancelled=True)
		return
	provider = _provider()
	if provider:
		provider.on_invoice_cancel(doc)


# ---- returns ------------------------------------------------------------------------------------------------------


def _original(doc):
	if doc.doctype != "POS Invoice" or not doc.get("return_against"):
		return None
	original = frappe.get_doc(doc.doctype, doc.return_against)
	if not (original.get("redeem_loyalty_points") and flt(original.get("loyalty_amount"))):
		return None
	return original


def is_full_return(return_doc, original):
	"""A return of the whole bill: every item at its full quantity (amounts within rounding)."""
	precision = original.precision("grand_total") if hasattr(original, "precision") else 2
	return flt(abs(flt(return_doc.get("grand_total"))) - flt(original.get("grand_total")), precision) >= 0


def _set_return_redemption(doc):
	original = _original(doc)
	if not original:
		return
	# URY gives the original's points back itself (below): ERPNext's return path would recompute the earn on a bill
	# total that ignores the redemption.
	doc.loyalty_program = None
	doc.flags.ury_points_return = True
	if not (original.get("loyalty_program") and is_full_return(doc, original)):
		# another system's redemption, or a partial return (refused at submit)
		doc.redeem_loyalty_points = 0
		doc.loyalty_points = 0
		doc.loyalty_amount = 0
		return
	# The same figures with a minus sign: ERPNext counts them as paid and books the reverse of the redemption, also on
	# the consolidated credit note.
	doc.redeem_loyalty_points = 1
	doc.loyalty_points = -cint(original.loyalty_points)
	doc.loyalty_amount = -flt(original.loyalty_amount)
	doc.loyalty_redemption_account = original.get("loyalty_redemption_account")
	doc.loyalty_redemption_cost_center = (
		original.get("loyalty_redemption_cost_center")
		or original.get("cost_center")
		or frappe.get_cached_value("Company", original.company, "cost_center")
	)


def _add_return_payment_row(doc):
	"""A return of a bill on which no money was taken (paid wholly with points of either system, or coming to nothing)
	starts without a payment row. A bill that did take money keeps ERPNext's refusal."""
	if doc.doctype != "POS Invoice" or doc.get("payments") or not doc.get("return_against"):
		return
	if not frappe.db.exists("Sales Invoice Payment", {"parenttype": doc.doctype, "parent": doc.return_against}):
		add_zero_payment(doc)


def add_zero_payment(doc):
	"""ERPNext drops zero payment rows when a POS bill is submitted, and then refuses a return of it, or the invoice
	that merges it at shift close, for having none. A row of 0 books nothing."""
	modes_of_payment = frappe.get_all(
		"POS Payment Method",
		filters={"parenttype": "POS Profile", "parent": doc.get("pos_profile")},
		pluck="mode_of_payment",
		order_by="default desc, idx asc",
		limit=1,
	)
	if modes_of_payment:
		doc.append("payments", {"mode_of_payment": modes_of_payment[0], "amount": 0})


def _write_system(doc):
	doc.set(modes.SYSTEM_FIELD, None)  # whatever the draft carried is not the answer
	try:
		doc.set(modes.SYSTEM_FIELD, modes.earning_system(doc))
	except Exception:
		frappe.log_error(title="ury loyalty: system not written on the bill")


def before_submit(doc, method=None):
	if doc.get("is_return") and doc.get("return_against"):
		refuse_if_points_moved(doc.doctype, doc.return_against)
	if not doc.get("is_return"):
		_write_system(doc)
		return
	original = _original(doc)
	if not original:
		return
	if not is_full_return(doc, original):
		frappe.throw(
			_(
				"Bill {0} was paid partly with loyalty points. Return the whole bill; partial returns of such bills are "
				"not supported yet."
			).format(original.name),
			title=_("Loyalty"),
		)
	if original.get("loyalty_program") and flt(doc.get("loyalty_amount")) != -flt(original.loyalty_amount):
		frappe.throw(
			_("Save this return again before submitting it: the points of bill {0} are not on it.").format(
				original.name
			),
			title=_("Loyalty"),
		)


def _on_return(doc, cancelled):
	original = _original(doc)
	if not original or not original.get("loyalty_program"):
		return
	provider = _provider()
	if cancelled:
		# the return is undone: the original earns and redeems again
		from ury.loyalty import shared_program as sp

		shared = sp.SharedProgram.from_settings(provider.settings) if provider else sp.SharedProgram()
		sp.ensure_local_points(shared, original)
		_refuse_if_points_spent(original)
		original.make_loyalty_point_entry()
		original.apply_loyalty_points()
	else:
		# like a cancel: earned points taken back, redeemed points given back (refused if the earn was spent)
		original.delete_loyalty_point_entry()
	if provider:
		provider.on_invoice_cancel(original)


def refuse_if_points_moved(doctype, bill):
	"""Points of `bill` used at another company of a shared program are moved by a pair of entries. ERPNext refuses the
	return or cancel with an entry's id in place of a bill number."""
	earned = frappe.get_all("Loyalty Point Entry", filters={"invoice_type": doctype, "invoice": bill}, pluck="name")
	if earned and frappe.db.exists("Loyalty Point Entry",
			{"redeem_against": ["in", earned], "invoice_type": "Loyalty Point Entry"}):
		frappe.throw(_("The points bill {0} earned have been used at another company, so it cannot be returned or "
			"cancelled.").format(bill), title=_("Loyalty"))


def _refuse_if_points_spent(original):
	"""Cancelling a return takes the bill's points from the guest again. ERPNext would take only what is left and say
	nothing, leaving the discount given twice."""
	from erpnext.accounts.doctype.loyalty_program.loyalty_program import get_loyalty_program_details_with_points

	balance = get_loyalty_program_details_with_points(
		original.customer, loyalty_program=original.loyalty_program, company=original.company
	).loyalty_points
	if cint(balance) < cint(original.loyalty_points):
		frappe.throw(
			_(
				"This return cannot be cancelled: the {0} points it gave back on bill {1} have been used since. Make a "
				"new bill instead."
			).format(cint(original.loyalty_points), original.name),
			title=_("Loyalty"),
		)
