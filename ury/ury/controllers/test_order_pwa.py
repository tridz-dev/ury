"""Tests for the self-order service worker route, headers and kill switch."""

from __future__ import annotations

from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import MagicMock, patch

import frappe
from frappe.tests.utils import FrappeTestCase
from werkzeug.routing import Map, Rule

from ury import hooks
from ury.ury.controllers.order_pwa import (
	KILL_SWITCH_SOURCE,
	ORDER_SCOPE,
	ORDER_SW_PATH,
	after_request,
	load_order_sw_source,
)


def _response(status=200):
	res = MagicMock()
	res.status_code = status
	res.headers = {}
	return res


class TestOrderPwa(FrappeTestCase):
	def test_route_beats_spa_catch_all(self):
		adapter = Map([Rule(r["from_route"], endpoint=r["to_route"]) for r in hooks.website_route_rules]).bind(
			"localhost"
		)
		self.assertEqual(adapter.match(ORDER_SW_PATH)[0], "order-sw.js")
		self.assertEqual(adapter.match("/ury/order/table/1")[0], "order")

	def test_headers_only_on_worker_path(self):
		res = after_request(_response(), MagicMock(path=ORDER_SW_PATH))
		self.assertEqual(res.headers["Service-Worker-Allowed"], ORDER_SCOPE)
		self.assertIn("javascript", res.headers["Content-Type"])
		self.assertEqual(res.headers["Cache-Control"], "no-cache")
		other = after_request(_response(), MagicMock(path="/ury/order/x"))
		self.assertEqual(other.headers, {})
		failed = after_request(_response(404), MagicMock(path=ORDER_SW_PATH))
		self.assertEqual(failed.headers, {})

	def test_source_built_file_and_kill_switch(self):
		with TemporaryDirectory() as tmp:
			root = Path(tmp)
			self.assertEqual(load_order_sw_source(root), KILL_SWITCH_SOURCE)  # not built
			(root / "public" / "order").mkdir(parents=True)
			(root / "public" / "order" / "sw.js").write_text("/* built */", encoding="utf-8")
			with patch.dict(frappe.conf, {"ury_order_sw_disabled": 0}):
				self.assertEqual(load_order_sw_source(root), "/* built */")
			with patch.dict(frappe.conf, {"ury_order_sw_disabled": 1}):
				self.assertEqual(load_order_sw_source(root), KILL_SWITCH_SOURCE)
		self.assertIn("unregister()", KILL_SWITCH_SOURCE)
