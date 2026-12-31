"""Who may change the limits on what a URY Manager gives alone."""

import json
import unittest
from pathlib import Path

SETTINGS = Path(__file__).parents[2] / "ury/doctype/ury_loyalty_settings/ury_loyalty_settings.json"


class TestLimits(unittest.TestCase):
	def test_only_system_manager_and_ury_admin_change_them(self):
		doctype = json.loads(SETTINGS.read_text())
		levels = {f["fieldname"]: f.get("permlevel", 0) for f in doctype["fields"]}
		for field in ("manager_give_limit", "manager_daily_give_limit"):
			with self.subTest(field=field):
				writers = {
					p["role"]
					for p in doctype["permissions"]
					if p.get("write") and p.get("permlevel", 0) == levels[field]
				}
				self.assertEqual(writers, {"System Manager", "URY Admin"})
