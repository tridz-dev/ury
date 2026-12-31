"""A user of several branches chooses one per sign-in; the POS, its rooms and its registers follow it (UB-220)."""

import unittest
from unittest.mock import MagicMock, patch

import frappe

from ury.ury.doctype.ury_order import ury_order
from ury.ury_pos import api

ROWS = [("Creek", "C1"), ("Creek", "C2"), ("Marina", "M1")]


class TestWorkingBranch(unittest.TestCase):
	def setUp(self):
		self.rows = list(ROWS)
		self.session = frappe._dict(user="manager@example.com", data=frappe._dict())
		self.session_obj = MagicMock()

		def sql(*args, **kwargs):
			return [frappe._dict(name=b, branch=b, room=r, disabled=0) for b, r in sorted(self.rows)]

		for patcher in (
			patch.object(frappe, "session", self.session),
			patch.object(frappe, "db", MagicMock(sql=sql)),
			patch.object(frappe.local, "session_obj", self.session_obj, create=True),
		):
			patcher.start()
			self.addCleanup(patcher.stop)

	def rooms(self):
		return [room["name"] for room in api.getRoom()]

	def test_without_a_choice_it_is_the_first_by_name_and_every_room(self):
		self.assertEqual(api.getBranch(), "Creek")
		self.assertEqual(self.rooms(), ["C1", "C2", "M1"])
		self.assertEqual(api.get_working_branches(), {"branches": ["Creek", "Marina"], "branch": "Creek", "chosen": False})

	def test_everything_follows_the_choice(self):
		self.assertEqual(api.set_working_branch("Marina")["branch"], "Marina")
		self.session_obj.update.assert_called_once_with(force=True)
		self.assertEqual(api.getBranch(), "Marina")
		self.assertEqual(self.rooms(), ["M1"])
		self.assertEqual(api.getBranchRoom(), [{"name": "M1", "branch": "Marina"}])
		self.assertTrue(api.get_working_branches()["chosen"])

	def test_a_branch_that_does_not_list_the_user_is_refused(self):
		with self.assertRaises(frappe.PermissionError):
			api.set_working_branch("Airport")
		self.assertEqual(api.getBranch(), "Creek")
		self.session_obj.update.assert_not_called()

	def test_a_choice_ends_when_the_user_is_taken_off_the_branch(self):
		api.set_working_branch("Marina")
		self.rows = [row for row in ROWS if row[0] != "Marina"]
		self.assertEqual(api.getBranch(), "Creek")
		self.assertEqual(self.rooms(), ["C1", "C2"])
		self.assertFalse(api.get_working_branches()["chosen"])

	def test_a_session_without_data_has_no_choice(self):
		self.session.pop("data")  # a job, or a user set for a moment
		self.assertEqual(api.getBranch(), "Creek")

	def test_nobody_without_a_branch(self):
		self.rows = []
		for call in (api.getBranch, api.getRoom, api.getBranchRoom):
			with self.assertRaises(frappe.ValidationError):
				call()
		self.assertEqual(api.get_working_branches(), {"branches": [], "branch": None, "chosen": False})


class TestRegisterOfTheBranch(unittest.TestCase):
	PROFILES = {"Creek 1": "Creek", "Creek 2": "Creek", "Marina 1": "Marina"}

	def screen(self, pos_profile=None):
		def get_all(doctype, filters=None, **kwargs):
			if doctype != "POS Profile":
				return []
			return [{"name": n} for n, b in self.PROFILES.items() if filters.get("branch") in (None, b)]

		def get_doc(doctype, name):
			return frappe._dict(
				name=name, branch=self.PROFILES[name], company="Co", payments=[frappe._dict(mode_of_payment=f"Cash {name}")]
			)

		with (
			patch.object(frappe, "session", frappe._dict(user="manager@example.com")),
			patch.object(frappe, "db", MagicMock()),
			patch.object(frappe, "defaults", MagicMock(get_user_default=MagicMock(return_value="Co")), create=True),
			patch.object(frappe, "get_all", side_effect=get_all),
			patch.object(frappe, "get_doc", side_effect=get_doc),
			patch.object(frappe, "has_permission", return_value=True),
			patch.object(api, "_working_rows", return_value=[frappe._dict(name="Creek", branch="Creek")]),
			patch.object(api, "getPosProfile", return_value={"pos_profile": "Creek 1", "branch": "Creek"}),
			patch.object(api, "validate_pos_close", return_value="Success"),
			patch.object(api, "_get_main_cashier_status", return_value={}),
		):
			return api.get_pos_opening_screen_data(pos_profile)

	def test_the_list_holds_the_registers_of_the_branch(self):
		self.assertEqual([p["name"] for p in self.screen()["allowed_profiles"]], ["Creek 1", "Creek 2"])

	def test_the_register_chosen_in_the_list_is_shown(self):
		screen = self.screen("Creek 2")
		self.assertEqual(screen["selected_profile"], "Creek 2")
		self.assertEqual(screen["payment_modes"][0]["mode_of_payment"], "Cash Creek 2")

	def test_a_register_of_another_branch_is_ignored(self):
		self.assertEqual(self.screen("Marina 1")["selected_profile"], "Creek 1")

	def test_payment_refuses_the_register_of_another_branch(self):
		bill = frappe._dict(name="INV-1", branch="Creek", pos_profile="Creek 1")
		with (
			patch.object(ury_order, "_validate_additional_discount", return_value=0),
			patch.object(ury_order, "get_order_invoice", return_value=bill),
			patch.object(frappe, "get_value", return_value=("Dine In", 0)),
			patch.object(frappe, "db", MagicMock(get_value=MagicMock(return_value="Marina"))),
			self.assertRaises(frappe.PermissionError),
		):
			ury_order._prepare_invoice_for_payment("Marina 1", invoice="INV-1")
		self.assertEqual(bill.pos_profile, "Creek 1")

	def test_a_shift_is_not_opened_in_a_branch_that_does_not_list_the_user(self):
		with (
			patch.object(frappe, "session", frappe._dict(user="manager@example.com")),
			patch.object(frappe, "has_permission", return_value=True),
			patch.object(frappe, "get_doc", return_value=frappe._dict(name="Marina 1", branch="Marina", company="Co")),
			patch.object(api, "check_permitted_branches", side_effect=frappe.PermissionError) as check,
			self.assertRaises(frappe.PermissionError),
		):
			api.create_pos_opening_entry("Marina 1")
		check.assert_called_once_with(["Marina"])


if __name__ == "__main__":
	unittest.main()
