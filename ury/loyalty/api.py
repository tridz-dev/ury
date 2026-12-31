"""Whitelisted loyalty API for the till (POS) and Serve. Method root: `ury.loyalty.api`.

lookup(phone)                         -> {found, customer, member_id, name, tier_name, has_points}
summary(customer=None, phone=None)    -> {customer, member_id, balance, point_value, currency, tier_name}
quote(order, phone=None, customer=None, code=None)
                                      -> {ok, balance, point_value, min_points, max_points, step, currency, redeem_token,
                                          customer, member_id, name, tier_name}
apply(order, points, redeem_token=None, customer=None) -> {ok, points, amount, redeem_mode, hold_id, expires_at}
remove(order)                         -> {ok}
status(order)                         -> {applied, points, amount, redeem_mode, member_id, name, tier_name, customer,
                                          hold_id, expires_at, phone}
enrol(phone, name=None, consent=0)    -> {ok, customer, member_id, pending, already_member, tier_name}
capabilities()                        -> the capabilities object (also in frappe.boot.ury_pos_loyalty)
send_code(phone)                      -> {sent, channel, expires_in}   only when capabilities.code_channels has "pos"

A refusal is answered as {ok: false, error: {code, message, retryable, reason?}} with a code from
ury.loyalty.provider, and the request is rolled back. Permission errors still raise.
"""

import functools

import frappe
from frappe import _
from frappe.utils import cint

from ury.loyalty import phone as phones
from ury.loyalty import modes, registry
from ury.loyalty.provider import (
	DISABLED,
	INVALID_PHONE,
	INVALID_POINTS,
	NOT_FOUND,
	NOT_SUPPORTED,
	ORDER_CLOSED,
	ORDER_NOT_FOUND,
	PROVIDER_DOWN,
	RATE_LIMITED,
	WRONG_BRANCH,
	Context,
	LoyaltyError,
)

POS_ROLES = ("URY Cashier", "URY Manager", "URY Admin", "URY Owner", "System Manager")
# A captain (Serve) may look a member up to attach them to an order; points and enrolment stay with the till
LOOKUP_ROLES = (*POS_ROLES, "URY Captain")
MANAGER_ROLES = ("URY Manager", "URY Admin", "URY Owner", "System Manager")
LOOKUP_LIMIT, LOOKUP_WINDOW = 30, 60
ENROL_LIMIT, ENROL_WINDOW = 20, 3600


def answers(fn):
	"""A LoyaltyError becomes {ok: false, error: {...}} after a rollback; anything unexpected from the provider is
	PROVIDER_DOWN (logged). Permission and validation errors raised by Frappe keep their normal path."""

	@functools.wraps(fn)
	def wrapper(*args, **kwargs):
		try:
			return fn(*args, **kwargs)
		except LoyaltyError as err:
			frappe.db.rollback()
			frappe.local.message_log = []
			return {"ok": False, "error": err.as_dict()}
		except (frappe.PermissionError, frappe.ValidationError):
			raise
		except Exception:
			frappe.db.rollback()
			frappe.log_error(title=f"ury loyalty: {fn.__name__}")
			return {
				"ok": False,
				"error": LoyaltyError(
					PROVIDER_DOWN, _("Loyalty is not answering. Try again in a moment."), retryable=True
				).as_dict(),
			}

	return wrapper


def require_staff(roles=POS_ROLES):
	user = frappe.session.user
	if not user or user == "Guest" or not set(roles) & set(frappe.get_roles(user)):
		frappe.throw(_("Only cashiers can use loyalty at the till."), frappe.PermissionError)
	return user


def _provider(pos_profile=None):
	"""The active provider; refused at a till whose loyalty is switched off."""
	provider = registry.active_provider()
	if not provider or not modes.profile_on(pos_profile):
		raise LoyaltyError(DISABLED, _("Loyalty is not set up on this till."))
	return provider


def _bill_provider(doc):
	"""The system that holds the bill's points: ERPNext's for a bill that started there, whatever is chosen now."""
	if modes.started_in_erpnext(doc):
		return registry.get_provider(name="erpnext")
	return _provider()


def _limit(name, key, limit, window):
	cache_key = frappe.cache.make_key(f"ury:loyalty:{name}:{frappe.safe_encode(str(key)).hex()[:48]}")
	count = frappe.cache.incrby(cache_key, 1)
	if count == 1:
		frappe.cache.expire(cache_key, window)
	if count > limit:
		raise LoyaltyError(
			RATE_LIMITED, _("Too many attempts. Wait a few minutes and try again."), retryable=True
		)


def _profile_for(user):
	"""The cashier's POS Profile: the open opening entry's first, else the first profile listing the user."""
	profile = frappe.db.get_value(
		"POS Opening Entry",
		{"user": user, "status": "Open", "docstatus": 1},
		"pos_profile",
		order_by="period_start_date desc",
	)
	return profile or frappe.db.get_value("POS Profile User", {"user": user}, "parent")


def context(user, invoice=None):
	"""Company and branch of the bill when there is one, else of the cashier's POS Profile."""
	profile = (invoice.get("pos_profile") if invoice else None) or _profile_for(user)
	company = invoice.get("company") if invoice else None
	branch = invoice.get("branch") if invoice else None
	currency = invoice.get("currency") if invoice else None
	if profile:
		row = frappe.db.get_value("POS Profile", profile, ["company", "currency"], as_dict=True) or {}
		company = company or row.get("company")
		currency = currency or row.get("currency")
		if not branch and frappe.get_meta("POS Profile").has_field("branch"):
			branch = frappe.db.get_value("POS Profile", profile, "branch")
	company = (
		company
		or frappe.defaults.get_user_default("Company")
		or frappe.db.get_single_value("Global Defaults", "default_company")
	)
	return Context(user=user, company=company, branch=branch, pos_profile=profile, currency=currency)


def _phone(raw):
	norm = phones.normalise(raw)
	if not norm:
		raise LoyaltyError(INVALID_PHONE, _("Enter a valid phone number."))
	return norm


def _check_branch(ctx_user_branch, order_branch, user):
	"""A bill of another branch is refused, except for a manager without a branch of their own."""
	if not order_branch or not ctx_user_branch or ctx_user_branch == order_branch:
		return
	if set(MANAGER_ROLES) & set(frappe.get_roles(user)):
		return
	raise LoyaltyError(WRONG_BRANCH, _("This bill belongs to another branch."))


def _order(order, user, draft=True):
	if not order or not frappe.db.exists("POS Invoice", order):
		raise LoyaltyError(ORDER_NOT_FOUND, _("Order not found."))
	doc = frappe.get_doc("POS Invoice", order, for_update=draft)
	if draft and doc.docstatus != 0:
		raise LoyaltyError(ORDER_CLOSED, _("This bill is already closed."))
	frappe.has_permission("POS Invoice", "write" if draft else "read", doc=doc, throw=True)
	own = context(user)
	_check_branch(own.branch, doc.get("branch"), user)
	return doc


# ---- endpoints ----------------------------------------------------------------------------------------------------


@frappe.whitelist(methods=["POST"])
@answers
def lookup(phone):
	user = require_staff(LOOKUP_ROLES)
	_limit("lookup", user, LOOKUP_LIMIT, LOOKUP_WINDOW)
	ctx = context(user)
	provider = _provider(ctx.pos_profile)
	return provider.lookup(_phone(phone), ctx).as_dict()


@frappe.whitelist(methods=["POST"])
@answers
def summary(customer=None, phone=None):
	user = require_staff()
	ctx = context(user)
	provider = _provider(ctx.pos_profile)
	if not customer:
		customer = phones.find_customer(_phone(phone)) if phone else None
	if not customer:
		raise LoyaltyError(NOT_FOUND, _("This number is not a loyalty member."))
	frappe.has_permission("Customer", doc=customer, throw=True)
	return provider.summary(customer, ctx).as_dict()


@frappe.whitelist(methods=["POST"])
@answers
def quote(order, phone=None, customer=None, code=None):
	user = require_staff()
	doc = _order(order, user)
	provider = _provider(doc.get("pos_profile"))
	return provider.quote(
		doc, _phone(phone) if phone else None, customer or None, code or None, context(user, doc)
	).as_dict()


@frappe.whitelist(methods=["POST"])
@answers
def apply(order, points, redeem_token=None, customer=None):
	user = require_staff()
	try:
		points = int(points)
	except (TypeError, ValueError):
		points = 0
	if points <= 0:
		raise LoyaltyError(INVALID_POINTS, _("Enter the points to use."))
	doc = _order(order, user)
	provider = _provider(doc.get("pos_profile"))
	return provider.apply(doc, points, redeem_token or None, customer or None, context(user, doc)).as_dict()


@frappe.whitelist(methods=["POST"])
@answers
def remove(order):
	user = require_staff()
	doc = _order(order, user)
	provider = _bill_provider(doc)
	provider.remove(doc, context(user, doc))
	return {"ok": True}


@frappe.whitelist(methods=["POST"])
@answers
def status(order):
	user = require_staff()
	doc = _order(order, user, draft=False)
	provider = _bill_provider(doc)
	return provider.status(doc, context(user, doc)).as_dict()


@frappe.whitelist(methods=["POST"])
@answers
def enrol(phone, name=None, consent=0):
	user = require_staff()
	ctx = context(user)
	provider = _provider(ctx.pos_profile)
	if not provider.capabilities(ctx).enrol:
		raise LoyaltyError(NOT_SUPPORTED, _("Enrolment is not available on this till."))
	_limit("enrol", user, ENROL_LIMIT, ENROL_WINDOW)
	name = str(name or "").strip() or None
	return provider.enrol(_phone(phone), name[:140] if name else None, bool(cint(consent)), ctx).as_dict()


@frappe.whitelist(methods=["POST"])
@answers
def send_code(phone):
	user = require_staff()
	ctx = context(user)
	return _provider(ctx.pos_profile).send_code(_phone(phone), ctx)


@frappe.whitelist(methods=["GET", "POST"])
@answers
def capabilities():
	user = require_staff(LOOKUP_ROLES)
	ctx = context(user)
	return _provider(ctx.pos_profile).capabilities(ctx).as_dict()
