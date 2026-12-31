"""Phone matching for member lookup."""

import re

import frappe
import phonenumbers

MIN_DIGITS = 6
FIELDS = ("mobile_no", "mobile_number")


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


def region(company=None):
	"""The country a number without a country code belongs to: the company's, else the site's. "AE", or None."""
	country = frappe.get_cached_value("Company", company, "country") if company else None
	country = country or frappe.db.get_single_value("System Settings", "country")
	code = frappe.get_cached_value("Country", country, "code") if country else None
	return code.upper() if code else None


def key(raw, country=None):
	"""One spelling for every way to write a number: 050 123 4567, 971501234567 and +971-50-1234567 are the same in AE.
	A number that cannot be read is compared by its digits only."""
	norm = normalise(raw)
	if not norm:
		return None
	if norm.startswith("+"):
		return _parsed(norm, None, phonenumbers.is_possible_number) or norm
	return (
		_parsed(norm, country, phonenumbers.is_valid_number)
		or _parsed("+" + norm, None, phonenumbers.is_valid_number)
		or _parsed(norm, country, phonenumbers.is_possible_number)
		or norm
	)


def _parsed(text, country, accept):
	try:
		number = phonenumbers.parse(text, country)
	except phonenumbers.NumberParseException:
		return None
	return phonenumbers.format_number(number, phonenumbers.PhoneNumberFormat.E164) if accept(number) else None


def find_customers(raw, company=None):
	"""Every enabled Customer with this phone, the oldest first. The till saves it in `mobile_number`, ERPNext in `mobile_no`."""
	country = region(company)
	wanted = key(raw, country)
	if not wanted:
		return []
	# The end of the number, whatever is written between the digits; `key` then decides.
	pattern = "%" + "%".join(digits(raw)[-7:]) + "%"
	rows = frappe.get_all(
		"Customer",
		filters={"disabled": 0},
		or_filters=[[field, "like", pattern] for field in FIELDS],
		fields=["name", *FIELDS],
		order_by="creation asc, name asc",
	)
	return [row.name for row in rows if wanted in {key(row.get(field), country) for field in FIELDS}]
