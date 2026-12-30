"""Phone matching for member lookup, without a country-specific library."""

import re

import frappe

MIN_DIGITS = 6


def digits(raw):
	return re.sub(r"\D", "", str(raw or ""))


def normalise(raw):
	"""Digits with a leading + kept; None when too short to be a phone."""
	text = str(raw or "").strip()
	only = digits(text)
	if len(only) < MIN_DIGITS:
		return None
	if only.startswith("00"):
		only = only[2:]
	return ("+" if text.startswith("+") or digits(text).startswith("00") else "") + only


def forms(raw):
	"""The ways a phone may be stored on a Customer: as typed, digits, +digits, and the local part."""
	norm = normalise(raw)
	if not norm:
		return []
	only = digits(norm)
	out = [str(raw).strip(), norm, only, "+" + only]
	if len(only) > 10:
		out += [only[-10:], "0" + only[-9:]]
	return list(dict.fromkeys(f for f in out if f))


def find_customer(raw, fields=("mobile_no",)):
	"""The enabled Customer with this phone: an exact form first, then a unique match on the last 9 digits."""
	candidates = forms(raw)
	if not candidates:
		return None
	meta = frappe.get_meta("Customer")
	fields = [f for f in fields if meta.has_field(f) or f == "mobile_no"]
	for fieldname in fields:
		name = frappe.db.get_value(
			"Customer", {fieldname: ["in", candidates], "disabled": 0}, "name", order_by="creation asc"
		)
		if name:
			return name
	tail = digits(raw)[-9:]
	if len(tail) == 9:
		for fieldname in fields:
			names = frappe.get_all(
				"Customer", filters={fieldname: ["like", f"%{tail}"], "disabled": 0}, pluck="name", limit=2
			)
			if len(names) == 1:
				return names[0]
	return None
