"""Payable total of an invoice.

Rounding can be disabled site-wide (Global Defaults `disable_rounded_total`),
in which case `rounded_total` is 0 and `grand_total` is the amount to collect.

Loyalty points redeemed on the bill (ERPNext `redeem_loyalty_points` / `loyalty_amount`) are a payment line, not a
discount: the bill total stays the same and the guest pays the rest. `amount_due` is that rest, the sum the
payment rows must reach.
"""

from frappe.utils import flt


def _getter(doc):
    return doc.get if hasattr(doc, "get") else (lambda k, default=None: getattr(doc, k, default))


def payable_total(doc):
    """`rounded_total` when set, otherwise `grand_total`. Works on docs and dicts."""
    get = _getter(doc)
    return flt(get("rounded_total")) or flt(get("grand_total"))


def loyalty_amount(doc):
    """Money paid with loyalty points on this bill (0 unless points are redeemed)."""
    get = _getter(doc)
    if not get("redeem_loyalty_points"):
        return 0.0
    return flt(get("loyalty_amount"))


def amount_due(doc):
    """What the payment rows must pay: the payable total less the points redeemed. Never below 0."""
    return max(flt(payable_total(doc) - loyalty_amount(doc), 6), 0.0)
