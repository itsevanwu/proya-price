"""组装 Meridian InputData、先验、采样、诊断。

设定
- geo = 建模单元（头部大单品各一个，长尾按系列合并）。
- KPI 默认 = log(1+净件数)（kpi_transform="log"）：需求是乘法的，大促日同样力度带来的件数更多，
  加法模型会把这部分放大效应算给大促变量。合成数据验证中加法模型严重低估增量，对数设定接近真值。
  population 取 1，单元间的规模差异由 geo 截距吸收。kpi_transform="level" 时为加法模型，population = 日均净件数。
- 利润在反事实层计算。
- 控制变量（大促、星期）系数在单元之间基本共享（xi_c 先验很小），避免各单元各自的大促系数把促销效应吸走。
- 优惠类变量作为 non-media treatments，系数先验 Normal(0, sd)，正负皆可；基准值 0 = 常态日水平。
- 广告只有花费：默认（ad_mode="media"）全部渠道合成一个媒体变量，带几何衰减和 Hill 饱和；
  用"贡献占比"先验约束广告总贡献（默认约 10%），防止与活动同步加码的广告吞掉促销效果；
  效果在单元间共享（eta_m 小）、衰减和饱和点的先验收窄，减少数据分不清的参数。
  ad_mode="control" 时广告作为控制变量 log(1+滞后花费)，没有媒体参数。
- v10：广告花费先除以单元规模再作为媒体变量（media_unit_scale）；基准单元取净件数最多的单元（baseline_geo）；
  可选每个单元各自的残差标准差（unique_sigma，默认关）。说明见 config.ModelConfig。
"""
from __future__ import annotations

import os

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")

import numpy as np
import pandas as pd

from promo.config import Config
from promo.model.features import Panel
from promo.runtime import chain_batches, get_runtime


def kpi_array(P: Panel, cfg: Config) -> np.ndarray:
    """模型的被解释变量：默认 log(1 + 净件数)。"""
    u = P.money["units"].astype(float)
    return np.log1p(u) if cfg.model.kpi_transform == "log" else u


def media_arrays(P: Panel, cfg: Config) -> tuple[np.ndarray, np.ndarray]:
    """(媒体变量, 花费)。Meridian 内部把媒体变量除以 population × 全体中位数，再过 Hill 曲线；
    对数设定下 population = 1，所以在这里先除以单元规模，让"每件销量对应的花费"在单元间可比。"""
    spend = P.media.astype(float)
    how = cfg.model.media_unit_scale
    if cfg.model.kpi_transform != "log" or how in (None, "none") or not spend.shape[-1]:
        return spend, spend
    if how == "spend":
        scale = spend.mean(axis=1)                                             # (G,M) 单元自身日均花费
        scale = np.where(scale > 0, scale, 1.0)[:, None, :]
    else:
        scale = np.maximum(P.money["units"].mean(axis=1), 1e-6)[:, None, None]  # (G,1,1) 单元日均净件数
    return spend / scale, spend


def build_input_data(P: Panel, treat: np.ndarray, treat_names: list, cfg: Config):
    """把面板装进 Meridian 的 InputData：单元当作 geo，优惠变量作为非媒体处理变量，广告作为媒体变量。"""
    from meridian.data import nd_array_input_data_builder as ndb
    b = ndb.NDArrayInputDataBuilder(kpi_type="non_revenue")
    b.geos = list(P.units)
    times = [d.strftime("%Y-%m-%d") for d in P.dates]
    b.time_coords = times
    b.media_time_coords = times
    b = b.with_kpi(kpi_array(P, cfg))
    if cfg.model.kpi_transform == "log":
        b = b.with_population(np.ones(len(P.units)))
    else:
        b = b.with_population(np.maximum(P.money["units"].mean(axis=1), 1.0))
    if P.controls.shape[-1]:
        b = b.with_controls(P.controls.astype(float), list(P.control_names))
    b = b.with_non_media_treatments(treat.astype(float), list(treat_names))
    if P.media.shape[-1]:
        media, spend = media_arrays(P, cfg)
        b = b.with_media(media, spend, list(P.media_names))
    return b.build()


def build_spec(P: Panel, treat_names: list, cfg: Config, holdout: np.ndarray | None = None):
    """模型设定和先验。要点：
    - 优惠变量：系数先验 Normal(0, sd)，0 = 常态日水平；
    - 控制变量：大促、星期各单元基本共享，季节允许小幅差异；
    - 广告：贡献占比先验 + 收窄的滞后和饱和先验，作为控制项吸收投放的影响；
    - holdout：回测时留出的单元×日不参与估计。"""
    from meridian import backend
    from meridian.model import prior_distribution, spec
    mc = cfg.model
    # 广告：按渠道的贡献占比先验 Beta，合计均值 media_share_prior_mean
    M = max(len(P.media_names), 1)
    share, share_sd = mc.media_share_prior_mean, mc.media_share_prior_sd
    if cfg.feature.ad_mode != "media":  # 广告不作为媒体变量：占位媒体的贡献压到接近 0
        share, share_sd = 0.001, 0.0005
    if mc.kpi_transform == "log":  # 换算成对 log 件数的贡献占比
        lvl = float(np.log1p(P.money["units"]).mean())
        share, share_sd = np.log1p(share) / lvl, np.log1p(share_sd) / lvl
    mu, sd = share / M, share_sd / np.sqrt(M)
    k = mu * (1 - mu) / sd ** 2 - 1
    tfd = backend.tfd
    # A10 可选 float32；所有自定义先验必须跟随 Meridian 的实际精度。
    f64 = backend.np_float_dtype
    sds = np.array([mc.treatment_prior_sd_by_var.get(n, mc.treatment_prior_sd) for n in treat_names], dtype=f64)
    kw = dict(
        gamma_n=tfd.Normal(np.zeros(len(treat_names), dtype=f64), sds, name="gamma_n"),
        # 大促、星期、广告控制项：各单元共享（sd 很小）；季节项：各单元可以有小幅差异
        xi_c=tfd.HalfNormal(np.array([mc.season_geo_sd if c.startswith("season_") else
                                      mc.event_geo_sd if (c == "event" or c.startswith(("ev_", "pk_"))) else mc.control_geo_sd
                                      for c in P.control_names], dtype=f64), name="xi_c"),
    )
    if mc.gift_geo_prior_sd is not None and "x_gift" in treat_names:
        # 其他优惠项保留当前 Meridian 先验尺度。无赠品变化的单元主要借用共同系数。
        default_scale = float(prior_distribution.PriorDistribution().xi_n.scale)
        geo_scales = np.full(len(treat_names), default_scale, dtype=f64)
        geo_scales[treat_names.index("x_gift")] = mc.gift_geo_prior_sd
        kw["xi_n"] = tfd.HalfNormal(geo_scales, name="xi_n")
    if len(P.media_names):
        kw["contribution_m"] = tfd.Beta(f64(mu * k), f64((1 - mu) * k), name="contribution_m")
        if mc.eta_m_sd is not None:
            kw["eta_m"] = tfd.HalfNormal(f64(mc.eta_m_sd), name="eta_m")
        if mc.alpha_m_beta is not None:
            kw["alpha_m"] = tfd.Beta(f64(mc.alpha_m_beta[0]), f64(mc.alpha_m_beta[1]), name="alpha_m")
        if mc.ec_m_loc is not None:
            kw["ec_m"] = tfd.TruncatedNormal(f64(mc.ec_m_loc), f64(mc.ec_m_sd), f64(0.1), f64(10.0), name="ec_m")
    prior = prior_distribution.PriorDistribution(**kw)
    n_knots = max(2, int(round(len(P.dates) / 365.25 * mc.knots_per_year)))
    base_geo = None
    if mc.baseline_geo == "largest":
        base_geo = str(P.units[int(np.argmax(P.money["units"].sum(axis=1)))])
    elif mc.baseline_geo:
        base_geo = mc.baseline_geo
    return spec.ModelSpec(
        prior=prior,
        non_media_treatments_prior_type="coefficient",
        non_media_baseline_values={k: 0.0 for k in treat_names},
        paid_media_prior_type="contribution",
        knots=n_knots,
        unique_sigma_for_each_geo=bool(mc.unique_sigma),
        baseline_geo=base_geo,
        holdout_id=holdout,  # (G,T) bool：留出的单元×日不参与估计（回测用）
        max_lag=8,
    )


def fit(P: Panel, cfg: Config, quick: bool = False, holdout: np.ndarray | None = None, *,
        target_accept: float | None = None, progress_callback=None):
    """建模并采样，返回（模型, 优惠变量名）。quick=True 用少量样本，只为跑通。"""
    from meridian.model import model
    treat, names = P.treatments()
    data = build_input_data(P, treat, names, cfg)
    ms = build_spec(P, names, cfg, holdout)
    mmm = model.Meridian(input_data=data, model_spec=ms)
    mc = cfg.model
    kw = dict(n_chains=mc.n_chains, n_adapt=mc.n_adapt, n_burnin=mc.n_burnin, n_keep=mc.n_keep)
    if quick:
        kw.update(mc.quick)
    rt = get_runtime(cfg)
    kw["n_chains"] = chain_batches(kw["n_chains"], rt.chain_batch)
    if target_accept is not None:
        from immutabledict import immutabledict

        # Meridian passes this mapping as a JAX static argument. TFP copies it before adapting.
        kw["dual_averaging_kwargs"] = immutabledict(target_accept_prob=target_accept)
    if progress_callback is not None:
        kw["progress_callback"] = progress_callback
    mmm.sample_posterior(**kw, seed=mc.seed, reconstruction_batch_size=rt.reconstruction_batch)
    return mmm, names


def diagnostics(mmm, treat_names: list, P: Panel) -> dict[str, pd.DataFrame]:
    """收敛（R-hat）、拟合优度、优惠变量系数（含“后验 sd ÷ 先验 sd”和单元间差异）、残差标准差，
    以及 Meridian 自带的模型检查和共线性检查。"""
    from meridian.analysis import analyzer
    an = analyzer.Analyzer(mmm)
    out = {}
    try:
        rh = an.get_rhat()
        out["rhat_summary"] = pd.DataFrame(
            [(k, float(np.nanmax(np.asarray(v))), float(np.nanmean(np.asarray(v)))) for k, v in rh.items()],
            columns=["param", "rhat_max", "rhat_mean"]).sort_values("rhat_max", ascending=False)
    except Exception as e:  # noqa: BLE001
        out["rhat_summary"] = pd.DataFrame({"error": [repr(e)]})
    try:
        out["predictive_accuracy"] = an.predictive_accuracy(batch_size=get_runtime(P.cfg).analysis_batch).to_dataframe().reset_index()
    except Exception as e:  # noqa: BLE001
        out["predictive_accuracy"] = pd.DataFrame({"error": [repr(e)]})
    # 优惠类变量系数（Meridian 内部标准化尺度）与"每单位力度对应的件数效应"
    post = mmm.inference_data.posterior
    g = np.asarray(post["gamma_n"])  # (chain, draw, n)
    xi = np.asarray(post["xi_n"]) if "xi_n" in post else None
    mc = P.cfg.model
    rows = []
    for i, n in enumerate(treat_names):
        v = g[..., i].ravel()
        prior_sd = float(mc.treatment_prior_sd_by_var.get(n, mc.treatment_prior_sd))
        rows.append(dict(variable=n, mean=v.mean(), p05=np.quantile(v, 0.05), p95=np.quantile(v, 0.95),
                         p_positive=(v > 0).mean(),
                         # 先验 → 后验：后验 sd 远小于先验 sd = 系数主要由数据决定；接近 1 = 数据几乎没提供信息，结果基本是先验
                         prior_sd=prior_sd, post_sd=v.std(), post_sd_over_prior=v.std() / prior_sd,
                         # 系数在单元之间的差异（xi_n）：接近 0 = 各单元弹性基本相同
                         geo_sd=float(xi[..., i].mean()) if xi is not None else np.nan))
    out["nonmedia_coef"] = pd.DataFrame(rows)
    # 各单元的残差标准差（log 尺度；unique_sigma=True 时每个单元一个）
    sig = np.asarray(post["sigma"])
    sig = sig.reshape(-1, sig.shape[-1]) if sig.ndim == 3 else sig.reshape(-1, 1)
    scale = float(np.asarray(mmm.kpi_transformer.population_scaled_stdev))
    names = list(P.units) if sig.shape[1] == len(P.units) else ["全部单元"]
    out["sigma_by_unit"] = pd.DataFrame({"unit": names, "sigma": sig.mean(axis=0) * scale,
                                         "units_per_day": (P.money["units"].mean(axis=1) if len(names) > 1
                                                           else [P.money["units"].mean()])})
    out.update(review(mmm))
    return out


def review(mmm) -> dict[str, pd.DataFrame]:
    """Meridian 自带的两套检查，结果各存一张表（任何一步失败都不影响主流程）。
    - model_review：建模后的质量检查（meridian.analysis.review）——收敛、基础销量是否为负、后验预测 p 值、拟合优度
    - eda_vif：建模前的共线性检查（meridian.model.eda）——每个变量的方差膨胀因子 VIF。
      VIF 高 = 该变量能被其他变量线性表示，系数估不准（例如广告与活动同步加码、力度与大促重合）"""
    out = {}
    try:
        from meridian.analysis.review import reviewer
        rs = reviewer.ModelReviewer(model_context=mmm.model_context, inference_data=mmm.inference_data).run()
        ok = rs.overall_status.name == "PASS"
        rows = [dict(check="总体", status=rs.overall_status.name,
                     detail=f"health_score = {rs.health_score:.1f}" if ok else "有未通过的检查，见下面各行")]
        for r in rs.results:
            rows.append(dict(check=type(r).__name__.replace("CheckResult", ""), status=r.case.status.name,
                             detail=str(r.recommendation or "")))
        out["model_review"] = pd.DataFrame(rows)
    except Exception as e:  # noqa: BLE001
        out["model_review"] = pd.DataFrame({"error": [repr(e)]})
    try:
        arts = {a.level.name: a for a in mmm.eda_engine.check_geo_vif().analysis_artifacts}
        ov = arts["OVERALL"].vif_da.rename("vif_overall").to_dataframe().reset_index()
        var = [c for c in ov.columns if c != "vif_overall"][0]
        ov = ov.rename(columns={var: "variable"})[["variable", "vif_overall"]]
        if "GEO" in arts:
            gv = arts["GEO"].vif_da.rename("v").to_dataframe().reset_index()
            gcol = [c for c in gv.columns if c not in ("v", var)][0]
            gv = gv.replace([np.inf, -np.inf], np.nan)
            agg = gv.groupby(var)["v"].agg(vif_unit_median="median", vif_unit_max="max").reset_index()
            worst = gv.loc[gv.groupby(var)["v"].idxmax().dropna(), [var, gcol]].rename(columns={gcol: "worst_unit"})
            ov = ov.merge(agg.merge(worst, on=var, how="left").rename(columns={var: "variable"}), on="variable", how="left")
        out["eda_vif"] = ov.sort_values("vif_overall", ascending=False)
    except Exception as e:  # noqa: BLE001
        out["eda_vif"] = pd.DataFrame({"error": [repr(e)]})
    return out
