"""Off / ERPNext / external provider: what a bill may earn and use, at which till, and what may be changed."""

import unittest
from contextlib import contextmanager
from unittest.mock import MagicMock, patch

import frappe

from ury.loyalty import api, boot, guard, modes
from ury.loyalty import invoice as loyalty_invoice
from ury.loyalty import provider as p
from ury.loyalty.providers.erpnext import ERPNextLoyaltyProvider
from ury.loyalty.tests.utils import FakeDoc, settings


def external(redeem_mode="discount", **values):
	prov = MagicMock()
	prov.name = "engine"
	prov.redeem_mode = redeem_mode
	prov.awards_through_erpnext.return_value = False
	prov.settings = settings(provider="engine", **values)
	return prov


def erpnext():
	prov = MagicMock()
	prov.name = "erpnext"
	prov.redeem_mode = "tender"
	prov.awards_through_erpnext.return_value = True
	return prov


class Site:
	"""The rows the mode checks read: POS Profiles, and what is already stored on bills."""

	def __init__(self, enabled=1, profile_on=1, stored=None):
		self.settings = settings(enabled=enabled)
		self.profiles = {"Till": frappe._dict(branch="B1", ury_loyalty_enabled=profile_on),
			"Back Office": frappe._dict(branch=None, ury_loyalty_enabled=1)}
		self.stored = stored or {}

	def get_value(self, doctype, name, fields, as_dict=False, **kw):
		row = (self.profiles if doctype == "POS Profile" else self.stored).get(name)
		if row is None:
			return None
		if isinstance(fields, str):
			return row.get(fields)
		return frappe._dict((f, row.get(f)) for f in fields) if as_dict else [row.get(f) for f in fields]


@contextmanager
def site(provider, **values):
	world = Site(**values)
	db = MagicMock()
	db.get_value.side_effect = world.get_value
	db.has_column.return_value = True
	active = provider if world.settings.enabled else None
	with (
		patch.object(frappe, "db", db),
		patch.object(loyalty_invoice.registry, "get_settings", return_value=world.settings),
		patch.object(loyalty_invoice, "_provider", return_value=active),
		patch.object(frappe, "throw", side_effect=frappe.ValidationError),
		patch.object(loyalty_invoice, "_", side_effect=str),
	):
		yield world


def bill(**values):
	return FakeDoc({"name": "POS-1", "pos_profile": "Till", "customer": "C", "loyalty_program": "LP", **values})


class TestOff(unittest.TestCase):
	def test_a_till_bill_earns_nothing_when_loyalty_is_off(self):
		doc = bill()
		with site(erpnext(), enabled=0):
			loyalty_invoice.before_validate(doc)
		self.assertIsNone(doc.loyalty_program)

	def test_a_till_switched_off_earns_nothing_and_asks_no_provider(self):
		doc, prov = bill(), erpnext()
		with site(prov, profile_on=0):
			loyalty_invoice.before_validate(doc)
			loyalty_invoice.on_make_invoice(doc, {"pos_loyalty": {"points": 5}})
		self.assertIsNone(doc.loyalty_program)
		prov.on_invoice_validate.assert_not_called()
		prov.on_make_invoice.assert_not_called()

	def test_points_cannot_be_newly_used_when_off(self):
		doc = bill(redeem_loyalty_points=1, loyalty_points=10)
		with site(erpnext(), enabled=0), self.assertRaises(frappe.ValidationError):
			loyalty_invoice.before_validate(doc)

	def test_an_open_bill_that_holds_points_keeps_erpnext(self):
		doc = bill(redeem_loyalty_points=1, loyalty_points=10)
		with site(erpnext(), enabled=0, stored={"POS-1": {"redeem_loyalty_points": 1, "loyalty_program": "LP"}}):
			loyalty_invoice.before_validate(doc)
		self.assertEqual((doc.loyalty_program, doc.redeem_loyalty_points), ("LP", 1))

	def test_erpnext_loyalty_outside_the_ury_till_is_left_alone(self):
		for doc in (bill(pos_profile="Back Office"), FakeDoc(name="SI-1", doctype="Sales Invoice", loyalty_program="LP")):
			with site(erpnext(), enabled=0):
				loyalty_invoice.before_validate(doc)
			self.assertEqual(doc.loyalty_program, "LP")


class TestExternal(unittest.TestCase):
	def test_erpnext_points_cannot_be_newly_used(self):
		doc = bill(redeem_loyalty_points=1, loyalty_points=10)
		with site(external(redemption_account="A")), self.assertRaises(frappe.ValidationError):
			loyalty_invoice.before_validate(doc)

	def test_an_open_erpnext_points_bill_keeps_its_program(self):
		doc, prov = bill(redeem_loyalty_points=1, loyalty_points=10), external()
		with site(prov, stored={"POS-1": {"redeem_loyalty_points": 1, "loyalty_program": "LP"}}):
			loyalty_invoice.before_validate(doc)
		self.assertEqual(doc.loyalty_program, "LP")
		prov.on_invoice_validate.assert_not_called()


class TestOutsideTheTill(unittest.TestCase):
	def test_erpnext_points_stay_blocked_on_a_sales_invoice_and_the_message_says_what_to_do(self):
		doc = FakeDoc(name="SI-1", doctype="Sales Invoice", loyalty_program="LP", redeem_loyalty_points=1, loyalty_points=10)
		with site(external(redemption_account="A")):
			with self.assertRaises(frappe.ValidationError):
				loyalty_invoice.before_validate(doc)
			self.assertIn("Redeem Loyalty Points", frappe.throw.call_args.args[0])


class TestReturnKeepsSystem(unittest.TestCase):
	def test_a_return_takes_the_originals_program_not_the_customers(self):
		for stored, expected in ((None, None), ("LP Old", "LP Old")):
			doc = bill(name="R1", is_return=1, return_against="POS-1", loyalty_program="LP")
			with (
				site(external(), stored={"POS-1": {"loyalty_program": stored}}),
				patch.object(loyalty_invoice, "_original", return_value=None),
			):
				loyalty_invoice.before_validate(doc)
			self.assertEqual(doc.loyalty_program, expected)


class TestEarningSystem(unittest.TestCase):
	"""What another app reads before it awards points for a bill."""

	def ask(self, prov, doc=None, **site_values):
		with site(prov, **site_values), patch.object(modes.registry, "get_provider", return_value=prov):
			return modes.earning_system(doc or bill(docstatus=1))

	def test_it_names_the_system_of_the_till(self):
		self.assertEqual(self.ask(external()), "external")
		self.assertEqual(self.ask(erpnext()), "erpnext")
		self.assertEqual(self.ask(external(), enabled=0), "off")
		self.assertEqual(self.ask(external(), profile_on=0), "off")

	def test_a_system_preset_on_a_draft_is_not_believed(self):
		self.assertEqual(self.ask(erpnext(), bill(docstatus=0, ury_loyalty_system="external")), "erpnext")

	def test_submit_writes_over_a_preset_system(self):
		from ury.loyalty import invoice

		doc = bill(docstatus=1, ury_loyalty_system="external")
		prov = erpnext()
		with site(prov), patch.object(modes.registry, "get_provider", return_value=prov):
			invoice._write_system(doc)
		self.assertEqual(doc.get("ury_loyalty_system"), "erpnext")

	def test_a_preset_system_does_not_stay_when_the_settings_cannot_be_read(self):
		from ury.loyalty import invoice

		doc = bill(docstatus=1, ury_loyalty_system="external")
		with site(erpnext()), patch.object(modes.registry, "get_settings", side_effect=RuntimeError), patch.object(
			invoice.frappe, "log_error"
		):
			invoice._write_system(doc)
		self.assertFalse(doc.get("ury_loyalty_system"))

	def test_a_bill_holding_erpnext_points_stays_erpnexts(self):
		doc = bill(docstatus=1, redeem_loyalty_points=1, loyalty_program="LP")
		self.assertEqual(self.ask(external(), doc), "erpnext")

	def test_bills_outside_urys_point_of_sale_are_none_of_urys_business(self):
		for doc in (bill(pos_profile="Back Office", loyalty_program=None), bill(pos_profile=None, loyalty_program=None),
				FakeDoc(name="SI-1", doctype="Sales Invoice")):
			self.assertIsNone(self.ask(external(), doc))

	def test_a_bill_outside_the_till_that_erpnext_awards_is_not_awarded_again(self):
		doc = FakeDoc(name="SI-1", doctype="Sales Invoice", loyalty_program="LP")
		self.assertEqual(self.ask(erpnext(), doc), "erpnext")
		self.assertEqual(self.ask(external(), doc, enabled=0), "erpnext")

	def test_a_bill_keeps_the_system_of_its_time(self):
		self.assertEqual(self.ask(erpnext(), bill(docstatus=1, ury_loyalty_system="external")), "external")
		self.assertEqual(self.ask(external(), bill(docstatus=1, ury_loyalty_system="off")), "off")

	def test_the_system_is_written_on_the_bill_when_it_is_submitted(self):
		doc = bill(docstatus=1)
		prov = external()
		with site(prov), patch.object(modes.registry, "get_provider", return_value=prov):
			loyalty_invoice.before_submit(doc)
		self.assertEqual(doc.ury_loyalty_system, "external")

	def test_an_unreadable_system_never_stops_a_sale(self):
		doc = bill(docstatus=1)
		with site(external()), patch.object(modes.registry, "get_settings", side_effect=RuntimeError), patch.object(
			frappe, "log_error"
		):
			loyalty_invoice.before_submit(doc)
		self.assertIsNone(doc.get("ury_loyalty_system"))

	def test_unreadable_settings_are_an_error_not_an_answer(self):
		with site(external()), patch.object(modes.registry, "get_settings", side_effect=RuntimeError):
			with self.assertRaises(RuntimeError):
				modes.earning_system(bill())


class TestProgramGuard(unittest.TestCase):
	earning = ()

	def save(self, prov, to_date=None, company="Co"):
		program = FakeDoc(doctype="Loyalty Program", name="LP", company=company, from_date="2020-01-01", to_date=to_date)
		with (
			patch.object(guard.registry, "active_provider", return_value=prov),
			patch.object(guard, "earning_by_itself", return_value=list(self.earning)),
			patch.object(guard.frappe, "throw", side_effect=frappe.ValidationError),
			patch.object(guard, "_", side_effect=str),
			patch.object(guard, "today", return_value="2026-12-31"),
		):
			guard.on_program_validate(program)

	def test_a_running_program_cannot_be_created_or_reopened_next_to_an_external_provider(self):
		for to_date in (None, "2027-06-30", "2026-12-31"):
			with self.assertRaises(frappe.ValidationError):
				self.save(external(), to_date)

	def test_ending_one_and_other_modes_are_allowed(self):
		self.save(external(), "2026-12-30")
		self.save(erpnext())
		self.save(None)
		self.save(external(program_companies=[frappe._dict(company="Other", loyalty_program="X")]))


	def test_no_program_next_to_a_provider_that_still_earns_by_itself(self):
		self.earning = ["External"]
		for prov in (erpnext(), None):
			with self.assertRaises(frappe.ValidationError):
				self.save(prov)
		self.save(erpnext(), "2026-12-30")  # ending one is always allowed


class TestTillSetup(unittest.TestCase):
	def boot(self, roles, missing, profile_on=1):
		prov = MagicMock()
		prov.name = "erpnext"
		prov.capabilities.return_value = p.Capabilities()
		prov.missing.return_value = missing
		info = frappe._dict()
		with (
			patch.object(boot, "frappe") as fr,
			patch.object(boot.registry, "active_provider", return_value=prov),
			patch.object(boot, "context", return_value=p.Context(user="u", pos_profile="Till")),
			patch.object(boot.modes, "profile_on", return_value=bool(profile_on)),
		):
			fr.session.user = "u@example.com"
			fr.get_roles.return_value = roles
			boot.boot_session(info)
		return info

	def test_missing_program_is_told_to_a_manager_and_hidden_from_a_cashier(self):
		manager = self.boot(["URY Manager"], "No active Loyalty Program")
		self.assertEqual(manager.ury_pos_loyalty_missing, "No active Loyalty Program")
		self.assertNotIn("ury_pos_loyalty", manager)
		self.assertEqual(self.boot(["URY Cashier"], "No active Loyalty Program"), {})

	def test_a_till_switched_off_has_no_loyalty(self):
		self.assertEqual(self.boot(["URY Manager"], None, profile_on=0), {})

	def test_the_api_refuses_a_till_switched_off(self):
		with (
			patch.object(api.registry, "active_provider", return_value=erpnext()),
			patch.object(api.modes, "profile_on", return_value=False),
			patch.object(api, "_", side_effect=str),
			self.assertRaises(p.LoyaltyError),
		):
			api._provider("Till")

	def test_erpnext_says_what_is_missing(self):
		prov = ERPNextLoyaltyProvider(settings())
		with patch.object(prov, "enrol_program", return_value=None), patch("ury.loyalty.providers.erpnext._", side_effect=str):
			self.assertIn("Loyalty Program", prov.missing(p.Context(user="u", company="Co")))
		with patch.object(prov, "enrol_program", return_value="LP"):
			self.assertIsNone(prov.missing(p.Context(user="u", company="Co")))


if __name__ == "__main__":
	unittest.main()
