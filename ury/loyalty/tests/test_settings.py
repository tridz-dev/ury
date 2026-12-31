"""URY Loyalty Settings: one mode choice, what is active and missing, and what a change of mode touches."""

import unittest
from contextlib import nullcontext
from unittest.mock import MagicMock, patch

import frappe

from ury.loyalty import status
from ury.loyalty.tests.utils import settings
from ury.ury.doctype.ury_loyalty_settings.ury_loyalty_settings import URYLoyaltySettings


def provider(name, erpnext=False, title=None, earns=False, bills=(), missing=None):
	prov = MagicMock()
	prov.name, prov.title = name, title or name
	prov.awards_through_erpnext.return_value = erpnext
	prov.earns_by_itself.return_value = earns
	prov.open_bills.return_value = list(bills)
	prov.missing.return_value = missing
	return prov


def installed(*providers):
	return patch.object(status, "installed", return_value={p.name: p for p in providers})


class TestMode(unittest.TestCase):
	def test_the_one_choice_is_read_from_the_stored_fields(self):
		self.assertEqual(status.mode_of(settings(enabled=0, provider="engine")), "off")
		self.assertEqual(status.mode_of(settings(enabled=1, provider="")), "erpnext")
		self.assertEqual(status.mode_of(settings(enabled=1, provider="engine")), "engine")

	def test_choices_are_off_erpnext_and_each_installed_provider(self):
		with installed(provider("erpnext", True, "ERPNext loyalty"), provider("engine", title="External")):
			with patch.object(status, "_", side_effect=str):
				self.assertEqual(
					[c["value"] for c in status.choices()], ["off", "erpnext", "engine"]
				)

	def test_open_bills_are_collected_from_every_provider(self):
		with installed(provider("erpnext", True, bills=["POS-1"]), provider("engine", bills=["POS-2", "POS-1"])):
			self.assertEqual(status.open_bills(), ["POS-1", "POS-2"])


class TestModeChange(unittest.TestCase):
	def change(self, new, old, *providers, programs=()):
		doc = MagicMock(spec=URYLoyaltySettings)
		doc.enabled, doc.provider = new
		doc.get.side_effect = lambda key, default=None: getattr(doc, key, default)
		doc.get_doc_before_save.return_value = frappe._dict(enabled=old[0], provider=old[1])
		with (
			installed(*providers),
			patch.object(status, "companies_with_points", return_value=[]) if not isinstance(
				status.companies_with_points, MagicMock
			) else nullcontext(),
			patch.object(status.guard, "active_programs", return_value=list(programs)),
			patch.object(status.frappe, "msgprint") as said,
			patch.object(status.frappe, "throw", side_effect=frappe.ValidationError),
			patch.object(status, "_", side_effect=str),
		):
			status.check_change(doc)
		return said

	def test_open_bills_are_listed_when_the_mode_changes(self):
		said = self.change((0, "erpnext"), (1, "erpnext"), provider("erpnext", True, bills=["POS-9"]))
		self.assertIn("POS-9", said.call_args.args[0])

	def test_what_is_left_behind_is_said_before_and_on_saving(self):
		old = provider("erpnext", True)
		old.outstanding_points.return_value = {"members": 3, "points": 250, "value": 25.0, "currency": "INR"}
		with patch.object(status, "companies_with_points", return_value=["A"]):
			said = self.change((0, "erpnext"), (1, "erpnext"), old)
			with installed(old), patch.object(status.registry, "get_settings", return_value=settings()), patch.object(
				status, "_", side_effect=str
			):
				shown = status.left_behind("off")
				same = status.left_behind("erpnext")
		self.assertEqual(shown, ["A: 3 members hold 250 points worth 25.0 INR."])
		self.assertEqual(same, [])
		self.assertTrue(any("250 points" in str(call) for call in said.call_args_list))

	def test_a_balance_that_cannot_be_read_is_said_not_hidden(self):
		old = provider("engine")
		old.outstanding_points.side_effect = RuntimeError
		with installed(old), patch.object(status, "companies_with_points", return_value=["A"]), patch.object(
			status.registry, "get_settings", return_value=settings(provider="engine")
		), patch.object(status.frappe, "log_error"), patch.object(status, "_", side_effect=str):
			(line,) = status.left_behind("off")
		self.assertIn("could not be read", line)

	def test_nothing_is_said_when_the_mode_stays(self):
		said = self.change((1, "erpnext"), (1, "erpnext"), provider("erpnext", True, bills=["POS-9"]))
		said.assert_not_called()

	def test_erpnext_is_refused_while_another_provider_still_earns(self):
		with self.assertRaises(frappe.ValidationError):
			self.change((1, "erpnext"), (1, "engine"), provider("erpnext", True), provider("engine", earns=True),
				programs=[("LP", "Co")])

	def test_erpnext_is_refused_while_another_provider_earns_even_before_a_program_exists(self):
		with self.assertRaises(frappe.ValidationError):
			self.change((1, "erpnext"), (1, "engine"), provider("erpnext", True), provider("engine", earns=True))


class TestStillAwarding(unittest.TestCase):
	def test_the_advice_is_to_update_never_to_disable(self):
		providers = {"erpnext": provider("erpnext", True), "engine": provider("engine", title="Engine", earns=True)}
		with (
			patch.object(status, "installed", return_value=providers),
			patch.object(status, "till_profiles", return_value=[]),
			patch.object(status, "open_bills", return_value=[]),
			patch.object(status, "_", side_effect=str),
		):
			texts = [line["text"] for line in status.lines(frappe._dict(enabled=0))]
		advice = next(text for text in texts if "Engine" in text)
		self.assertIn("Do not disable it", advice)
		self.assertNotIn("Switch it off", advice)


class TestBlockers(unittest.TestCase):
	def save(self, enabled, message):
		prov = MagicMock()
		prov.blocker.return_value = message
		with (
			patch.object(status.registry, "get_provider", return_value=prov),
			patch.object(status.frappe, "throw", side_effect=frappe.ValidationError),
			patch.object(status, "_", side_effect=str),
		):
			status.check_blockers(settings(enabled=enabled, provider="engine"))

	def test_a_provider_that_cannot_work_is_not_saved(self):
		with self.assertRaises(frappe.ValidationError):
			self.save(1, "a_setting is not set")
		self.save(1, None)
		self.save(0, "a_setting is not set")  # turning loyalty off must always work


if __name__ == "__main__":
	unittest.main()
