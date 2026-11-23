import unittest

import pandas as pd

from model import io_loaders, preprocess
from model.config import Config


class GiftMappingTest(unittest.TestCase):
    def test_order_roles_cost_and_allocation(self):
        cfg = Config()
        combos = ["A|A", "A|B|B", "B", "B|A", "B|70X", "A|X"]
        orders = pd.DataFrame({"oid": combos, "product_codes": combos}).assign(
            pay_time="2026-01-01", platform_name="淘宝", total_amount="80", share_amount="75",
            refund_status="0", tot_comsn_amt="0",
        )
        mapping = pd.DataFrame([
            ("A|A", "A", "A"), ("A|B|B", "A", "B|B"), ("B", "B", ""),
            ("A|X", "A", "X"),
        ], columns=io_loaders.GIFT_FIELDS)
        products = pd.DataFrame({
            "product_code": ["A", "B", "70X"], "product_cost": ["8", "3", "2"],
            "single_name_summary": ["A", "B", "70X"],
        }).assign(product_type="正装", retail_price="100")
        tables = {"orders": io_loaders.clean("orders", orders),
                  "gift_mapping": io_loaders.clean("gift_mapping", mapping)}
        products = preprocess.clean_products(io_loaders.clean("products", products), cfg)
        log = {}
        items = preprocess.order_items(tables, products, cfg, log)
        by_order = items.groupby("oid")
        self.assertEqual(by_order.size().reindex(combos).tolist(), [1, 1, 1, 2, 1, 1])
        self.assertEqual(by_order.gift_cost.sum().reindex(combos).tolist(), [8, 6, 0, 0, 2, 0])
        self.assertTrue(by_order.paid.sum().eq(75).all())
        self.assertEqual(log["main_to_gift"], 3)
        self.assertEqual(log["gift_fallback_orders"], 2)
        self.assertEqual(log["gift_cost_missing"], 1)
