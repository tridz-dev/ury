import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import flt

from ury.loyalty import accounting, guard, liability, registry, status


class URYLoyaltySettings(Document):
	@property
	def mode(self):
		"""The one choice the form shows, over the stored `enabled` and `provider`."""
		return status.mode_of(self)

	@mode.setter
	def mode(self, value):
		pass  # the form sets `enabled` and `provider`

	def validate_higher_perm_levels(self):
		"""Frappe silently puts back what the user may not write. Say so instead: with customised permissions a
		change of system or of accounts would look saved and not be."""
		guarded = [f for f in self.meta.fields if f.permlevel and f.fieldtype not in ("HTML", "Section Break", "Column Break")
			and not f.get("is_virtual")]
		sent = {f.fieldname: self.get(f.fieldname) for f in guarded}
		super().validate_higher_perm_levels()
		dropped = [
			_(f.label) for f in guarded
			if _plain(self.get(f.fieldname)) != _plain(sent[f.fieldname])
			# a user who may not read the field sends nothing for it; an explicit 0 is a change like any other
			and (sent[f.fieldname] not in (None, "", []) or self.has_permlevel_access_to(f.fieldname, permission_type="read"))
		]
		if dropped:
			frappe.throw(
				_("Your roles may not change: {0}. Nothing was saved. Check Role Permission Manager.").format(
					", ".join(dropped)
				),
				frappe.PermissionError,
			)

	def validate(self):
		self.provider = (self.provider or "erpnext").strip()
		if self.provider not in registry.provider_names():
			frappe.throw(_("Loyalty provider {0} is not installed.").format(self.provider))
		if self.redeem_step is not None and self.redeem_step < 1:
			self.redeem_step = 1
		self.validate_program_companies()
		accounting.validate(self)
		if self.enabled:
			provider = registry.get_provider(self, self.provider)
			guard.check(provider, {row.company for row in self.program_companies} or None)
		status.check_change(self)
		status.check_blockers(self)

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
		left = liability.to_close()
		if left:
			frappe.msgprint(
				_("The points liability of {0} is no longer kept. Its balance stays in the books until an accounts role posts "
				"the closing entry.").format(", ".join(left)),
				indicator="orange",
			)


def _plain(value):
	"""A value to compare: empty values are alike, numbers by value, table rows by their data."""
	if isinstance(value, list):
		return [
			{key: _plain(row.get(key)) for key in row.meta.get_fieldnames_with_value()} if hasattr(row, "meta") else row
			for row in value
		] or ""
	if value in (None, "", 0, "0"):
		return ""
	try:
		return flt(float(value))
	except (TypeError, ValueError):
		return str(value)


@frappe.whitelist()
def left_behind(mode):
	frappe.has_permission("URY Loyalty Settings", "write", throw=True)
	return status.left_behind(mode)


@frappe.whitelist()
def get_status():
	frappe.has_permission("URY Loyalty Settings", "read", throw=True)
	if not frappe.get_doc("URY Loyalty Settings").has_permlevel_access_to("enabled", permission_type="read"):
		# the form would show the unreadable fields as empty, which reads as "off"
		return {"no_access": 1, "choices": [], "lines": [{"ok": False, "text": _(
			"No access: your roles may not see the loyalty system. Check Role Permission Manager.")}]}
	return {"choices": status.choices(), "lines": status.lines()}
