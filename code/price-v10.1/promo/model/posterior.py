"""分批后验运算；大预测矩阵写临时 mmap，避免同时常驻多份 S×G×T 数组。"""
from __future__ import annotations

from pathlib import Path
import tempfile

import numpy as np

from promo.runtime import get_runtime


def allocate_draws(shape, dtype, cfg):
    rt = get_runtime(cfg)
    nbytes = int(np.prod(shape)) * np.dtype(dtype).itemsize
    if nbytes <= rt.host_array_mib * 1024 ** 2:
        return np.empty(shape, dtype=dtype)
    path = Path(rt.work_dir)
    path.mkdir(parents=True, exist_ok=True)
    # Linux 匿名临时文件：映射有效期间可用，进程退出后自动释放磁盘空间。
    with tempfile.TemporaryFile(prefix="posterior-", dir=path) as f:
        f.truncate(nbytes)
        return np.memmap(f, dtype=dtype, mode="r+", shape=shape)


def batches(mmm, cfg):
    """按链、draw 依次迭代。扁平样本顺序与原实现的 (chain, draw) reshape 一致。"""
    import arviz as az
    from meridian.analysis import analyzer
    rt = get_runtime(cfg)
    post = mmm.inference_data.posterior
    draws = post.sizes["draw"]
    for c in range(post.sizes["chain"]):
        for start in range(0, draws, rt.draw_batch):
            stop = min(start + rt.draw_batch, draws)
            subset = post.isel(chain=slice(c, c + 1), draw=slice(start, stop))
            an = analyzer.Analyzer(mmm, inference_data=az.InferenceData(posterior=subset))
            yield slice(c * draws + start, c * draws + stop), subset, an


def expected(an, cfg, new_data=None):
    q = np.asarray(an.expected_outcome(use_kpi=True, aggregate_geos=False, aggregate_times=False,
                                      new_data=new_data, batch_size=get_runtime(cfg).analysis_batch))
    return q.reshape(-1, q.shape[-2], q.shape[-1])


def predictive_draws(mmm, cfg, seed=0):
    """分批生成观测噪声；每链独立 RNG，结果不随 draw_batch 改变。"""
    from meridian import backend
    post = mmm.inference_data.posterior
    C, D = post.sizes["chain"], post.sizes["draw"]
    G, T = len(mmm.input_data.geo), len(mmm.input_data.time)
    out = allocate_draws((C * D, G, T), backend.np_float_dtype, cfg)
    scale = float(np.asarray(mmm.kpi_transformer.population_scaled_stdev))
    pop = np.asarray(mmm.input_data.population, dtype=float)
    rngs = [np.random.default_rng(np.random.SeedSequence([seed, c])) for c in range(C)]
    for ix, subset, an in batches(mmm, cfg):
        r = expected(an, cfg)
        sig = np.asarray(subset["sigma"]).reshape(len(r), -1)
        # sigma 无论共享还是按 geo 设置，KPI 逆变换都逐 geo 乘 population。
        sd = sig[:, :, None] * scale * pop[None, :, None]
        y = r + sd * rngs[ix.start // D].standard_normal(r.shape)
        if cfg.model.kpi_transform == "log":
            with np.errstate(over="raise", invalid="raise"):
                np.expm1(y, out=y)
        np.maximum(y, 0, out=y)
        if not np.isfinite(y).all() or np.max(y) > np.finfo(out.dtype).max:
            raise FloatingPointError("预测超出当前精度范围，请检查外推或用 --precision float64 复核")
        out[ix] = y
    return out


def anchored_scenarios(mmm, cfg, units, scenarios, aggregate_times=False):
    """以观测销量锚定的分解。只保存 G×T 均值或 S×G 样本，复用相同广告/控制路径。

    报告的 Shapley、基础销量拆解、广告曲线共享这一分批实现。
    """
    from dataclasses import fields
    import hashlib
    from meridian.analysis.tensors import DataTensors
    log = cfg.model.kpi_transform == "log"
    S = mmm.inference_data.posterior.sizes["chain"] * mmm.inference_data.posterior.sizes["draw"]
    out = {k: np.zeros((S, len(units)) if aggregate_times else units.shape, dtype=np.float64) for k in scenarios}
    shortcut = get_runtime(cfg).fast_cf and mmm.input_data.non_media_treatments is not None
    base = np.asarray(mmm.input_data.non_media_treatments) if shortcut else None
    if shortcut:
        from promo.model.accelerator import effective_coefficients
        gamma = effective_coefficients(mmm, base)
    paths, requests = {}, {}
    for name, nd in scenarios.items():
        other = {f.name: getattr(nd, f.name) for f in fields(nd)
                 if getattr(nd, f.name) is not None and (f.name != "non_media_treatments" or not shortcut)}
        key = tuple((k, np.asarray(v).shape, str(np.asarray(v).dtype), hashlib.sha256(np.asarray(v).tobytes()).digest())
                    for k, v in other.items())
        paths[key] = DataTensors(**other)
        delta = nd.non_media_treatments - base if shortcut and nd.non_media_treatments is not None else None
        requests[name] = (key, delta)
    for ix, _, an in batches(mmm, cfg):
        r0 = expected(an, cfg) if any(bool(k) for k in paths) else None
        deltas = {k: (expected(an, cfg, nd) - r0 if k else 0.0) for k, nd in paths.items()}
        for name, (key, dt) in requests.items():
            delta = deltas[key]
            if dt is not None:
                delta = delta + np.einsum("sgn,gtn->sgt", gamma[ix], dt)
            with np.errstate(over="raise", invalid="raise"):
                q = units[None] * np.exp(delta) if log else units[None] + delta
            if aggregate_times:
                out[name][ix] = np.broadcast_to(q, (ix.stop-ix.start, *units.shape)).sum(2)
            else:
                out[name] += np.broadcast_to(q, (ix.stop-ix.start, *units.shape)).sum(0, dtype=np.float64) / S
    return out
