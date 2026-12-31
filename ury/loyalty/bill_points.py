"""What URY changes in ERPNext's handling of a bill's points (mixed into its POS and Sales Invoice classes).

- A take back of points never blocks a return or cancel (see `ury.loyalty.adjust.settle_bill`).
- At URY's till with ERPNext loyalty on, a redemption draws only what is really left in each Loyalty Point Entry,
  checked on save and on submit.
- Everywhere else ERPNext does what it does, and only points a discount used but no row deducted are added.
"""

from frappe.utils import cint

from ury.loyalty import adjust, modes, registry


def at_ury_till(bill):
	"""A bill of URY's point of sale while URY runs ERPNext loyalty there."""
	profile = modes.ury_till(bill)
	if not profile:
		return False
	settings = registry.get_settings()
	return bool(
		settings.get("enabled")
		and modes.profile_on(profile)
		and registry.get_provider(settings).awards_through_erpnext()
	)


class ErpnextPoints:
	def validate(self):
		super().validate()
		self.check_real_balance()

	def check_real_balance(self):
		if (
			getattr(self, "redeem_loyalty_points", 0)
			and cint(self.loyalty_points) > 0
			and self.loyalty_program
			and not getattr(self, "is_return", 0)
			and not getattr(self, "is_consolidated", 0)
			and at_ury_till(self)
		):
			adjust.check_redemption(self)

	def apply_loyalty_points(self):
		# a return gives points back with a negative figure: ERPNext writes that
		if cint(self.loyalty_points) <= 0:
			return super().apply_loyalty_points()
		if at_ury_till(self):
			return adjust.redeem(self)
		super().apply_loyalty_points()
		adjust.deduct_missing(self)

	def delete_loyalty_point_entry(self):
		adjust.settle_bill(self.doctype, self.name, self.customer, gone=True)
		super().delete_loyalty_point_entry()

	def make_loyalty_point_entry(self):
		super().make_loyalty_point_entry()
		adjust.settle_bill(self.doctype, self.name, self.customer)
