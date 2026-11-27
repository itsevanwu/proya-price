import copy
import importlib.util
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
import pandas as pd

from promo.model import promo_math
from promo.config import Config
from promo.model.features import _roll
from promo.model.posterior import allocate_draws
from promo.runtime import RuntimeConfig, chain_batches, configure_environment
from promo.data.table_cache import read_csv_files


class ResourceAndFeatureTests(unittest.TestCase):
    def test_cuda_is_primary_and_cpu_receives_sampling_callbacks(self):
        with patch.dict(os.environ, clear=True):
            configure_environment(RuntimeConfig(device="cuda"))
            self.assertEqual(os.environ["JAX_PLATFORMS"].split(","), ["cuda", "cpu"])

    def test_chains_are_batched_without_dropping_samples(self):
        self.assertEqual(chain_batches(4, 4), 4)
        self.assertEqual(chain_batches(9, 4), [4, 4, 1])
        with self.assertRaises(ValueError):
            chain_batches(0, 4)

    def test_cross_matches_peer_weighted_reference(self):
        rng = np.random.default_rng(22)
        groups = np.array(["a", "a", "b", "c", "c", "c"])
        weights = np.array([1., 2., 1., 3., 4., 5.])
        x = rng.random((6, 19))
        expected = np.zeros_like(x)
        for g in range(6):
            peers = (groups == groups[g]) & (np.arange(6) != g)
            if peers.any():
                expected[g] = (weights[peers] / weights[peers].sum()) @ x[peers]
        np.testing.assert_allclose(promo_math.cross(x, groups, weights), expected, atol=1e-14)

    def test_rolling_preserves_nan_fallback_and_window_edges(self):
        x = np.array([[np.nan, 1, 4, np.nan, 8, 7, 3], [np.nan] * 7, [np.nan, 5, np.nan, np.nan, np.nan, np.nan, np.nan]])
        for how in ("median", "quantile"):
            expected = []
            for row in x:
                r = pd.Series(row).rolling(4, center=True, min_periods=2)
                s = (r.median() if how == "median" else r.quantile(.7)).ffill().bfill()
                expected.append(s.fillna(np.nanmedian(row) if np.isfinite(row).any() else 0))
            np.testing.assert_array_equal(_roll(x, 4, 2, how, q=.7), np.array(expected))

    def test_large_array_uses_anonymous_mapping(self):
        cfg = Config()
        cfg.runtime.host_array_mib = 1
        with tempfile.TemporaryDirectory() as d:
            cfg.runtime.work_dir = d
            x = allocate_draws((1024, 1024), np.float64, cfg)
            self.assertIsInstance(x, np.memmap)
            x[0] = 7
            self.assertEqual(x[0, 99], 7)
            self.assertEqual(list(Path(d).iterdir()), [])
            del x

    @unittest.skipUnless(importlib.util.find_spec("pyarrow"), "Parquet cache needs pyarrow")
    def test_csv_cache_preserves_ids_empty_and_invalidates(self):
        with tempfile.TemporaryDirectory() as d:
            csv = Path(d) / "source.csv"
            csv.write_text('id,value\n001,\nNULL,\\N\n', encoding="utf-8")
            a = read_csv_files([csv], d)
            b = read_csv_files([csv], d)
            pd.testing.assert_frame_equal(a, b)
            self.assertEqual(a.iloc[0].tolist(), ["001", ""])
            csv.write_text('id,value\n002,3\n', encoding="utf-8")
            self.assertEqual(read_csv_files([csv], d).iloc[0].tolist(), ["002", "3"])


@unittest.skipUnless(importlib.util.find_spec("meridian"), "Integration tests need existing Meridian installation")
class MeridianAccelerationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from promo.runtime import bootstrap
        bootstrap(["--device", "cpu", "--precision", "float64"])
        from promo.analysis.benchmark import fixture
        cls.cfg = Config()
        cls.cfg.runtime.device = "cpu"
        cls.cfg.runtime.draw_batch = 3
        cls.mmm, cls.P = fixture(cls.cfg, draws=5)

    def test_activity_and_plan_match_official_analyzer(self):
        from promo.analysis.benchmark import compare
        self.assertTrue(compare(self.mmm, self.P, self.cfg, repeats=1)["passed"])

    def test_jit_kernel_matches_numpy_all_financial_components(self):
        import jax
        from promo.model.accelerator import _cuda_kernel, _reduce_numpy, effective_coefficients
        base = self.P.treatments()[0]
        gamma = effective_coefficients(self.mmm, base)
        rng = np.random.default_rng(1)
        args = [gamma, base * .01, base * -.1, self.P.money["units"], rng.normal(size=(4, *base.shape[:2]))]
        expected = _reduce_numpy(*args)[0]
        actual = np.asarray(_cuda_kernel()(*[jax.device_put(v) for v in args]))
        np.testing.assert_allclose(actual, expected, rtol=1e-10, atol=1e-7)

    def test_device_path_padding_spillovers_and_complete_draws(self):
        import jax
        from promo.model.accelerator import _cuda_kernel
        from promo.analysis.counterfactual import CF
        cf = CF(self.mmm, self.P, self.cfg)
        f = cf.fast
        # 在 CPU JAX 设备上覆盖 CUDA 路径的批量、日期分桶和回传逻辑。
        f.gpu = True
        f.gamma_device = jax.device_put(f.gamma)
        f.kernel = _cuda_kernel()
        mask = np.zeros_like(self.P.money["units"], dtype=bool)
        mask[0, 22:25] = True
        result = cf.run_mask(mask)
        oracle_cfg = copy.deepcopy(self.cfg)
        oracle_cfg.runtime.fast_cf = False
        oracle = CF(self.mmm, self.P, oracle_cfg).run_mask(mask)
        np.testing.assert_allclose(result["dQ"], oracle["dQ"], rtol=1e-9, atol=1e-8)
        np.testing.assert_allclose(result["dprofit_g"], oracle["dprofit_g"], rtol=1e-9, atol=1e-7)
        self.assertTrue(np.any(result["dQ"][:, 1] != 0))  # 同品类溢出也保留。
        zero = cf.run_mask(np.zeros_like(mask))
        np.testing.assert_array_equal(zero["dQ"], 0)

    def test_shared_sigma_scales_noise_by_each_population(self):
        from types import SimpleNamespace
        from unittest.mock import patch
        from promo.model.posterior import predictive_draws
        post = self.mmm.inference_data.posterior.isel(chain=slice(0, 1), draw=slice(0, 2))
        pop = np.array([1., 2., 4.])
        fake = SimpleNamespace(inference_data=SimpleNamespace(posterior=post),
                               input_data=SimpleNamespace(geo=list(range(3)), time=list(range(2)), population=pop),
                               kpi_transformer=SimpleNamespace(population_scaled_stdev=2.))
        cfg = copy.deepcopy(self.cfg)
        cfg.model.kpi_transform = "level"
        cfg.model.common_day_shock = False  # 这里只检验单元自身噪声的尺度；共同冲击另有测试
        with patch("promo.model.posterior.batches", return_value=[(slice(0, 2), post, None)]), \
             patch("promo.model.posterior.expected", return_value=np.zeros((2, 3, 2))):
            actual = predictive_draws(fake, cfg, seed=5)
        noise = np.random.default_rng(np.random.SeedSequence([5, 0])).standard_normal((2, 3, 2))
        sigma = np.asarray(post["sigma"]).reshape(2, -1)
        expected = np.maximum(0, noise * sigma[:, :, None] * 2 * pop[None, :, None])
        np.testing.assert_allclose(actual, expected)

    def test_predictive_draw_order_and_noise_independent_of_batch_size(self):
        from promo.model.posterior import predictive_draws
        a = predictive_draws(self.mmm, self.cfg, seed=19)
        cfg = copy.deepcopy(self.cfg)
        cfg.runtime.draw_batch = 2
        b = predictive_draws(self.mmm, cfg, seed=19)
        np.testing.assert_allclose(a, b, rtol=1e-12, atol=1e-12)

    def test_report_scenarios_preserve_means_and_joint_time_samples(self):
        from meridian.analysis.tensors import DataTensors
        from promo.model.posterior import anchored_scenarios
        base = self.P.treatments()[0]
        scenarios = {
            "promo": DataTensors(non_media_treatments=base * .95),
            "media": DataTensors(media=self.P.media * .5),
            "both": DataTensors(non_media_treatments=base * .95, media=self.P.media * .5),
            "control": DataTensors(controls=self.P.controls * .9),
        }
        cfg = copy.deepcopy(self.cfg)
        cfg.runtime.fast_cf = False
        for aggregate in (True, False):
            actual = anchored_scenarios(self.mmm, self.cfg, self.P.money["units"], scenarios, aggregate)
            expected = anchored_scenarios(self.mmm, cfg, self.P.money["units"], scenarios, aggregate)
            for key in scenarios:
                np.testing.assert_allclose(actual[key], expected[key], rtol=1e-10, atol=1e-8)


if __name__ == "__main__":
    unittest.main()
