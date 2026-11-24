import unittest

import pandas as pd

from model import features, io_loaders, preprocess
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

    def test_erp_packs_expand_main_pieces_and_preserve_order_amounts(self):
        cfg = Config()
        orders = pd.DataFrame([
            ("single", "A", "1200", "705"),
            ("bundle", "B|B|C", "450", "375"),
            ("fallback", "C", "50", "40"),
        ], columns=["oid", "product_codes", "total_amount", "share_amount"]).assign(
            pay_time="2025-03-14", platform_name="淘宝", refund_status="0", tot_comsn_amt="0",
        )
        erp = pd.DataFrame([
            ("single", "10", "705", "0"),
            ("bundle", "3", "375", "75"),
            ("fallback", "0", "40", "0"),
        ], columns=["oid", "num", "share_amount", "refund_amount"])
        erp["tid"] = erp["oid"]
        erp["goods_id"] = "link"
        products = pd.DataFrame({
            "product_code": ["A", "B", "C"], "single_name_summary": ["A", "B", "C"],
            "product_cost": ["14.2", "5", "3"], "retail_price": ["120", "100", "50"],
        }).assign(product_type="正装")
        mapping = pd.DataFrame([("B|B|C", "B|C", "B")], columns=io_loaders.GIFT_FIELDS)
        tables = {name: io_loaders.clean(name, frame) for name, frame in
                  [("orders", orders), ("erp_detail", erp), ("products", products), ("gift_mapping", mapping)]}
        log = {}
        items = preprocess.order_items(tables, preprocess.clean_products(tables["products"], cfg), cfg, log)

        single = items.loc[items.oid.eq("single")].iloc[0]
        self.assertEqual(single.purchase_qty, 10)
        self.assertAlmostEqual(single.sales / single.purchase_qty, 120)
        self.assertAlmostEqual(single.paid / single.purchase_qty, 70.5)
        self.assertAlmostEqual(single.cogs, 142)
        bundle = items.loc[items.oid.eq("bundle")]
        self.assertEqual(bundle.purchase_qty.sum(), 6)
        self.assertAlmostEqual(bundle.paid.sum(), 375)
        self.assertAlmostEqual(bundle.gift_cost.sum(), 5)
        self.assertAlmostEqual(bundle.order_frac.sum(), 1)

        daily, channels = preprocess.daily_sku_panel(items, cfg)
        self.assertAlmostEqual(daily.units.sum(), 15.8)
        self.assertAlmostEqual(daily.orders_gross.sum(), 3)
        self.assertAlmostEqual(daily.paid.sum(), 1045)
        self.assertAlmostEqual(channels.units.sum(), daily.units.sum())
        self.assertAlmostEqual(preprocess.sku_attributes(items, cfg).units_total.sum(), daily.units.sum())
        self.assertEqual(log["orders_with_purchase_qty"], 2)
        self.assertEqual(log["multi_pack_orders"], 2)

    def test_price_percentile_counts_each_purchased_piece(self):
        values = pd.Series([0.7, 1.0]).to_numpy()
        quantities = pd.Series([1, 10]).to_numpy()
        self.assertAlmostEqual(features._quantity_quantile(values, quantities, 0.1), 1.0)
