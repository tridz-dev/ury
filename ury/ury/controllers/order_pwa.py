"""Self-order (/ury/order) service worker: source loading, kill switch, headers.

The worker is built by self-order (vite entry src/sw/sw.ts) to
ury/public/order/sw.js and served at /ury/order/sw.js by ury/www/order-sw.py so
its scope is /ury/order/. Site config `ury_order_sw_disabled` = 1 turns it off:
the page stops registering it and unregisters existing ones, and this URL
serves a worker that clears its caches and unregisters itself.
"""

from __future__ import annotations

from pathlib import Path

ORDER_SW_PATH = "/ury/order/sw.js"
ORDER_SCOPE = "/ury/order/"

KILL_SWITCH_SOURCE = """/* ury order service worker: disabled by site config */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith('ury-order-')).map((n) => caches.delete(n)));
    await self.registration.unregister();
  })());
});
"""


def sw_disabled() -> bool:
	import frappe

	return bool(frappe.conf.get("ury_order_sw_disabled"))


def load_order_sw_source(app_path: Path | None = None) -> str:
	if sw_disabled():
		return KILL_SWITCH_SOURCE
	root = app_path or Path(__import__("frappe").get_app_path("ury"))
	path = root / "public" / "order" / "sw.js"
	if not path.is_file():
		# Not built yet: a worker that does nothing is safer than a 404 loop.
		return KILL_SWITCH_SOURCE
	return path.read_text(encoding="utf-8")


def after_request(response=None, request=None):
	"""Serve /ury/order/sw.js as JavaScript, never cached by the browser."""
	if response is None or request is None:
		return response
	if (request.path or "") != ORDER_SW_PATH:
		return response
	if int(getattr(response, "status_code", None) or 200) >= 400:
		return response
	response.headers["Service-Worker-Allowed"] = ORDER_SCOPE
	response.headers["Content-Type"] = "application/javascript; charset=utf-8"
	response.headers["Cache-Control"] = "no-cache"
	return response
