"""分批后验运算；大预测矩阵写临时 mmap，避免同时常驻多份 S×G×T 数组。"""
from __future__ import annotations

from pathlib import Path
import tempfile

import numpy as np

from promo.runtime import get_runtime


def allocate_draws(shape, dtype, cfg):
    """为 (样本, 单元, 天) 的大数组分配空间；超过阈值时改用临时文件映射，降低内存峰值。"""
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
    """KPI（默认对数件数）的后验期望，形状 (S,G,T)；new_data 给出时按替换后的输入计算。"""
    q = np.asarray(an.expected_outcome(use_kpi=True, aggregate_geos=False, aggregate_times=False,
                                      new_data=new_data, batch_size=get_runtime(cfg).analysis_batch))
    return q.reshape(-1, q.shape[-2], q.shape[-1])


def day_shock(resid: np.ndarray, noise_sd: float) -> tuple[float, float]:
    """从训练期残差里估计“各单元共同的日度冲击”，返回（标准差, 一阶自相关）。

    resid：(G,T) KPI 尺度（默认是对数件数）上的 实际 − 模型期望，未参与估计的格子为 NaN。
    noise_sd：模型的观测噪声标准差（同一尺度）。

    模型假定各单元的噪声相互独立，但真实数据里有全店同涨同跌的日子（平台流量、天气、舆情）。
    每天对各单元的残差取平均：若噪声真的独立，这个平均值的方差应约为 noise_sd² / 单元数；
    超出的部分就是共同冲击的方差。相邻日子的冲击往往相关，用一阶自相关刻画，
    这样活动窗口（连续多天）加总后的区间也会相应变宽。
    """
    n = np.isfinite(resid).sum(axis=0)
    ok = n >= 2
    if ok.sum() < 10:
        return 0.0, 0.0
    d = np.nanmean(resid[:, ok], axis=0)
    excess_var = float(d.var() - np.mean(noise_sd ** 2 / n[ok]))
    if excess_var <= 0:
        return 0.0, 0.0
    c = d - d.mean()
    rho = float((c[1:] @ c[:-1]) / (c @ c))
    return float(np.sqrt(excess_var)), float(np.clip(rho, 0.0, 0.95))


def shock_paths(rng, n_draws: int, n_days: int, sd: float, rho: float) -> np.ndarray:
    """(n_draws, n_days) 的共同冲击路径：平稳 AR(1)，边际标准差 sd，一阶自相关 rho。"""
    eps = rng.standard_normal((n_draws, n_days))
    out = np.empty_like(eps)
    out[:, 0] = eps[:, 0]
    k = np.sqrt(1 - rho ** 2)
    for t in range(1, n_days):
        out[:, t] = rho * out[:, t - 1] + k * eps[:, t]
    return sd * out


def split_noise(sd: np.ndarray, shock_sd: float) -> np.ndarray:
    """加入共同冲击后单元自身噪声的标准差。

    模型估出的 sd 已经包含共同冲击的波动，所以要把它扣掉，单元层面的总波动保持不变；
    至少保留原来的一半，避免个别噪声很小的单元被扣成 0。
    """
    return np.sqrt(np.maximum(sd ** 2 - shock_sd ** 2, 0.25 * sd ** 2))


def training_day_shock(mmm, cfg) -> tuple[float, float]:
    """用已拟合模型在训练期的残差估计共同日度冲击。只取每条链的第一批样本，够用且省时。"""
    post = mmm.inference_data.posterior
    mean, n = 0.0, 0
    for ix, subset, an in batches(mmm, cfg):
        if ix.start % post.sizes["draw"]:
            continue
        r = expected(an, cfg)
        mean, n = mean + r.sum(axis=0, dtype=np.float64), n + len(r)
    resid = np.asarray(mmm.input_data.kpi, dtype=float) - mean / n
    holdout = getattr(mmm.model_spec, "holdout_id", None)
    if holdout is not None:  # 回测留出的格子没有参与估计，不能用来估噪声
        resid = np.where(np.asarray(holdout, dtype=bool), np.nan, resid)
    scale = float(np.asarray(mmm.kpi_transformer.population_scaled_stdev))
    pop = np.asarray(mmm.input_data.population, dtype=float)
    sigma = np.asarray(post["sigma"]).mean() * scale * float(pop.mean())
    return day_shock(resid, float(sigma))


def predictive_draws(mmm, cfg, seed=0):
    """件数的预测分布 (S,G,T) = 后验期望 + 观测噪声（+ 各单元共同的日度冲击）。

    分批生成；每链独立 RNG，结果不随 draw_batch 改变。
    """
    from meridian import backend
    post = mmm.inference_data.posterior
    C, D = post.sizes["chain"], post.sizes["draw"]
    G, T = len(mmm.input_data.geo), len(mmm.input_data.time)
    out = allocate_draws((C * D, G, T), backend.np_float_dtype, cfg)
    scale = float(np.asarray(mmm.kpi_transformer.population_scaled_stdev))
    pop = np.asarray(mmm.input_data.population, dtype=float)
    rngs = [np.random.default_rng(np.random.SeedSequence([seed, c])) for c in range(C)]
    shock_sd, shock_rho = training_day_shock(mmm, cfg) if getattr(cfg.model, "common_day_shock", False) else (0.0, 0.0)
    shock_rngs = [np.random.default_rng(np.random.SeedSequence([seed, 10_000 + c])) for c in range(C)]
    for ix, subset, an in batches(mmm, cfg):
        r = expected(an, cfg)
        sig = np.asarray(subset["sigma"]).reshape(len(r), -1)
        # sigma 无论共享还是按 geo 设置，KPI 逆变换都逐 geo 乘 population。
        sd = sig[:, :, None] * scale * pop[None, :, None]
        if shock_sd > 0:
            sd = split_noise(sd, shock_sd)
            r = r + shock_paths(shock_rngs[ix.start // D], len(r), T, shock_sd, shock_rho)[:, None, :]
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
