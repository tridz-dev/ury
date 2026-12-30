import unittest

from ury.ury.utils.totals import payable_total


class _Doc:
    def __init__(self, **kw):
        self.__dict__.update(kw)


class TestPayableTotal(unittest.TestCase):
    def test_prefers_rounded_total(self):
        self.assertEqual(payable_total({"rounded_total": 100, "grand_total": 99.6}), 100)

    def test_falls_back_to_grand_total_when_rounding_disabled(self):
        self.assertEqual(payable_total({"rounded_total": 0, "grand_total": 99.6}), 99.6)
        self.assertEqual(payable_total({"rounded_total": None, "grand_total": 50}), 50)

    def test_works_on_attribute_objects(self):
        self.assertEqual(payable_total(_Doc(rounded_total=0, grand_total=42)), 42)

    def test_empty(self):
        self.assertEqual(payable_total({}), 0)
