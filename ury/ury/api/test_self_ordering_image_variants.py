"""ury_image_variants hook: get_customer_menu / get_customer_product image maps."""

import unittest
from unittest.mock import patch

from ury.ury.api import self_ordering


def _provider(url):
    return {"w240": url + "?240", "w480": url + "?480"}


def _broken(url):
    raise RuntimeError("boom")


class TestImageVariants(unittest.TestCase):
    def test_no_hook_returns_none(self):
        with patch.object(self_ordering.frappe, "get_hooks", return_value=[]):
            self.assertIsNone(self_ordering.image_variants("/files/a.jpg"))

    def test_no_url_returns_none(self):
        with patch.object(self_ordering.frappe, "get_hooks", return_value=["x.y"]):
            self.assertIsNone(self_ordering.image_variants(None))

    def test_last_hook_supplies_map(self):
        with (
            patch.object(self_ordering.frappe, "get_hooks", return_value=["a.b", "c.d"]),
            patch.object(self_ordering.frappe, "get_attr", return_value=_provider) as get_attr,
        ):
            result = self_ordering.image_variants("/files/a.jpg")
        get_attr.assert_called_once_with("c.d")
        self.assertEqual(result["w480"], "/files/a.jpg?480")

    def test_failing_hook_falls_back(self):
        with (
            patch.object(self_ordering.frappe, "get_hooks", return_value=["a.b"]),
            patch.object(self_ordering.frappe, "get_attr", return_value=_broken),
            patch.object(self_ordering.frappe, "log_error") as log_error,
        ):
            self.assertIsNone(self_ordering.image_variants("/files/a.jpg"))
        log_error.assert_called_once()
