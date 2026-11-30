import unittest

import numpy as np
import pandas as pd

from promo.model import features
from promo.data import io_loaders
from promo.data import preprocess
from promo.config import Config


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

    def test_order_counts_refunds_prices_stay_stable_with_erp(self):
        cfg = Config()
        orders = pd.DataFrame([
            ("single", "A", "1200", "705"),
            ("bundle", "B|B|C", "450", "375"),
            ("fallback", "C", "50", None),
            ("unmatched", "B", "60", "40"),
            ("single", "A", "1200", "705"),
        ], columns=["oid", "product_codes", "total_amount", "share_amount"]).assign(
            pay_time="2025-03-14", platform_name="淘宝", refund_status="0", tot_comsn_amt="0",
        )
        orders.loc[orders.oid.eq("bundle"), "refund_status"] = "5"
        erp = pd.DataFrame([
            ("single", "10", "750", "750"),
            ("bundle", "3", "375", "75"),
            ("fallback", "0", "40", "0"),
        ], columns=["oid", "num", "share_amount", "refund_amount"])
        erp["tid"] = erp["oid"]
        erp["goods_id"] = "link"
        erp["trade_status"] = 20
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
        self.assertEqual(single.purchase_qty, 1)
        self.assertAlmostEqual(single.sales, 1200)
        self.assertAlmostEqual(single.paid, 705)
        self.assertAlmostEqual(single.cogs, 14.2)
        bundle = items.loc[items.oid.eq("bundle")]
        self.assertEqual(bundle.purchase_qty.sum(), 2)
        self.assertAlmostEqual(bundle.paid.sum(), 375)
        self.assertAlmostEqual(bundle.gift_cost.sum(), 5)
        self.assertAlmostEqual(bundle.order_frac.sum(), 1)

        daily, channels = preprocess.daily_sku_panel(items, cfg)
        self.assertEqual(daily.units_gross.sum(), 5)
        self.assertEqual(daily.refund_units.sum(), 2)
        self.assertEqual(daily.units.sum(), 3)
        self.assertTrue(items.loc[items.oid.eq("fallback"), "paid"].isna().all())
        self.assertEqual(log["missing_order_paid"], 1)
        self.assertEqual(log["dup_oid_rows"], 1)
        clean = preprocess.clean_products(tables["products"], cfg)
        without_erp = preprocess.order_items({**tables, "erp_detail": None}, clean, cfg, {})
        cols = ["oid", "code_norm", "purchase_qty", "keep", "paid", "sales", "retail", "cogs"]
        pd.testing.assert_frame_equal(items[cols].reset_index(drop=True), without_erp[cols].reset_index(drop=True))
        self.assertAlmostEqual(daily.orders_gross.sum(), 4)
        self.assertAlmostEqual(daily.paid.sum(), 745)
        self.assertAlmostEqual(channels.units.sum(), daily.units.sum())
        self.assertAlmostEqual(preprocess.sku_attributes(items, cfg).units_total.sum(), daily.units.sum())
        self.assertEqual(log["orders_with_purchase_qty"], 2)
        self.assertEqual(log["multi_pack_orders"], 2)

    def test_missing_paid_excluded_from_stage_two_only(self):
        cfg = Config()
        cfg.feature.peak_min_items = 1
        dates = pd.date_range("2025-03-14", periods=1)
        key = cfg.product.sku_key
        items = pd.DataFrame({key: ["A", "A", "B"], "pay_date": dates.repeat(3), "retail": [100, 100, 100],
                              "sales": [100, 50, 90], "paid": [80, np.nan, 0]})
        mapping = pd.DataFrame({"sku": ["A", "B"], "unit": ["组", "组"]})
        mean = {k: np.array([[x]]) for k, x in (("price_ratio", .8), ("order_rate", .4), ("gift_rate", 0.))}
        peak = pd.DataFrame({"sku": ["A", "B"], "date": dates.repeat(2), "peak1": [.55, .9], "peak2": [.8, 0],
                             "n_peak1": [2, 1], "n_peak2": [1, 1]})
        for summary in (None, peak):
            ratios = features.peak_ratios(items, mapping, ["组"], dates, mean, cfg, sku_peak=summary)
            self.assertAlmostEqual(ratios["price_ratio"].item(), (.55 * 2 + .9) / 3)
            self.assertAlmostEqual((ratios["price_ratio"] - ratios["order_rate"]).item(), .4)
