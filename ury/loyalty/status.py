"""What URY Loyalty Settings shows: one mode (Off, ERPNext loyalty, or an installed provider), what is active and
missing, and the open bills a change of mode leaves on the system they started with."""

import frappe
from frappe import _

from ury.loyalty import guard, modes, registry

OFF = "off"


def mode_of(settings):
	if not settings.get("enabled"):
		return OFF
	return settings.get("provider") or "erpnext"


def installed(settings=None):
	"""{name: provider} of every provider that loads; one that does not is logged and left out."""
	settings = settings or registry.get_settings()
	out = {}
	for name in registry.provider_names():
		try:
			out[name] = registry.get_provider(settings, name)
		except Exception:
			frappe.log_error(title=f"ury loyalty: provider {name} not available")
	return out


def title_of(name, provider):
	return provider.title or name


def choices(settings=None):
	listed = [{"value": OFF, "label": _("Off")}]
	for name, provider in installed(settings).items():
		listed.append({"value": name, "label": title_of(name, provider)})
	return listed


def open_bills(settings=None):
	"""Draft bills that hold reserved or used points, from every provider."""
	names = set()
	for name, provider in installed(settings).items():
		try:
			names.update(provider.open_bills())
		except Exception:
			frappe.log_error(title=f"ury loyalty: open bills of {name}")
	return sorted(names)


def till_profiles():
	"""The POS Profiles of URY's point of sale."""
	fields = ["name", "company"]
	if frappe.db.has_column("POS Profile", modes.TILL_FIELD):
		fields.append(modes.TILL_FIELD)
	return frappe.get_all("POS Profile", filters={"branch": ["is", "set"], "disabled": 0}, fields=fields)


def still_awarding(titles):
	return _(
		"{0} still awards points on its own, so ERPNext loyalty would award them twice. Update its connector. Do not "
		"disable it: returns and cancellations of earlier bills would no longer be sent back."
	).format(titles)


def check_change(doc):
	"""On save: refuse a change that would award points twice, and list the open bills a change does not move."""
	before = doc.get_doc_before_save()
	old = mode_of(before) if before else None
	new = mode_of(doc)
	if old is None or old == new:
		return
	providers = installed(doc)
	chosen = providers.get(new)
	if chosen and chosen.awards_through_erpnext():
		earning = [title_of(n, p) for n, p in providers.items() if n != new and p.earns_by_itself()]
		# even with no Loyalty Program yet: the one made later would award next to it
		if earning:
			frappe.throw(still_awarding(", ".join(earning)), title=_("Points would be awarded twice"))
	bills = open_bills(doc)
	if bills:
		frappe.msgprint(
			_(
				"These open bills hold loyalty points and keep the system they started with: {0}. Close them, or take "
				"the points off before changing."
			).format(", ".join(bills[:50])),
			title=_("Open bills with points"),
			indicator="orange",
		)


def check_blockers(doc):
	"""On save: a chosen system that cannot work on this site is not saved."""
	if not doc.enabled:
		return
	blocker = registry.get_provider(doc, doc.provider).blocker()
	if blocker:
		frappe.throw(blocker, title=_("Loyalty is not set up"))


def lines(settings=None):
	"""[{ok, text}]: what is active now and what is missing."""
	settings = settings or registry.get_settings()
	mode = mode_of(settings)
	providers = installed(settings)
	out = []

	def say(ok, text):
		out.append({"ok": ok, "text": text})

	chosen = providers.get(mode)
	if mode == OFF:
		say(True, _("Loyalty is off. URY's point of sale shows none, and its bills earn and use no points."))
	elif not chosen:
		say(False, _("The provider {0} is not available. Choose another mode.").format(mode))
	else:
		say(True, _("Active: {0}.").format(title_of(mode, chosen)))

	profiles = till_profiles()
	if chosen:
		from ury.loyalty.provider import Context

		for company in sorted({row.company for row in profiles}):
			missing = chosen.missing(Context(user=frappe.session.user, company=company))
			if missing:
				say(False, missing)
		off = [row.name for row in profiles if row.get(modes.TILL_FIELD) == 0]
		if off:
			say(False, _("Switched off on these points of sale: {0}.").format(", ".join(off)))
	for name, provider in providers.items():
		if name != mode and provider.earns_by_itself():
			say(False, still_awarding(title_of(name, provider)))
	bills = open_bills(settings)
	if bills:
		say(True, _("Open bills holding points: {0}.").format(", ".join(bills[:20])))
	return out
