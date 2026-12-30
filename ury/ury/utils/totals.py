"""Payable total of an invoice.

Rounding can be disabled site-wide (Global Defaults `disable_rounded_total`),
in which case `rounded_total` is 0 and `grand_total` is the amount to collect.
"""

from frappe.utils import flt


def payable_total(doc):
    """`rounded_total` when set, otherwise `grand_total`. Works on docs and dicts."""
    get = doc.get if hasattr(doc, "get") else (lambda k: getattr(doc, k, 0))
    return flt(get("rounded_total")) or flt(get("grand_total"))
