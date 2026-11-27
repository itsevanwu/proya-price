"""v11 修复的回归测试：每个测试对应 README“已修复的问题”里的一条。"""
import pickle
import unittest

import numpy as np
import pandas as pd

from promo.config import Config, apply_spec, apply_variant
from promo.data import checks, preprocess
from promo.model import depth
from promo.model.features import expense_units
from promo.model.posterior import day_shock, shock_paths, split_noise


class DepthScaleTest(unittest.TestCase):
    base = {"price_ratio": np.array([[0.90, 0.63]]), "order_rate": np.array([[0.10, 0.03]]),
            "gift_rate": np.array([[0.00, 0.01]])}

    def test_log_scale_is_comparable_across_units(self):
        # 两个单元都在常态成交价上再降 10%，对数口径下力度相同；点数口径下不同。
        ratios = {"price_ratio": self.base["price_ratio"] * 0.9, "order_rate": self.base["order_rate"] * 0.9,
                  "gift_rate": self.base["gift_rate"]}
        log = depth.excess(ratios, self.base, depth.LOG)
        np.testing.assert_allclose(log["x_price"], -np.log(0.9))
        np.testing.assert_allclose(log["x_order"], 0, atol=1e-12)
        points = depth.excess(ratios, self.base, depth.POINTS)
        self.assertGreater(points["x_price"][0, 0], points["x_price"][0, 1])

    def test_plan_round_trip_in_both_scales(self):
        for scale in (depth.LOG, depth.POINTS):
            xp, xo = depth.plan_to_x(0.70, 0.60, self.base, scale)
            std, peak = depth.x_to_plan(xp, xo, self.base, scale)
            np.testing.assert_allclose(std, 0.70)
            np.testing.assert_allclose(peak, 0.60)

    def test_impossible_ratios_are_floored(self):
        # 真实数据里出现过价格比为负（超额直降 1.555）。截断后力度有限，且被计数。
        ratios = {"price_ratio": np.array([[-0.65, 0.5]]), "order_rate": np.array([[0.0, 0.7]]),
                  "gift_rate": np.array([[np.nan, 0.0]])}
        for scale in (depth.LOG, depth.POINTS):
            x = depth.excess(ratios, self.base, scale, floor=0.05)
            self.assertTrue(np.isfinite(list(x.values())).all())
            self.assertLessEqual(float(np.max(x["x_price"])), np.log(0.90 / 0.05) + 1e-9)
        self.assertEqual(depth.n_floored(ratios, 0.05), 2)

    def test_mean_paid_never_negative_in_log_scale(self):
        paid = depth.mean_paid(100.0, 150.0, 1.0, np.array([0.0, 0.5, 3.0]), depth.LOG)
        self.assertTrue((paid > 0).all())
        np.testing.assert_allclose(paid[0], 100.0)
        self.assertLess(depth.mean_paid(100.0, 150.0, 1.0, 3.0, depth.POINTS), 0)  # 点数口径深外推时会出现负实收

    def test_pass_through_by_unit_shrinks_small_samples(self):
        rng = np.random.default_rng(0)
        dp = np.zeros((2, 400))
        dp[0] = rng.uniform(0.05, 0.3, 400)          # 单元 0：样本充足，真实系数 0.6
        dp[1, :6] = rng.uniform(0.05, 0.3, 6)        # 单元 1：只有 6 天，真实系数 1.4
        dm = np.vstack([0.6 * dp[0], 1.4 * dp[1]])
        total, units = depth.fit_pass_through(dp, dm, by_unit=True, shrink=30)
        self.assertAlmostEqual(units[0, 0], 0.6, delta=0.05)
        self.assertTrue(total < units[1, 0] < 1.4)   # 向全店系数收缩
        _, same = depth.fit_pass_through(dp, dm, by_unit=False)
        self.assertEqual(len(np.unique(same)), 1)    # v10：全店一个系数

    def test_pass_through_is_robust_to_extreme_peak_prices(self):
        # 一成的日子峰值价接近 0（力度极大）而平均实收几乎不动：回归被拉低，中位数不受影响。
        rng = np.random.default_rng(3)
        dp = rng.uniform(0.05, 0.3, (1, 500))
        dm = 0.9 * dp
        dp[0, :50], dm[0, :50] = 2.8, 0.3
        robust, _ = depth.fit_pass_through(dp, dm, by_unit=True)
        ols, _ = depth.fit_pass_through(dp, dm, by_unit=False)
        self.assertAlmostEqual(robust, 0.9, delta=0.01)
        self.assertLess(ols, 0.3)


class ExpenseMappingTest(unittest.TestCase):
    sku_map = pd.DataFrame({
        "sku": ["红宝石面霜", "红宝石精华", "双抗精华", "源力精华", "源力MED次抛", "能量面霜"],
        "unit": ["红宝石面霜", "红宝石精华", "双抗精华", "源力精华", "长尾-源力MED", "能量面霜"],
        "series": ["赋能鲜颜（红宝石）", "赋能鲜颜（红宝石）", "双抗", "肌源修护（源力）", "源力MED", "启时集致（能量抗老）"],
        "paid_total": [300.0, 100.0, 200.0, 50.0, 50.0, 80.0]})

    def resolve(self, names, cfg=None):
        fc = (cfg or Config()).feature
        return expense_units(names, self.sku_map.set_index("sku")["unit"], self.sku_map, fc)

    def test_bundle_spend_is_split_by_sales_share(self):
        out = self.resolve(["红宝石套装", "红宝石面霜", "早C晚A", "源力套装", "非大单品", "能量抗老面霜"])
        w = out.set_index(["big_product_name", "unit"])["w"]
        self.assertAlmostEqual(w["红宝石套装", "红宝石面霜"], 0.75)
        self.assertAlmostEqual(w["红宝石套装", "红宝石精华"], 0.25)
        self.assertAlmostEqual(w["早C晚A", "双抗精华"], 200 / 300)
        self.assertEqual(w["源力套装"].index.tolist(), ["源力精华"])   # 不误配到“源力MED”系列
        self.assertEqual(w["能量抗老面霜", "能量面霜"], 1.0)
        self.assertNotIn("非大单品", out["big_product_name"].tolist())
        np.testing.assert_allclose(out.groupby("big_product_name")["w"].sum(), 1.0)

    def test_v10_spec_keeps_exact_match_only(self):
        out = self.resolve(["红宝石套装", "红宝石面霜"], apply_spec(Config(), "v10"))
        self.assertEqual(out["big_product_name"].tolist(), ["红宝石面霜"])


class CalendarTest(unittest.TestCase):
    def test_series_suffix_and_other_rows(self):
        fc = Config().feature
        self.assertEqual(preprocess.series_tokens("红宝石系列、双抗系列", fc), ["红宝石", "双抗"])
        self.assertEqual(preprocess.series_tokens("系列", fc), ["系列"])

    def test_yearly_inconsistency_flags_event_coverage_jump(self):
        cov = pd.DataFrame({
            "year": [2024, 2025, 2026] * 3, "group": ["control"] * 9,
            "feature": ["ev_other"] * 3 + ["ev_618"] * 3 + ["pk_20240618"] * 3,
            "days": [366, 365, 273] * 3,
            "nonzero_days": [43, 63, 132, 37, 39, 30, 1, 0, 0]})   # ev_other 为真实数据里的取值
        found = dict(checks.yearly_inconsistency(cov))
        self.assertEqual(list(found), ["ev_other"])
        self.assertIn("2026 年 48%", found["ev_other"])

    def test_blocked_items(self):
        table = pd.DataFrame({"item": ["a", "b"], "status": ["注意", "阻断"]})
        self.assertEqual(checks.blocked(table), ["b"])


class DayShockTest(unittest.TestCase):
    def test_recovers_common_shock_and_ignores_independent_noise(self):
        rng = np.random.default_rng(1)
        G, T, noise = 30, 800, 0.3
        independent = noise * rng.standard_normal((G, T))
        sd, _ = day_shock(independent, noise)
        self.assertLess(sd, 0.03)                       # 只有独立噪声时不应凭空估出共同冲击
        common = shock_paths(rng, 1, T, 0.2, 0.6)[0]
        sd, rho = day_shock(independent + common[None, :], noise)
        self.assertAlmostEqual(sd, 0.2, delta=0.03)
        self.assertAlmostEqual(rho, 0.6, delta=0.12)

    def test_total_interval_widens_but_unit_variance_is_kept(self):
        rng = np.random.default_rng(2)
        sd_unit, shock = 0.3, 0.2
        idio = split_noise(np.array(sd_unit), shock)
        self.assertAlmostEqual(float(idio ** 2 + shock ** 2), sd_unit ** 2)
        paths = shock_paths(rng, 4000, 5, shock, 0.5)
        self.assertAlmostEqual(float(paths.std()), shock, delta=0.01)
        self.assertGreater(np.corrcoef(paths[:, 0], paths[:, 1])[0, 1], 0.4)


class SpecTest(unittest.TestCase):
    def test_v10_reverts_every_v11_change(self):
        new, old = Config(), apply_spec(Config(), "v10")
        self.assertEqual((new.feature.depth_scale, new.feature.peak_ratio, new.feature.event_stage_controls,
                          new.model.common_day_shock), ("log_normal", 0.0, True, True))
        self.assertEqual((old.feature.depth_scale, old.feature.peak_ratio, old.feature.event_stage_controls,
                          old.feature.use_squared_depth, old.feature.platform_nodes_as_events,
                          old.model.common_day_shock, old.model.forecast_reference_days, old.model.gift_geo_prior_sd),
                         ("rsp_points", 2.5, False, True, True, False, 0, None))

    def test_combined_variant_equals_default(self):
        from promo.config import spec_summary
        self.assertEqual(spec_summary(apply_variant(Config(), "combined")), spec_summary(Config()))

    def test_old_config_pickle_is_read_with_v10_values(self):
        cfg = Config()
        for k in ("depth_scale", "expense_name_map", "platform_nodes_as_events"):
            del cfg.feature.__dict__[k]                  # 模拟 v11 之前保存的 config.pkl
        del cfg.model.__dict__["common_day_shock"]
        back = pickle.loads(pickle.dumps(cfg))
        self.assertEqual((back.feature.depth_scale, back.feature.expense_name_map, back.model.common_day_shock),
                         ("rsp_points", {}, False))


if __name__ == "__main__":
    unittest.main()
