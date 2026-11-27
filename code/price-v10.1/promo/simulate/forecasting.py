"""只用训练期拟合变换和参数，使用历史已知输入预测训练期外的销量。"""
from __future__ import annotations

import copy

import numpy as np
import pandas as pd

from promo.model import features
from promo.data import preprocess
from promo.model.posterior import allocate_draws, batches, day_shock, shock_paths, split_noise


def linear_trend(mu, locations, future_days, half_life=None):
    """逐个后验样本延伸最后两个趋势节点，不重新估计未来节点。"""
    points = np.asarray(locations, dtype=int)
    if len(points) < 2 or points[-1] <= points[-2]:
        raise ValueError("趋势外推需要至少两个不同的训练节点")
    slope = (mu[..., points[-1]] - mu[..., points[-2]]) / (points[-1] - points[-2])
    days = np.arange(1, future_days + 1)
    if half_life is not None:
        if half_life <= 0:
            raise ValueError("趋势半衰期必须为正数")
        days = np.cumsum(np.exp2(-(days - 1) / half_life))
    return np.concatenate([mu, mu[..., -1:] + slope[..., None] * days], axis=-1)


def frozen_mapping(training, attributes):
    """冻结训练期的“单品 → 建模单元”映射。预测期新出现的单品按系列并入已有长尾单元；
    对不上的单独列出，它们的销量不参与评分（见 coverage）。"""
    mapping = training.sku_map.copy()
    new = attributes[~attributes.sku.isin(mapping.sku)].copy()
    tails = mapping[mapping.tier.eq("tail")]
    by_series = tails.drop_duplicates("series").set_index("series").unit.to_dict()
    fallback = "长尾-其他" if "长尾-其他" in training.units else None
    new["unit"] = new.series.map(by_series).fillna(fallback or "")
    unmatched = new[new.unit.eq("")].copy()
    new = new[new.unit.ne("")].copy()
    new["tier"] = "tail"
    new["paid_total"] = 0.0
    mapping = pd.concat([mapping, new[mapping.columns]], ignore_index=True)
    return mapping, unmatched


def build_prediction_panel(tables, training, cfg, end):
    """构造预测面板：日期延到 end，训练期部分原样沿用，预测期用已知的排期、力度和广告。
    同时返回预测期未入模销量和对不上的新单品，用来说明评分覆盖了多少销量。"""
    future_cfg = copy.deepcopy(cfg)
    future_cfg.scope.end = str(pd.Timestamp(end).date())
    pre = preprocess.build(tables, future_cfg)
    pre["tiers"], unmatched = frozen_mapping(training, pre["sku_attr"])
    panel = features.build(pre, tables, future_cfg, fitted=training)
    missing = set(unmatched.sku)
    excluded = pre["sku_day"][pre["sku_day"].sku.isin(missing)]
    excluded = excluded[excluded.date.gt(training.dates[-1])]
    coverage = excluded.groupby("date").units.sum().reindex(panel.dates, fill_value=0)
    return panel, pd.DataFrame({"date": panel.dates, "unmodeled_actual": coverage.to_numpy()}), unmatched


def _scaled_inputs(mmm, training, panel):
    """用训练期拟合好的变换，把预测面板的控制变量、优惠变量、广告换到模型内部尺度。"""
    from meridian import backend
    dtype = backend.np_float_dtype
    treatment, names = panel.treatments()
    if names != training.treatments()[1]:
        raise ValueError("预测期优惠变量与训练期不一致")
    control = mmm.controls_transformer.forward(backend.to_tensor(panel.controls.astype(dtype)))
    non_media = mmm.non_media_transformer.forward(backend.to_tensor(treatment.astype(dtype)))
    media = panel.media.astype(dtype)
    how = training.cfg.model.media_unit_scale
    if training.cfg.model.kpi_transform == "log" and how not in (None, "none"):
        scale = (training.media.mean(axis=1)[:, None, :] if how == "spend" else
                 np.maximum(training.money["units"].mean(axis=1), 1e-6)[:, None, None])
        media = media / np.maximum(scale, 1e-9)
    media = mmm.media_tensors.media_transformer.forward(backend.to_tensor(media))
    return control, non_media, media


def latent_outcome(mmm, subset, training, panel):
    """复用官方变换及 Adstock/Hill，只显式扩展趋势的时间维度。"""
    from meridian import backend
    dtype = backend.np_float_dtype
    control, non_media, media = _scaled_inputs(mmm, training, panel)
    values = {k: backend.to_tensor(np.asarray(v, dtype=dtype)) for k, v in subset.data_vars.items()}
    mu = np.asarray(subset["mu_t"])
    n_future = len(panel.dates) - len(training.dates)
    if n_future:
        mu = linear_trend(mu, mmm.model_context.knot_info.knot_locations, n_future,
                          training.cfg.model.forecast_trend_half_life)
    raw = values["tau_g"][..., None] + backend.to_tensor(mu[..., None, :].astype(dtype))
    raw = raw + backend.einsum("bsgf,gtf->bsgt", values["gamma_gc"], control)
    raw = raw + backend.einsum("bsgf,gtf->bsgt", values["gamma_gn"], non_media)
    ad = mmm.model_equations.adstock_hill_media(
        media=media, alpha=values["alpha_m"], ec=values["ec_m"], slope=values["slope_m"],
        decay_functions=mmm.model_context.adstock_decay_spec.media,
        n_times_output=len(panel.dates),
    )
    raw = raw + backend.einsum("bsgtm,bsgm->bsgt", ad, values["beta_gm"])
    outcome = np.asarray(mmm.kpi_transformer.inverse(raw))
    return outcome.reshape(-1, len(panel.units), len(panel.dates))


def verify_prediction(mmm, training, cfg):
    """自检：用本模块的公式在训练期重算期望，与官方 Analyzer 的结果逐值比对，不一致就报错。"""
    from promo.model.posterior import expected
    ix, subset, analyzer = next(batches(mmm, cfg))
    subset = subset.isel(draw=slice(0, 2))
    actual = latent_outcome(mmm, subset, training, training)
    from meridian.analysis import analyzer as analysis
    import arviz as az
    ref = analysis.Analyzer(mmm, inference_data=az.InferenceData(posterior=subset))
    expected_values = expected(ref, cfg)
    tolerance = 3e-4 if cfg.runtime.precision == "float32" else 1e-8
    np.testing.assert_allclose(actual, expected_values, rtol=tolerance, atol=tolerance * 10)
    return {"passed": True, "max_absolute_error": float(np.max(np.abs(actual - expected_values)))}


def forecast_draws(mmm, training, panel, cfg, seed=7):
    """预测期件数的预测分布 (S,G,预测天数)：潜在期望（可做相似日校准）+ 共同日度冲击 + 单元自身噪声。"""
    from meridian import backend
    if not panel.dates[:len(training.dates)].equals(training.dates):
        raise ValueError("预测日期必须以训练日期为前缀")
    post = mmm.inference_data.posterior
    C, D = post.sizes["chain"], post.sizes["draw"]
    n = len(training.dates)
    out = allocate_draws((C * D, len(panel.units), len(panel.dates) - n), backend.np_float_dtype, cfg)
    scale = float(np.asarray(mmm.kpi_transformer.population_scaled_stdev))
    pop = np.asarray(mmm.input_data.population)
    rngs = [np.random.default_rng(np.random.SeedSequence([seed, c])) for c in range(C)]
    reference = None
    if cfg.model.forecast_reference_days:
        from promo.simulate.forecast_reference import historical_reference
        if cfg.model.kpi_transform != "log":
            raise ValueError("相似日校准仅用于对数销量")
        reference = historical_reference(training, panel, cfg.model.forecast_reference_days)
    # 各单元共同的日度冲击：用训练期残差估计，预测期按同样的幅度和相关性生成
    shock_sd = shock_rho = 0.0
    if getattr(cfg.model, "common_day_shock", False) and cfg.model.kpi_transform == "log":
        fitted_mean, k = 0.0, 0
        for ix, subset, _ in batches(mmm, cfg):
            if ix.start % D:
                continue  # 每条链只取第一批样本
            latent = latent_outcome(mmm, subset, training, training)
            fitted_mean, k = fitted_mean + latent.sum(axis=0, dtype=np.float64), k + len(latent)
        noise = float(np.asarray(post["sigma"]).mean() * scale * pop.mean())
        shock_sd, shock_rho = day_shock(np.log1p(training.money["units"]) - fitted_mean / k, noise)
    shock_rngs = [np.random.default_rng(np.random.SeedSequence([seed, 10_000 + c])) for c in range(C)]
    for ix, subset, _ in batches(mmm, cfg):
        latent = latent_outcome(mmm, subset, training, panel)
        mean = reference.apply(latent, n) if reference else latent[:, :, n:]
        sigma = np.asarray(subset["sigma"]).reshape(len(mean), -1)
        sd = sigma[:, :, None] * scale * pop[None, :, None]
        if shock_sd > 0:
            sd = split_noise(sd, shock_sd)
            mean = mean + shock_paths(shock_rngs[ix.start // D], len(mean), mean.shape[-1], shock_sd, shock_rho)[:, None, :]
        y = mean + sd * rngs[ix.start // D].standard_normal(mean.shape)
        if cfg.model.kpi_transform == "log":
            with np.errstate(over="raise", invalid="raise"):
                np.expm1(y, out=y)
        np.maximum(y, 0, out=y)
        if not np.isfinite(y).all() or np.max(y) > np.finfo(out.dtype).max:
            raise FloatingPointError("预测超出数值范围，保留诊断后停止；不截断极端预测")
        out[ix] = y
        print(f"预测样本 {ix.stop}/{C * D}", flush=True)
    return out


def summarize(draws, actual, dates, units, naive):
    """区间在逐样本汇总后计算；兼容单元、日、月三个粒度。"""
    mean = draws.mean(axis=0)
    total = draws.sum(axis=1, dtype=np.float64)
    lo, hi = np.quantile(total, [.1, .9], axis=0)
    daily = pd.DataFrame({"date": dates, "actual": actual.sum(0), "pred_mean": total.mean(0),
                          "pred_p10": lo, "pred_p90": hi, "naive": naive.sum(0)})
    lo, hi = np.quantile(draws, [.1, .9], axis=0)
    unit_daily = pd.DataFrame({"date": np.tile(dates, len(units)), "unit": np.repeat(units, len(dates)),
                               "actual": actual.ravel(), "pred_mean": mean.ravel(),
                               "pred_p10": lo.ravel(), "pred_p90": hi.ravel(), "naive": naive.ravel()})
    monthly = []
    months = pd.DatetimeIndex(dates).to_period("M")
    for month in months.unique():
        mask = months == month
        samples = total[:, mask].sum(axis=1)
        a = float(actual[:, mask].sum())
        monthly.append(dict(month=str(month), actual=a, pred_mean=float(samples.mean()),
                            pred_p10=float(np.quantile(samples, .1)), pred_p90=float(np.quantile(samples, .9)),
                            bias=float(samples.mean() / a - 1) if a else None))
    return daily, unit_daily, pd.DataFrame(monthly), metrics(daily, unit_daily)


def metrics(daily, unit_daily):
    """由每日合计和单元×日两张表算回测指标：MAPE、WAPE、偏差、R²、80% 区间覆盖率，以及朴素预测的对照。"""
    d = daily
    ok = d.actual.gt(0)
    actual_total = float(d.actual.sum())
    denominator = float(((d.actual - d.actual.mean()) ** 2).sum())
    return {
        "days": len(d),
        "mape_daily_total": float(((d.pred_mean[ok] - d.actual[ok]).abs() / d.actual[ok]).mean()) if ok.any() else None,
        "wape_daily_total": float((d.pred_mean - d.actual).abs().sum() / actual_total) if actual_total else None,
        "naive_wape_daily_total": float((d.naive - d.actual).abs().sum() / actual_total) if actual_total else None,
        "wmape_unit_day": float((unit_daily.pred_mean - unit_daily.actual).abs().sum() / actual_total) if actual_total else None,
        "bias_total": float(d.pred_mean.sum() / actual_total - 1) if actual_total else None,
        "r2_daily_total": float(1 - ((d.pred_mean - d.actual) ** 2).sum() / denominator) if denominator else None,
        "coverage80_daily_total": float(((d.actual >= d.pred_p10) & (d.actual <= d.pred_p90)).mean()),
        "naive_mape_daily_total": float(((d.naive[ok] - d.actual[ok]).abs() / d.actual[ok]).mean()) if ok.any() else None,
    }
