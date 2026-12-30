"""`frappe.boot.ury_pos_loyalty`: the POS shows its Loyalty panel, and Serve its attach-member control, only when set.

{method_root: "ury.loyalty.api", provider, lookup_only, capabilities: {...}}. `lookup_only` is true for a captain
without a till role (Serve may look members up; points stay with the till).
"""

import frappe

from ury.loyalty import registry
from ury.loyalty.api import LOOKUP_ROLES, POS_ROLES, context

METHOD_ROOT = "ury.loyalty.api"


def boot_session(bootinfo):
	user = frappe.session.user
	if not user or user == "Guest":
		return
	roles = set(frappe.get_roles(user))
	if not set(LOOKUP_ROLES) & roles:
		return
	try:
		provider = registry.active_provider()
		if not provider:
			return
		capabilities = provider.capabilities(context(user)).as_dict()
	except Exception:
		# loyalty must never stop the POS from booting
		frappe.log_error(title="ury loyalty: boot")
		return
	bootinfo.ury_pos_loyalty = {
		"method_root": METHOD_ROOT,
		"provider": provider.name,
		"lookup_only": not set(POS_ROLES) & roles,
		"capabilities": capabilities,
	}
