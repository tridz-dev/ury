"""www controller for the self-order service worker (/ury/order/sw.js)."""

from __future__ import annotations

from ury.ury.controllers.order_pwa import load_order_sw_source

no_cache = 1
sitemap = 0
base_template_path = "www/order-sw.js"


def get_context(context):
	context.safe_render = False
	context.sw_source = load_order_sw_source()
	return context
