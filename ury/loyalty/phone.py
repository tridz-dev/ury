"""Phone matching for member lookup."""

import re

import frappe
import phonenumbers

MIN_DIGITS = 6
# The till writes and shows `mobile_number`, so it counts; ERPNext's `mobile_no` only when that one is empty.
FIELDS = ("mobile_number", "mobile_no")
KEY = "custom_phone_e164"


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
	"""How a number typed at a till of this company is read: in the company's country, else the site's. "AE", or None."""
	country = frappe.get_cached_value("Company", company, "country") if company else None
	return country_code(country or frappe.db.get_single_value("System Settings", "country"))


def country_code(country):
	code = frappe.get_cached_value("Country", country, "code") if country else None
	return code.upper() if code else None


def is_international(raw):
	return (normalise(raw) or "").startswith("+")


def key(raw, country=None):
	"""The number in international form: 050 123 4567, 971501234567 and +971-50-1234567 are the same in "AE".
	None when it cannot be read, and also when it has no country code and `country` is not known: no match, no guess."""
	norm = normalise(raw)
	if not norm:
		return None
	if is_international(raw):
		return _parsed(norm, None, phonenumbers.is_possible_number)
	if not country:
		return None
	return (
		_parsed(norm, country, phonenumbers.is_valid_number)
		or _parsed("+" + norm, None, phonenumbers.is_valid_number)
		or _parsed(norm, country, phonenumbers.is_possible_number)
	)


def _parsed(text, country, accept):
	try:
		number = phonenumbers.parse(text, country)
	except phonenumbers.NumberParseException:
		return None
	return phonenumbers.format_number(number, phonenumbers.PhoneNumberFormat.E164) if accept(number) else None


def find_customers(raw, company=None):
	"""Every enabled Customer with this phone, the oldest first. Reads only the index on KEY."""
	wanted = key(raw, region(company))
	if not wanted:
		return []
	return frappe.get_all(
		"Customer", filters={KEY: wanted, "disabled": 0}, pluck="name", order_by="creation asc, name asc"
	)


def phone_of(customer):
	return next((customer.get(field) for field in FIELDS if customer.get(field)), None)


def home_countries(customers):
	"""{customer: country code or None}: where a number saved without a country code belongs. The country of the site's
	companies when they share one, else that of the companies the customer has bills with. Several, or none: not known."""
	companies = {row.name: row.country for row in frappe.get_all("Company", fields=["name", "country"])}
	shared = _only(companies.values())
	if shared:
		return dict.fromkeys(customers, country_code(shared))
	used = {}
	for doctype in ("POS Invoice", "Sales Invoice"):
		for row in frappe.get_all(
			doctype,
			filters={"customer": ["in", list(customers)], "docstatus": ["<", 2]},
			fields=["customer", "company"],
			distinct=True,
		):
			used.setdefault(row.customer, set()).add(companies.get(row.company))
	return {name: country_code(_only(used.get(name, ()))) for name in customers}


def _only(countries):
	countries = set(countries)
	return countries.pop() if len(countries) == 1 else None


def set_key(doc, method=None):
	"""Customer validate: keep KEY in step with the phone. A caller that knows where the number was typed says so in
	`flags.phone_country` (a country code); a later save of something else does not read the number again."""
	phone, before = phone_of(doc), doc.get_doc_before_save()
	known = before.get(KEY) if before and phone_of(before) == phone else None
	if not phone or known:
		doc.set(KEY, known if phone else None)
		return
	country = doc.flags.get("phone_country")
	if not country and not is_international(phone):
		country = home_countries([doc.name])[doc.name]
	doc.set(KEY, key(phone, country))


def fill_keys(batch=1000):
	"""Existing customers without a KEY. Saved batch by batch, so a stopped run goes on where it was."""
	last = ""
	while rows := frappe.get_all(
		"Customer",
		filters={"name": [">", last], KEY: ["is", "not set"]},
		fields=["name", *FIELDS],
		order_by="name asc",
		limit=batch,
	):
		last = rows[-1].name
		numbers = {row.name: phone for row in rows if (phone := phone_of(row))}
		countries = home_countries(list(numbers)) if numbers else {}
		found = {name: {KEY: value} for name, phone in numbers.items() if (value := key(phone, countries[name]))}
		if found:
			frappe.db.bulk_update("Customer", found, chunk_size=200, update_modified=False)
		frappe.db.commit()
