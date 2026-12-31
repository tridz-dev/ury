import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import flt

from ury.loyalty import booking, guard, registry, status


class URYLoyaltySettings(Document):
	@property
	def mode(self):
		"""The one choice the form shows, over the stored `enabled` and `provider`."""
		return status.mode_of(self)

	@mode.setter
	def mode(self, value):
		pass  # the form sets `enabled` and `provider`

	def validate(self):
		self.provider = (self.provider or "erpnext").strip()
		if self.provider not in registry.provider_names():
			frappe.throw(_("Loyalty provider {0} is not installed.").format(self.provider))
		if self.redeem_step is not None and self.redeem_step < 1:
			self.redeem_step = 1
		self.validate_program_companies()
		self.validate_discount_booking()
		if self.enabled:
			provider = registry.get_provider(self, self.provider)
			guard.check(provider, {row.company for row in self.program_companies} or None)
		status.check_change(self)
		status.check_blockers(self)

	def validate_discount_booking(self):
		if self.discount_booking != booking.TO_ACCOUNT:
			return
		account = self.redemption_account and frappe.db.get_value(
			"Account", self.redemption_account, ["is_group", "report_type"], as_dict=True
		)
		if not account or account.is_group or account.report_type != "Profit and Loss":
			frappe.throw(_("Choose a Loyalty Account: an expense account that is not a group."))

	def validate_program_companies(self):
		rows = self.program_companies or []
		if not rows:
			return
		program_of = {}
		for row in rows:
			company = frappe.db.get_value("Loyalty Program", row.loyalty_program, "company")
			if company != row.company:
				frappe.throw(
					_("Row {0}: Loyalty Program {1} belongs to {2}, not {3}.").format(
						row.idx, row.loyalty_program, company, row.company
					)
				)
			if program_of.setdefault(row.company, row.loyalty_program) != row.loyalty_program:
				frappe.throw(
					_("Row {0}: {1} is already mapped to {2}. Use one program per company.").format(
						row.idx, row.company, program_of[row.company]
					)
				)
		owners = {row.loyalty_program for row in rows if row.is_owner}
		if len(owners) != 1:
			frappe.throw(_("Mark exactly one owner company in the shared program."))
		factors = {
			program: flt(frappe.db.get_value("Loyalty Program", program, "conversion_factor"))
			for program in set(program_of.values())
		}
		if len(set(factors.values())) > 1:
			listed = ", ".join(f"{p}: {v}" for p, v in sorted(factors.items()))
			frappe.throw(
				_(
					"Every program in a shared program needs the same point value (Conversion Factor). Now: {0}"
				).format(listed)
			)

	def on_update(self):
		# the till reads the capabilities from the boot
		frappe.clear_cache()


@frappe.whitelist()
def get_status():
	frappe.only_for(("System Manager", "URY Manager", "URY Admin"))
	return {"choices": status.choices(), "lines": status.lines()}
