"""What URY changes in ERPNext's handling of a bill's points (mixed into its POS and Sales Invoice classes).

- A take back of points never blocks a return or cancel (see `ury.loyalty.adjust.settle_bill`).
- A redemption draws only what is really left in each Loyalty Point Entry, checked on save and on submit.
"""

from frappe.utils import cint

from ury.loyalty import adjust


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
		):
			adjust.check_redemption(self)

	def apply_loyalty_points(self):
		# a return gives points back with a negative figure: ERPNext writes that
		if cint(self.loyalty_points) <= 0:
			return super().apply_loyalty_points()
		adjust.redeem(self)

	def delete_loyalty_point_entry(self):
		adjust.settle_bill(self.doctype, self.name, self.customer, gone=True)
		super().delete_loyalty_point_entry()

	def make_loyalty_point_entry(self):
		super().make_loyalty_point_entry()
		adjust.settle_bill(self.doctype, self.name, self.customer)
