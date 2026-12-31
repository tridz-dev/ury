import click
import frappe

from ury.setup_customizations import after_install as setup


def ensure_role_permissions():
	"""Apply URY's role-permission baseline on a freshly installed site.

	Frappe's installer calls `set_all_patches_as_completed(app)` at the end of
	`install_app()` (frappe/installer.py) -- every patch an app ships is
	written straight into Patch Log *without ever being executed*, on the
	assumption that a brand-new site already reflects their end state. That
	assumption does not hold for URY: this app's permission model lives
	entirely inside patches (`patches/v2_0/default_permissions` for the
	permlevel-0 baseline of URY Captain/Cashier/Manager, and
	`patches/v3_26/grant_item_yield_standard_permlevel` for the permlevel-1
	grant that compensates the yield-standard fields' `permlevel: 1` raise).
	Custom Field *fixtures*, by contrast, DO sync on install.

	The result on any byte-fresh site (i.e. every CI run) was:
	  * Item.custom_yield_* correctly raised to permlevel 1 (fixture synced),
	  * and URY Manager holding **no Item DocPerm at all** -- not permlevel 1,
	    not even permlevel 0 -- because neither patch ever ran.

	So `update_yield_standards()` blew up for a legitimate URY Manager at the
	*base* `check_permission("write")`, long before permlevel came into it.
	Long-lived dev benches never showed this: they installed URY before these
	patches existed, so `bench migrate` ran them for real.

	Re-running both patch bodies here (they are idempotent) gives a fresh
	install the same permission state a migrated one has.
	"""
	from ury.patches.v2_0 import default_permissions
	from ury.patches.v3_26 import grant_item_yield_standard_permlevel
	from ury.patches.v3_47 import add_department_head_role_permissions
	from ury.patches.v3_57 import grant_purchase_schedule_role_access
	from ury.patches.v3_55 import grant_production_roles_material_request_and_plan_read
	from ury.patches.v3_63 import grant_department_stock_entry_permissions
	from ury.patches.v3_55 import grant_report_permissions
	from ury.patches.v16_0 import grant_kitchen_screen_permissions

	default_permissions.execute()
	grant_item_yield_standard_permlevel.execute()
	add_department_head_role_permissions.execute()
	grant_purchase_schedule_role_access.execute()
	# Also re-applies the v3_47 grants; adds the Production Manager report reads.
	grant_production_roles_material_request_and_plan_read.execute()
	grant_department_stock_entry_permissions.execute()
	grant_report_permissions.execute()
	grant_kitchen_screen_permissions.execute()
	frappe.db.commit()


def ensure_ordering_setup():
	"""Records and fields the ordering patches create.

	Frappe marks an app's patches as done on a new site without running them
	(see ensure_role_permissions), so a new site gets the service modes, the
	POS Invoice and POS Profile fields and the `Web` order source here. The
	patch bodies are idempotent and keep existing rows.
	"""
	from ury.patches.v3_55 import add_web_order_source
	from ury.patches.v16_0 import (
		add_collection_code_field,
		add_service_mode_fields,
		init_table_qr_epoch,
		seed_service_modes,
	)

	add_web_order_source.execute()
	seed_service_modes.execute()
	add_service_mode_fields.execute()
	init_table_qr_epoch.execute()
	add_collection_code_field.execute()


def set_pos_invoice_type():
	"""URY's POS creates POS Invoices. ERPNext v16 added POS Settings
	invoice_type, defaulting to "Sales Invoice" on new sites, which makes
	every URY order fail. v15 has no such field, so skip it there."""
	if frappe.get_meta("POS Settings").has_field("invoice_type"):
		frappe.db.set_single_value("POS Settings", "invoice_type", "POS Invoice")


def after_install():
    try:
        print("Setting up URY...")
        set_pos_invoice_type()
        setup()
        from ury.patches.v16_0 import add_loyalty_indexes

        add_loyalty_indexes.execute()
        from ury.ury.brief_admin import ensure_default

        ensure_default()

        click.secho("Thank you for installing URY App!", fg="green")


    except:
        pass

    # Deliberately OUTSIDE the bare-except above: a silently skipped
    # permission baseline is exactly the failure mode this function exists to
    # prevent, so it must fail loudly rather than leave the site half-set-up.
    ensure_role_permissions()
    ensure_ordering_setup()


def before_tests():
	"""frappe.utils.install.before_tests() (the default hook) no-ops
	whenever more than one app is installed -- which is always true here
	(ury + erpnext + hrms + payments) -- so the setup wizard never runs on
	this site. That leaves base masters (Gender/Salutation from frappe core,
	Warehouse Type/Customer Group/Territory from erpnext, a default Company)
	missing, and the test runner's ad-hoc test records for those doctypes
	then crash with LinkValidationError/MandatoryError one at a time as each
	is discovered, before any real test in the app executes.

	This mirrors the exact recipe already proven out in
	.github/workflows/test.yml's "Setup Frappe" step (see the comment there
	for the full history) -- frappe core's own install_fixtures (Gender,
	Salutation, ...), then the actual setup_complete() the wizard calls
	(Company, erpnext's install_fixtures, defaults), each independently
	wrapped since setup_complete() errors partway through on an unrelated
	Sales Person nested-set issue but every fixture needed here is created
	earlier in its sequence and survives that -- plus the one fixture that
	comes after it (Warehouse Type: Transit) seeded explicitly as a
	fallback.
	"""
	frappe.clear_cache()

	from frappe.desk.page.setup_wizard.install_fixtures import install as frappe_install_fixtures

	try:
		frappe_install_fixtures()
	except Exception as e:
		print("frappe install_fixtures failed (expected, see workflow comment):", e)

	fy_start, fy_end = _test_fiscal_year_bounds()

	if not frappe.get_list("Company"):
		from erpnext.setup.setup_wizard.setup_wizard import setup_complete

		args = frappe._dict(
			{
				"country": "India",
				"currency": "INR",
				"language": "english",
				"company_name": "_Test Company",
				"company_abbr": "_TC",
				"fy_start_date": fy_start,
				"fy_end_date": fy_end,
				"chart_of_accounts": "Standard",
				"domain": "Retail",
				"domains": ["Retail"],
				"timezone": "Asia/Kolkata",
				"setup_demo": 0,
			}
		)
		try:
			setup_complete(args)
		except Exception as e:
			print("setup_complete partially failed (expected, see workflow comment):", e)

	frappe.db.commit()

	if not frappe.db.exists("Warehouse Type", "Transit"):
		frappe.get_doc({"doctype": "Warehouse Type", "name": "Transit"}).insert(ignore_permissions=True)

	if frappe.get_list("Company") and not frappe.defaults.get_global_default("company"):
		frappe.db.set_default("company", frappe.get_list("Company", pluck="name")[0])

	scope_stale_global_fiscal_years()
	frappe.db.commit()


def _test_fiscal_year_bounds():
	"""Fiscal year the test site is set up with: the one covering today.

	ERPNext's Fiscal Year test records (test_fiscal_year.test_record_generator)
	create a company-less "_Test Fiscal Year <y>" for every calendar year
	from 2012 to today+25 EXCEPT the current one, assuming the site's own
	fiscal year is the current year (erpnext's own before_tests does that).
	A fixed year here collides with one of those records once the calendar
	moves on. The start month/day comes from site config
	`ury_test_fiscal_year_start` ("MM-DD", default "01-01", matching the
	calendar years ERPNext's records use)."""
	from frappe.utils import add_days, add_years, getdate

	today = getdate()
	raw = frappe.conf.get("ury_test_fiscal_year_start") or "01-01"
	try:
		month, day = (int(p) for p in str(raw).split("-"))
		# Validate against a leap year so "02-29" is rejected rather than
		# failing only in non-leap years.
		getdate(f"2024-{month:02d}-{day:02d}")
		if (month, day) == (2, 29):
			raise ValueError
	except ValueError:
		frappe.throw(f'Site config ury_test_fiscal_year_start must be "MM-DD" (not 02-29), got {raw!r}')
	start = getdate(f"{today.year}-{month:02d}-{day:02d}")
	if start > today:
		start = add_years(start, -1)
	return str(start), str(add_days(add_years(start, 1), -1))


def scope_stale_global_fiscal_years():
	"""Repair sites set up before the fiscal year followed the calendar.

	A company-less Fiscal Year that does not cover today (e.g. the "2024"
	the wizard made when before_tests pinned 2024) blocks ERPNext's
	company-less "_Test Fiscal Year <y>" record for that year with an
	overlap NameError, which aborts every FrappeTestCase module before its
	first test. Scoping such a year to the default company keeps it valid
	for that company and lets the test record load (ERPNext only treats
	two years as overlapping when both are company-less or share a company).
	"""
	from frappe.utils import getdate

	company = frappe.defaults.get_global_default("company")
	if not company:
		return
	today = getdate()
	fy = frappe.qb.DocType("Fiscal Year")
	fyc = frappe.qb.DocType("Fiscal Year Company")
	stale = (
		frappe.qb.from_(fy)
		.left_join(fyc)
		.on(fyc.parent == fy.name)
		.select(fy.name)
		.where(fyc.name.isnull())
		.where(fy.name.not_like("\\_Test%"))
		.where((fy.year_start_date > today) | (fy.year_end_date < today))
	).run(pluck=True)
	for name in stale:
		doc = frappe.get_doc("Fiscal Year", name)
		doc.append("companies", {"company": company})
		doc.save(ignore_permissions=True)
		print(f"Scoped stale company-less Fiscal Year {name} to {company}")
