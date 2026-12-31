"""The loyalty provider contract.

A provider answers for one loyalty backend. URY calls it from `ury.loyalty.api` (the till and Serve), from
make_invoice (through the `ury_make_invoice_extension` path) and from the POS Invoice hooks. Every refusal is a
`LoyaltyError` with one of the codes below, so the till can show the same messages whatever the backend.

Redemption is a payment line: the provider's `apply` leaves the POS Invoice with `redeem_loyalty_points`,
`loyalty_points` and `loyalty_amount` (ERPNext's own fields), so the amount the guest pays in cash or card is the
bill total minus `loyalty_amount`. A provider may still declare `redeem_mode = "discount"` for a backend that has
not moved to tender yet; the till then shows the points as a discount.
"""

from abc import ABC, abstractmethod
from dataclasses import asdict, dataclass, field

# Errors every provider emits (the frozen contract)
NOT_FOUND = "NOT_FOUND"
OPTED_OUT = "OPTED_OUT"
INSUFFICIENT_POINTS = "INSUFFICIENT_POINTS"
BELOW_MINIMUM = "BELOW_MINIMUM"
REDEEM_CAP_EXCEEDED = "REDEEM_CAP_EXCEEDED"
CODE_REQUIRED = "CODE_REQUIRED"
CODE_INVALID = "CODE_INVALID"
PROVIDER_DOWN = "PROVIDER_DOWN"
CONTRACT_ERRORS = frozenset(
	{
		NOT_FOUND,
		OPTED_OUT,
		INSUFFICIENT_POINTS,
		BELOW_MINIMUM,
		REDEEM_CAP_EXCEEDED,
		CODE_REQUIRED,
		CODE_INVALID,
		PROVIDER_DOWN,
	}
)

# Request errors the layer itself raises (bad input, the bill, the till), shared by all providers
INVALID_PHONE = "INVALID_PHONE"
INVALID_POINTS = "INVALID_POINTS"
ORDER_NOT_FOUND = "ORDER_NOT_FOUND"
ORDER_CLOSED = "ORDER_CLOSED"
WRONG_BRANCH = "WRONG_BRANCH"
CONSENT_REQUIRED = "CONSENT_REQUIRED"
RATE_LIMITED = "RATE_LIMITED"
NOT_SUPPORTED = "NOT_SUPPORTED"
DISABLED = "DISABLED"
REQUEST_ERRORS = frozenset(
	{
		INVALID_PHONE,
		INVALID_POINTS,
		ORDER_NOT_FOUND,
		ORDER_CLOSED,
		WRONG_BRANCH,
		CONSENT_REQUIRED,
		RATE_LIMITED,
		NOT_SUPPORTED,
		DISABLED,
	}
)
ERROR_CODES = CONTRACT_ERRORS | REQUEST_ERRORS


class LoyaltyError(Exception):
	"""A refusal the till shows. `reason` carries a backend detail (e.g. CODE_EXPIRED under CODE_INVALID)."""

	def __init__(self, code, message="", retryable=False, reason=None, **extra):
		if code not in ERROR_CODES:
			raise ValueError(f"Unknown loyalty error code {code!r}")
		super().__init__(message or code)
		self.code = code
		self.message = message or code
		self.retryable = bool(retryable)
		self.reason = reason
		self.extra = extra

	def as_dict(self):
		out = {"code": self.code, "message": self.message, "retryable": self.retryable}
		if self.reason:
			out["reason"] = self.reason
		out.update(self.extra)
		return out


@dataclass
class Capabilities:
	"""What the till may show. Keys are the frozen contract; the POS hides every step a provider does not support."""

	provider_label: str = "Loyalty"
	currency_value_per_point: float = 0.0
	redeem_mode: str = "tender"
	redeem_requires_code: bool = False
	# Where a member can get a redeem code: "pos" (the cashier sends it), "app", "whatsapp"
	code_channels: list = field(default_factory=list)
	holds: bool = False
	min_points: int = 0
	max_points: int = 0  # 0: no fixed cap (the balance and the bill still cap it)
	step: int = 1
	per_bill_cap: float = 0.0  # 0: no cap beyond the bill
	tiers: bool = False
	enrol: bool = False
	consent_required: bool = False
	history: bool = False
	rewards: bool = False
	vouchers: bool = False
	stamps: bool = False
	games: bool = False
	gift: bool = False
	referral: bool = False

	def as_dict(self):
		return asdict(self)


@dataclass
class Member:
	found: bool
	customer: str | None = None
	member_id: str | None = None
	name: str | None = None
	tier_name: str | None = None
	has_points: bool = False

	def as_dict(self):
		return asdict(self)


@dataclass
class Summary:
	customer: str | None
	member_id: str | None
	balance: int
	point_value: float
	currency: str | None = None
	tier_name: str | None = None

	def as_dict(self):
		return asdict(self)


@dataclass
class Quote:
	"""What this member may redeem on this bill. `redeem_token` is set only by providers that need one for apply."""

	balance: int
	point_value: float
	min_points: int = 0
	max_points: int = 0
	step: int = 1
	currency: str | None = None
	redeem_token: str | None = None
	customer: str | None = None
	member_id: str | None = None
	name: str | None = None
	tier_name: str | None = None

	def as_dict(self):
		return {"ok": True, **asdict(self)}


@dataclass
class Redemption:
	"""Points on a bill. `amount` is the money they pay; `hold_id` only for providers with holds."""

	points: int
	amount: float
	redeem_mode: str = "tender"
	hold_id: str | None = None
	expires_at: str | None = None

	def as_dict(self):
		return {"ok": True, **asdict(self)}


@dataclass
class Status:
	applied: bool
	points: int = 0
	amount: float = 0.0
	redeem_mode: str = "tender"
	member_id: str | None = None
	name: str | None = None
	tier_name: str | None = None
	customer: str | None = None
	hold_id: str | None = None
	expires_at: str | None = None
	# Not applied: the phone of the member already on the bill (attached in Serve), to prefill the panel
	phone: str | None = None

	def as_dict(self):
		return asdict(self)


@dataclass
class Enrolment:
	ok: bool
	customer: str | None
	member_id: str | None = None
	pending: bool = False
	already_member: bool = False
	tier_name: str | None = None

	def as_dict(self):
		return asdict(self)


@dataclass
class Context:
	"""Who is asking and where: the cashier, the till's company and branch."""

	user: str
	company: str | None = None
	branch: str | None = None
	pos_profile: str | None = None
	currency: str | None = None


class LoyaltyProvider(ABC):
	"""One loyalty backend. Subclasses are registered with the `ury_loyalty_providers` hook as "name:dotted.Class".

	Methods take plain values and return the dataclasses above, or raise LoyaltyError. They run inside the request
	transaction; a provider that calls a network service must not hold a database lock while it waits.
	"""

	#: registry name, set by the registry when the class is loaded
	name = None
	#: the name shown in URY Loyalty Settings; the registry name when None
	title = None
	#: how points pay: "tender" (ERPNext's redemption fields) or "discount" (a discount on the bill)
	redeem_mode = "tender"

	def __init__(self, settings=None):
		self.settings = settings

	@abstractmethod
	def capabilities(self, ctx: Context) -> Capabilities: ...

	@abstractmethod
	def lookup(self, phone: str, ctx: Context) -> Member:
		"""The member with this (normalised) phone. found=False with `customer` set when a Customer exists but is not
		a member, so the till can offer to enrol them."""

	@abstractmethod
	def summary(self, customer: str, ctx: Context) -> Summary: ...

	@abstractmethod
	def quote(
		self, invoice, phone: str | None, customer: str | None, code: str | None, ctx: Context
	) -> Quote:
		"""The member's redeemable points for this draft bill. Raises CODE_REQUIRED / CODE_INVALID when the provider
		needs a code and none or a wrong one was given."""

	@abstractmethod
	def apply(
		self, invoice, points: int, redeem_token: str | None, customer: str | None, ctx: Context
	) -> Redemption:
		"""Put `points` on the draft bill (row locked by the caller) and save it."""

	@abstractmethod
	def remove(self, invoice, ctx: Context) -> None:
		"""Take the points off the draft bill and save it. Safe to call when none are applied."""

	@abstractmethod
	def status(self, invoice, ctx: Context) -> Status: ...

	def enrol(self, phone: str, name: str | None, consent: bool, ctx: Context) -> Enrolment:
		raise LoyaltyError(NOT_SUPPORTED, "Enrolment is not available with this loyalty provider.")

	def send_code(self, phone: str, ctx: Context) -> dict:
		raise LoyaltyError(NOT_SUPPORTED, "This loyalty provider does not send codes.")

	def on_make_invoice(self, invoice, claim, has_claim: bool) -> None:
		"""make_invoice is about to save the bill. `claim` is the till's `pos_loyalty` payload ({points, ...}),
		None/empty to drop the points; `has_claim` is False when the payload has no `pos_loyalty` key (a reopened
		dialog), which keeps what is on the bill. Raise to refuse the payment."""
		return None

	def on_invoice_validate(self, invoice) -> None:
		"""Called from the POS Invoice / Sales Invoice `before_validate` hook while this provider is active."""
		return None

	def on_invoice_submit(self, invoice) -> None:
		return None

	def on_invoice_cancel(self, invoice) -> None:
		return None

	def blocker(self):
		"""Why this system cannot be saved as the chosen one on this site, or None. Name what is missing; never
		repeat a configured value."""
		return None

	def missing(self, ctx: Context) -> str | None:
		"""What must be set up before this till can use the provider, in words for a manager; None when ready."""
		return None

	def earns_by_itself(self) -> bool:
		"""True when the provider awards points from its own hooks even while another one is chosen."""
		return False

	def discounted_points(self, invoice) -> float:
		"""The money points took off this bill's discount. 0 for a provider that redeems as a payment."""
		return 0.0

	def bill_points(self, bills: list) -> dict:
		"""{bill: {used, value, earned, state?}} for those of the POS Invoices this provider has points on. `value` is
		the money the used points paid; `state` only when the provider knows better than the bill's own."""
		return {}

	def open_bills(self) -> list:
		"""Names of draft bills that hold points of this provider."""
		return []

	def earning_companies(self) -> set:
		"""Companies whose bills earn in this provider's points other than through URY's tills, as far as this site
		knows. Used to refuse a points liability where points cross companies."""
		return set()

	def outstanding_points(self, company, as_of) -> dict:
		"""{members, points, value, currency}: the points members of `company` still hold as of `as_of`, totals only.
		Raises LoyaltyError when it cannot tell."""
		raise LoyaltyError(NOT_SUPPORTED, f"{self.title or self.name} cannot report the points outstanding.")

	def awards_through_erpnext(self) -> bool:
		"""True when earning runs through ERPNext's Loyalty Point Entry (the double-award guard allows it)."""
		return False
