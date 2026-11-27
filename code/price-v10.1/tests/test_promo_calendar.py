import unittest
from datetime import date

import pandas as pd

from promo.data.fetch.promo_calendar_2024 import clean_segment
from promo.data import io_loaders
from promo.data import preprocess
from promo.config import Config


class PromoCalendarTest(unittest.TestCase):
    def test_partial_tiers_and_daily_tier_are_distinct(self):
        segment = dict(start=date(2024, 4, 18), end=date(2024, 4, 20),
                       raw="B价B赠，红宝石精华上新-预售A", grade="B", cells="DH4:DJ4")
        store, item = clean_segment("天猫店铺", "tmall", "淘系：天猫旗舰店", segment, 4945)
        self.assertEqual((store["price_tier"], store["gift_tier"], store["product_scope"]), ("B", "B", "all"))
        self.assertEqual((item["price_tier"], item["gift_tier"], item["calendar_tier"]), ("A", "", "B"))
        self.assertEqual((item["series_line"], item["product_scope"]), ("红宝石精华", "sku"))
        partial = dict(segment, raw="超品现货 部分品A价S赠/S价S赠", grade="S")
        pending, = clean_segment("天猫店铺", "tmall", "淘系：天猫旗舰店", partial, 4945)
        self.assertEqual((pending["clean_action"], pending["calendar_tier"], pending["price_tier"]), ("待核", "S", ""))

    def test_model_filters_and_applies_sku_exception(self):
        cfg = Config()
        cfg.scope.start = "2024-01-01"
        cfg.scope.end = "2026-12-31"
        rows = pd.DataFrame([
            ("base", "保留", "天猫店铺", "all", "淘系：天猫旗舰店", ""),
            ("exception", "保留", "天猫店铺", "sku", "淘系：天猫旗舰店", "红宝石精华"),
            ("pending", "待核", "天猫店铺", "pending", "淘系：天猫旗舰店", ""),
            ("other", "保留", "京东", "all", "京东", ""),
            ("other_store", "删除", "", "", "天猫超市", ""),
            ("livestream", "达播另列", "", "", "淘宝", ""),
            ("legacy", "保留", "", "", "淘系：天猫旗舰店", ""),
            ("platform", "大促标记", "", "", "天猫", ""),
        ], columns=["seq_no", "clean_action", "source_channel", "product_scope", "scope", "series_line"])
        rows["start_date"] = rows["end_date"] = "2024-04-18"
        rows["activity_name"] = rows["seq_no"]
        rows["is_big_promo"] = rows["seq_no"].eq("base").astype(int).astype(str)
        promos = io_loaders.clean("promotions", rows)
        attr = pd.DataFrame({"sku": ["红宝石精华", "红宝石微珠精华"], "series": ["红宝石", "红宝石"]})
        days, meta = preprocess.promo_activities(promos, attr, cfg, {})
        self.assertEqual(set(zip(days["act_id"], days["sku"])), {
            ("base", "红宝石微珠精华"), ("exception", "红宝石精华"),
            ("legacy", "红宝石精华"), ("legacy", "红宝石微珠精华"),
        })
        self.assertEqual(set(meta.act_id), {"base", "exception", "legacy", "platform"})
        self.assertTrue(meta.set_index("act_id").loc["base", "is_event"])
        self.assertTrue(meta.set_index("act_id").loc["platform", "is_event"])


if __name__ == "__main__":
    unittest.main()
