import copy
import importlib.util
import json
import re
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import pandas as pd

from promo.analysis.backtest import window_end
from promo.config import Config
from promo.simulate.forecasting import frozen_mapping, linear_trend, summarize
from promo.analysis.formal_run import check_sampling, checkpoint_load, checkpoint_save


class ForecastBoundaryTests(unittest.TestCase):
    def test_sampling_progress_uses_reported_draws_and_separates_reconstruction(self):
        from types import SimpleNamespace
        from promo.analysis.formal_run import sampling_reporter

        snapshots = []
        report = sampling_reporter(snapshots.append)
        def event(phase, draw, batch=0, reconstructed=0):
            return SimpleNamespace(stage=SimpleNamespace(value=phase), draw=draw, n_draws=3000,
                                   chain_batch=batch, n_chain_batches=2, reconstruction_batch=reconstructed,
                                   n_reconstruction_batches=5)

        with patch("promo.analysis.formal_run.time.monotonic", return_value=10.0):
            report(event("adaptation", 0))
            report(event("adaptation", 1))
            report(event("adaptation", 2))  # 同阶段只过了一步，等待下次落盘。
            self.assertEqual([s["draw"] for s in snapshots], [0, 1])
            report(event("burnin", 1001))
            report(event("keep", 2001))
            report(event("keep", 3000))
            self.assertEqual(snapshots[-1]["percent"], 100.0)
            report(event("adaptation", 0, batch=1))
            self.assertEqual((snapshots[-1]["chain_batch"], snapshots[-1]["percent"]), (2, 0.0))
            report(event("reconstruction", 3000, batch=1, reconstructed=1))
            report(event("reconstruction", 3000, batch=1, reconstructed=5))
        self.assertEqual(snapshots[-1]["phase"], "后验重建")
        self.assertEqual(snapshots[-1]["reconstructed"], 5)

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

    def test_damped_trend_preserves_prefix_and_first_slope(self):
        mu = np.array([[1., 2., 3.]])
        result = linear_trend(mu, [0, 2], 3, half_life=1)
        np.testing.assert_array_equal(result, [[1., 2., 3., 4., 4.5, 4.75]])

    def test_historical_reference_uses_only_post_launch_training_dates(self):
        from types import SimpleNamespace
        from promo.simulate.forecast_reference import historical_reference
        dates = pd.date_range("2026-01-01", periods=6)
        train = SimpleNamespace(units=["A"], dates=dates[:4], live_vars=[],
                                money={"units": np.array([[0., 0., 9., 0.]]),
                                       "units_gross": np.array([[0., 0., 10., 0.]])})
        panel = SimpleNamespace(units=["A"], dates=dates, control_names=[],
                                x={k: np.zeros((1, 6)) for k in ("x_price", "x_order", "x_gift")})
        ref = historical_reference(train, panel, 14)
        self.assertTrue(np.all(ref.indices[ref.weights > 0] >= 2))
        self.assertTrue(np.all(ref.indices < 4))
        np.testing.assert_allclose(ref.weights.sum(axis=-1), 1.)
        latent = np.array([[[0., 0., 2., 2., 3., 4.]]])
        np.testing.assert_allclose(ref.apply(latent, 4)[0], ref.log_units + [[.5, 1.]])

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

    def test_collect_builds_offline_report_with_exact_rolling_dates(self):
        from promo.analysis.formal_run import BRANCH, FOLDS, collect
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            (root / "run_manifest.json").write_text(json.dumps({"branch": BRANCH, "code_commit": "test"}))
            for cutoff, end in FOLDS:
                out = root / "models" / cutoff
                out.mkdir(parents=True)
                dates = pd.date_range(pd.Timestamp(cutoff) + pd.Timedelta(days=1), end)
                actual = np.full((1, len(dates)), 10.)
                draws = np.stack([actual * .9, actual * 1.3])
                daily, unit, month, _ = summarize(draws, actual, dates, ["A"], actual * .8)
                for name, frame in [("daily", daily), ("unit_daily", unit), ("monthly", month)]:
                    frame.to_csv(out / f"{name}.csv", index=False)
                pd.DataFrame({"date": dates, "unmodeled_actual": 0}).to_csv(out / "coverage.csv", index=False)
                (out / "activity.csv").write_text("\n")
                if cutoff == "2025-12-31":
                    keep = dates <= pd.Timestamp("2026-02-28")
                    frames = summarize(draws[:, :, keep], actual[:, keep], dates[keep], ["A"], actual[:, keep] * .8)
                    for name, frame in zip(["daily", "unit_daily", "monthly"], frames):
                        frame.to_csv(out / f"first_{name}.csv", index=False)
                    (out / "first_activity.csv").write_text("\n")
            with patch("promo.analysis.formal_run.PREVIOUS_RUN", root / "missing_previous_run"):
                collect(root)
            comparisons = pd.read_csv(root / "rolling/comparison_by_fold.csv")
            self.assertEqual(len(comparisons), 4)
            self.assertTrue(comparisons.previous_wape_daily_total.isna().all())
            np.testing.assert_allclose(comparisons.wape_daily_total, .1)
            self.assertEqual(len(pd.read_csv(root / "rolling/daily.csv")), 243)
            report = (root / "report.html").read_text()
            self.assertIn("固定模型", report)
            self.assertIn("预测件数", report)
            self.assertIn(json.dumps("偏差比例")[1:-1], report)
            self.assertEqual(len(re.findall(r'Plotly\.newPlot\(\s*"[0-9a-f-]+"', report)), 5)
            for version, start, end in [
                ("V1", "2026-01-01", "2026-02-28"),
                ("V2", "2026-03-01", "2026-04-30"),
                ("V3", "2026-05-01", "2026-06-30"),
                ("V4", "2026-07-01", "2026-08-31"),
            ]:
                self.assertIn(f"<td>{version}</td>", report)
                self.assertIn(f"预测 {start} 至 {end}", report)
            self.assertNotIn('<script src=', report)

    def test_frozen_features_ignore_future_target_and_preserve_prefix(self):
        from promo.model import features
        from promo.data import io_loaders
        from promo.data import preprocess
        from promo.data import synth
        cfg = Config()
        from promo.analysis.formal_run import configure_variant
        configure_variant(cfg, "combined")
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
        np.testing.assert_array_equal(train.price_depth_scale, a.price_depth_scale)
        price = a.treatments()[0][:, :, a.treatments()[1].index("x_price")]
        np.testing.assert_array_less(np.abs(price), a.price_depth_scale[:, None] + np.zeros_like(price) + 1e-10)
        self.assertNotIn("x_price_sq", a.treatments()[1])
        self.assertFalse(any(k.startswith("pk_") for k in a.control_names))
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
        from promo.runtime import bootstrap
        bootstrap(["--device", "cpu", "--precision", "float64"])
        from promo.analysis.benchmark import fixture
        cls.cfg = Config()
        cls.cfg.runtime.device = "cpu"
        cls.cfg.runtime.precision = "float64"
        cls.cfg.runtime.draw_batch = 3
        cls.mmm, cls.train = fixture(cls.cfg, draws=5)

    def test_short_sampling_receives_steps_from_both_batches(self):
        cfg = copy.deepcopy(self.cfg)
        cfg.runtime.chain_batch = 2
        check_sampling(self.train, cfg, target_accept=.97)
        self.assertEqual((cfg.model.n_chains, cfg.model.n_adapt, cfg.model.n_burnin, cfg.model.n_keep),
                         (4, 1000, 1000, 1000))

    def test_gift_pooling_changes_only_the_gift_geo_prior(self):
        from promo.model.fit import build_spec

        cfg = copy.deepcopy(self.cfg)
        names = self.train.treatments()[1][::-1]
        cfg.model.gift_geo_prior_sd = None  # 对照：Meridian 默认的单元间差异先验
        original = build_spec(self.train, names, cfg).prior
        cfg.model.gift_geo_prior_sd = .05
        pooled = build_spec(self.train, names, cfg).prior
        expected = np.full(len(names), float(original.xi_n.scale))
        expected[names.index("x_gift")] = .05
        np.testing.assert_allclose(pooled.xi_n.scale, expected)
        np.testing.assert_array_equal(pooled.gamma_n.scale, original.gamma_n.scale)
        without_gift = build_spec(self.train, [n for n in names if n != "x_gift"], cfg)
        np.testing.assert_array_equal(without_gift.prior.xi_n.scale, original.xi_n.scale)

    def test_forecast_formula_matches_official_training_prediction(self):
        from promo.simulate.forecasting import verify_prediction
        self.assertTrue(verify_prediction(self.mmm, self.train, self.cfg)["passed"])

    def test_future_draw_shape_and_batch_invariance(self):
        from promo.simulate.forecasting import forecast_draws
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
