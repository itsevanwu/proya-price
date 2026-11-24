import copy
import importlib.util
from pathlib import Path
import tempfile
import unittest

import numpy as np
import pandas as pd

from model.backtest import window_end
from model.config import Config
from model.forecasting import frozen_mapping, linear_trend, summarize
from model.formal_run import checkpoint_load, checkpoint_save


class ForecastBoundaryTests(unittest.TestCase):
    def test_calendar_month_windows_have_exact_coverage(self):
        cutoffs = ["2025-12-31", "2026-02-28", "2026-04-30", "2026-06-30"]
        dates = []
        for cutoff, days in zip(cutoffs, [59, 61, 61, 62]):
            end = window_end(cutoff, horizon_months=2)
            fold = pd.date_range(pd.Timestamp(cutoff) + pd.Timedelta(days=1), end)
            self.assertEqual(len(fold), days)
            dates.extend(fold)
        self.assertEqual(dates, list(pd.date_range("2026-01-01", "2026-08-31")))
        self.assertEqual(len(pd.date_range("2026-01-01", "2026-09-30")), 273)
        self.assertEqual(window_end("2024-12-31", horizon_months=2), pd.Timestamp("2025-02-28"))
        self.assertEqual(window_end("2023-12-31", horizon_months=2), pd.Timestamp("2024-02-29"))
        with self.assertRaises(ValueError):
            window_end("2026-01-15", horizon_months=2)

    def test_trend_uses_last_two_knots_per_posterior_sample(self):
        mu = np.array([[0., 1., 2., 4., 6.], [4., 3., 2., 1., 0.]])
        result = linear_trend(mu, [0, 2, 4], 2)
        np.testing.assert_array_equal(result[:, :5], mu)
        np.testing.assert_array_equal(result[:, 5:], [[8., 10.], [-1., -2.]])

    def test_monthly_intervals_aggregate_joint_draws_first(self):
        # 两天互相抵消：月度样本总量恒定，不能把逐日分位数相加。
        draws = np.array([[[0., 100.]], [[100., 0.]]])
        daily, unit, month, scores = summarize(draws, np.array([[40., 60.]]),
                                               pd.date_range("2026-01-01", periods=2), ["A"], np.array([[30., 30.]]))
        self.assertEqual(month.iloc[0].pred_p10, 100)
        self.assertEqual(month.iloc[0].pred_p90, 100)
        self.assertLess(daily.pred_p10.sum(), 100)
        self.assertEqual(scores["days"], 2)

    def test_checkpoint_roundtrip_and_checksum(self):
        with tempfile.TemporaryDirectory() as d:
            checkpoint_save(d, {"posterior": [1., 2.]}, "panel", {"seed": 7})
            self.assertEqual(checkpoint_load(d), ({"posterior": [1., 2.]}, "panel", {"seed": 7}))
            part = next(Path(d).glob("*.part*"))
            part.write_bytes(b"corrupt")
            with self.assertRaises(ValueError):
                checkpoint_load(d)

    def test_frozen_features_ignore_future_target_and_preserve_prefix(self):
        from model import features, io_loaders, preprocess, synth
        cfg = Config()
        cfg.scope.start, cfg.scope.end = "2025-01-01", "2025-04-30"
        cfg.scope.model_channels = None
        raw = synth.generate(cfg, orders_scale=.03)["tables"]
        tables = {k: io_loaders.clean(k, v) if v is not None else None for k, v in raw.items()}
        train_cfg = copy.deepcopy(cfg)
        train_cfg.scope.end = "2025-02-28"
        train = features.build(preprocess.build(tables, train_cfg), tables, train_cfg)
        pre = preprocess.build(tables, cfg)
        pre["tiers"], _ = frozen_mapping(train, pre["sku_attr"])
        a = features.build(copy.deepcopy(pre), tables, cfg, fitted=train)
        changed = copy.deepcopy(pre)
        changed["sku_day"].loc[changed["sku_day"].date.gt(train_cfg.scope.end), "units"] *= 1000
        b = features.build(changed, tables, cfg, fitted=train)
        np.testing.assert_array_equal(a.treatments()[0], b.treatments()[0])
        np.testing.assert_array_equal(a.controls, b.controls)
        np.testing.assert_array_equal(a.weights, b.weights)
        np.testing.assert_array_equal(a.treatments()[0][:, :len(train.dates)], train.treatments()[0])
        for k in a.base:
            np.testing.assert_array_equal(a.base[k], b.base[k])
        self.assertFalse(any(k.startswith("pk_") and k[3:] > "20250228" for k in a.control_names))


@unittest.skipUnless(importlib.util.find_spec("meridian"), "Integration requires Meridian")
class ForecastIntegrationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from model.runtime import bootstrap
        bootstrap(["--device", "cpu", "--precision", "float64"])
        from model.benchmark import fixture
        cls.cfg = Config()
        cls.cfg.runtime.device = "cpu"
        cls.cfg.runtime.precision = "float64"
        cls.cfg.runtime.draw_batch = 3
        cls.mmm, cls.train = fixture(cls.cfg, draws=5)

    def test_forecast_formula_matches_official_training_prediction(self):
        from model.forecasting import verify_prediction
        self.assertTrue(verify_prediction(self.mmm, self.train, self.cfg)["passed"])

    def test_future_draw_shape_and_batch_invariance(self):
        from model.forecasting import forecast_draws
        p = copy.deepcopy(self.train)
        def extend(x):
            return np.concatenate([x, np.repeat(x[:, -1:], 4, axis=1)], axis=1)
        p.dates = pd.date_range(p.dates[0], periods=len(p.dates) + 4)
        for attr in ["money", "ratios", "base", "x", "ratios_mean", "base_mean"]:
            setattr(p, attr, {k: extend(v) for k, v in getattr(p, attr).items()})
        p.controls, p.media = extend(p.controls), extend(p.media)
        p.normal_mask = extend(p.normal_mask)
        a = forecast_draws(self.mmm, self.train, p, self.cfg)
        cfg = copy.deepcopy(self.cfg)
        cfg.runtime.draw_batch = 2
        b = forecast_draws(self.mmm, self.train, p, cfg)
        self.assertEqual(a.shape, (10, 3, 4))
        np.testing.assert_allclose(a, b, rtol=1e-11, atol=1e-11)


if __name__ == "__main__":
    unittest.main()
