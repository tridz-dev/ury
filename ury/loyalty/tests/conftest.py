"""Run these unit tests without a site (pytest): rounding reads System Settings, which needs a database."""

from unittest.mock import patch

import frappe
import pytest


@pytest.fixture(autouse=True)
def _no_site_rounding():
	if getattr(frappe.local, "site", None):
		yield
		return
	with patch.object(frappe, "get_system_settings", return_value=None):
		yield
