"""服务器加速自检与微基准（合成输入、先验样本，不代表正式训练速度或收敛）。"""
from __future__ import annotations

import argparse
import copy
import json
import time

from promo import runtime

if __name__ == "__main__":
    runtime.bootstrap()

import numpy as np
import pandas as pd


def fixture(cfg, draws=8):
    """造一个很小的合成面板和先验样本当作“后验”，用于环境自检和单元测试，不需要真的采样。"""
    from dataclasses import replace
    import arviz as az
    from meridian import backend
    from meridian.model import model as meridian_model
    from promo.model.features import Panel, MONEY
    from promo.model.fit import build_input_data, build_spec
    rng = np.random.default_rng(12)
    G, T = 3, 80
    units = rng.uniform(40, 90, (G, T))
    money = {k: np.zeros((G, T)) for k in MONEY}
    money.update(units=units, retail=units * 100, paid=units * 75, cogs=units * 20,
                 sales=units * 80, gift_cost=units * 3, comm=units * 1.5,
                 pfee=units * 3, pfee_base=units * 75)
    ratios = {"price_ratio": np.full((G, T), .9), "order_rate": np.full((G, T), .02),
              "gift_rate": np.full((G, T), .02)}
    x = {k: rng.uniform(.01, .09, (G, T)) for k in ("x_price", "x_order", "x_gift")}
    x["x_live_ljq"] = (rng.uniform(size=(G, T)) > .7).astype(float)
    P = Panel(units=["A", "B", "C"], dates=pd.date_range("2025-01-01", periods=T), money=money,
              ratios=ratios, base=ratios, x=x, act_unit=pd.DataFrame(), act_meta=pd.DataFrame(),
              normal_mask=np.ones((G, T), bool), groups=np.array(["face", "face", "body"]),
              weights=np.array([1., 2., 3.]), controls=rng.normal(size=(G, T, 2)),
              control_names=["control_a", "control_b"], media=rng.uniform(1, 20, (G, T, 1)),
              media_names=["ad"], sku_map=pd.DataFrame(), base_mean=ratios, live_vars=["x_live_ljq"], cfg=cfg)
    cfg.model.treatment_prior_sd = .1
    tr, names = P.treatments()
    data = build_input_data(P, tr, names, cfg)
    spec = build_spec(P, names, cfg)
    # 自检用温和的合成参数，避免未经训练的宽先验产生天文量级的模拟销量。
    spec = replace(spec, prior=replace(spec.prior, xi_n=backend.tfd.HalfNormal(backend.np_float_dtype(.02), name="xi_n")))
    original = meridian_model.Meridian(input_data=data, model_spec=spec)
    original.sample_prior(draws, seed=2)
    # 复制成两条链，用于检查展平顺序和非整批 draw。此处只测试计算，与训练收敛无关。
    import xarray as xr
    prior = original.inference_data.prior
    second = prior.isel(draw=slice(None, None, -1)).assign_coords(draw=prior.draw)
    posterior = xr.concat([prior, second], dim="chain").assign_coords(chain=[0, 1])
    mmm = meridian_model.Meridian(input_data=data, model_spec=spec, inference_data=az.InferenceData(posterior=posterior))
    return mmm, P


def compare(mmm, P, cfg, repeats=3):
    """对账并计时：快速反事实 vs 官方 Analyzer 的增量件数与利润分项，返回最大误差和耗时。"""
    from promo.analysis.counterfactual import CF
    from promo.model.accelerator import _cuda_kernel, _reduce_numpy
    fast = CF(mmm, P, cfg)
    if fast.fast is None:
        raise ValueError("自检需要默认 log 模型与快速反事实")
    reference_cfg = copy.deepcopy(cfg)
    reference_cfg.runtime.fast_cf = False
    reference = CF(mmm, P, reference_cfg)
    mask = np.zeros_like(P.money["units"], dtype=bool)
    mask[0, 20:27] = True
    scenarios = [dict(), dict(zero_keys=("x_price", "x_order", "x_gift", "x_live_ljq")),
                 dict(plan={"x_price": .06, "x_order": .03, "x_gift": .02}, fixed_cost=100)]
    max_error = max_relative_error = 0.0
    tol = 5e-4 if cfg.runtime.precision == "float32" else 1e-8
    for scenario in scenarios:
        actual = fast.run_mask(mask, keep_draws=False, **scenario)
        expected = reference.run_mask(mask, keep_draws=False, **scenario)
        for key in ("dQ_g", "vol_g", "leak_p_g", "leak_g_g", "comm_g", "dprofit_g"):
            a, b = actual[key], expected[key]
            max_error = max(max_error, float(np.max(np.abs(a-b))))
            max_relative_error = max(max_relative_error, float(np.max(np.abs(a-b) / np.maximum(1., np.abs(b)))))
            np.testing.assert_allclose(a, b, rtol=tol, atol=tol * 100)
    # 同一份输入比较融合 GPU 核与 NumPy，包括尾批、所有利润分项。
    import jax
    if fast.fast.gpu:
        f = fast.fast
        da = np.zeros_like(f.base)
        dc = -f.base * .1
        terms = np.full((4, *f.units.shape), .2)
        arrays = [np.asarray(v, dtype=f.dtype) for v in (f.gamma, da, dc, f.units, terms)]
        gpu = np.asarray(_cuda_kernel()(*[jax.device_put(v) for v in arrays]))
        cpu = _reduce_numpy(*arrays)[0]
        np.testing.assert_allclose(gpu, cpu, rtol=tol, atol=tol)
    # 预热后计时，CUDA 的 np.asarray 会等待设备计算结束。
    timings = {}
    for name, cf in (("analyzer", reference), ("fast", fast)):
        cf.run_mask(mask, keep_draws=False)
        start = time.perf_counter()
        for _ in range(repeats):
            cf.run_mask(mask, keep_draws=False)
        timings[name + "_seconds_per_activity"] = (time.perf_counter() - start) / repeats
    return {"passed": True, "synthetic_prior_samples": len(fast.fast.gamma), "max_absolute_error": max_error,
            "max_relative_error": max_relative_error,
            "cuda_kernel_tested": fast.fast.gpu, **timings,
            "speedup": timings["analyzer_seconds_per_activity"] / timings["fast_seconds_per_activity"]}


def main(argv=None):
    """命令行入口：检查运行设备和精度，跑一遍对账，把结果打印成 JSON。"""
    from promo.config import Config
    ap = argparse.ArgumentParser(description=__doc__)
    runtime.add_arguments(ap)
    ap.add_argument("--draws", type=int, default=8)
    ap.add_argument("--repeats", type=int, default=3)
    a = ap.parse_args(argv)
    cfg = Config()
    cfg.runtime = runtime.options(a)
    runtime.initialize(cfg)
    mmm, P = fixture(cfg, a.draws)
    print(json.dumps(compare(mmm, P, cfg, a.repeats), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
