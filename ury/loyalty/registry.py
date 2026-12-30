"""Provider registry.

Apps register providers in hooks.py:

    ury_loyalty_providers = ["myengine:myapp.loyalty.MyEngineProvider"]

The built-in `erpnext` provider is always present. The active provider is chosen by URY Loyalty Settings, never by
hook order; a name registered twice keeps the first registration (URY's own `erpnext` cannot be replaced).
"""

import frappe

from ury.loyalty.provider import DISABLED, PROVIDER_DOWN, LoyaltyError, LoyaltyProvider

BUILT_IN = {"erpnext": "ury.loyalty.providers.erpnext.ERPNextLoyaltyProvider"}
HOOK = "ury_loyalty_providers"


def parse_entry(entry):
	""" "name:dotted.path.Class" -> (name, path); None for a malformed entry."""
	if not isinstance(entry, str) or ":" not in entry:
		return None
	name, _sep, path = entry.partition(":")
	name, path = name.strip(), path.strip()
	if not name or not path or not all(part.isidentifier() for part in path.split(".")):
		return None
	return name, path


def registered(hook_entries=None):
	"""{name: dotted path} for every provider: the built-ins first, then the hook entries."""
	entries = frappe.get_hooks(HOOK) if hook_entries is None else hook_entries
	out = dict(BUILT_IN)
	for entry in entries or []:
		parsed = parse_entry(entry)
		if parsed and parsed[0] not in out:
			out[parsed[0]] = parsed[1]
	return out


def provider_names():
	return list(registered())


def load_class(name):
	path = registered().get(name)
	if not path:
		raise LoyaltyError(DISABLED, f"Loyalty provider {name!r} is not installed.")
	try:
		cls = frappe.get_attr(path)
	except Exception:
		frappe.log_error(title=f"ury loyalty: cannot load provider {name}")
		raise LoyaltyError(PROVIDER_DOWN, "The loyalty provider could not be loaded.", retryable=False)
	if not (isinstance(cls, type) and issubclass(cls, LoyaltyProvider)):
		raise LoyaltyError(PROVIDER_DOWN, f"{path} is not a LoyaltyProvider.")
	return cls


def get_provider(settings=None, name=None):
	"""The provider instance for `name`, or the active one in URY Loyalty Settings."""
	if settings is None:
		settings = get_settings()
	name = name or (settings.get("provider") if settings else None) or "erpnext"
	cls = load_class(name)
	provider = cls(settings)
	provider.name = name
	return provider


def get_settings():
	return frappe.get_cached_doc("URY Loyalty Settings")


def active_provider():
	"""The active provider, or None when loyalty is off (settings disabled or the DocType not migrated yet)."""
	try:
		settings = get_settings()
	except Exception:
		# not migrated yet (no DocType) or a broken settings row: loyalty stays off, the till keeps working
		return None
	if not settings.get("enabled"):
		return None
	return get_provider(settings)
