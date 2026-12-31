"""A bill that already holds ERPNext points can have them taken off at the till, whatever is chosen now."""

import unittest
from unittest.mock import MagicMock, patch

from ury.loyalty import api
from ury.loyalty.tests.utils import FakeDoc


class TestRemoveERPNextPoints(unittest.TestCase):
	def call(self, started, active=None):
		erpnext, doc = MagicMock(), FakeDoc(name="POS-1")
		erpnext.status.return_value.as_dict.return_value = {"applied": True}
		with (
			patch.object(api, "require_staff", return_value="cashier"),
			patch.object(api, "_order", return_value=doc),
			patch.object(api, "context", return_value=MagicMock()),
			patch.object(api.modes, "started_in_erpnext", return_value=started),
			patch.object(api.registry, "active_provider", return_value=active),
			patch.object(api.registry, "get_provider", return_value=erpnext),
			patch.object(api.modes, "profile_on", return_value=True),
			patch.object(api.frappe, "db", MagicMock()),
			patch.object(api.frappe, "local", MagicMock()),
			patch.object(api, "_", side_effect=str),
		):
			return api.remove("POS-1"), api.status("POS-1"), erpnext

	def test_with_loyalty_off(self):
		removed, status, erpnext = self.call(started=True)
		self.assertEqual((removed, status), ({"ok": True}, {"applied": True}))
		erpnext.remove.assert_called_once()

	def test_with_another_system_chosen(self):
		active = MagicMock()
		_removed, _status, erpnext = self.call(started=True, active=active)
		erpnext.remove.assert_called_once()
		active.remove.assert_not_called()

	def test_without_erpnext_points_off_stays_off(self):
		removed, _status, erpnext = self.call(started=False)
		self.assertFalse(removed["ok"])
		erpnext.remove.assert_not_called()


if __name__ == "__main__":
	unittest.main()
