"""把一次运行的输出整理成一份可视化 HTML 报告（plotly，离线可打开）。

python -m promo.analysis.report                                         # 读 result/model，生成 report.html
python -m promo.analysis.report --backtest ./result/backtest
python -m promo.analysis.report --meridian-summary                      # 另生成 Meridian 自带报告（广告视角）

报告内容
  概览：合计增量、利润、拟合度、收敛状态
  1 模型拟合：每日实际 vs 预测（全店 / 单元），80% 区间
  2 销量分解：每日销量拆成 基础 / 促销力度 / 达播 / 广告（类似 MMM 的贡献图）
  3 活动：增量排行（含区间）、利润瀑布、活动类型汇总、增量 vs 利润、活动时间线
  4 单品：全部活动合计的单品增量
  5 方案：力度扫描曲线（有方案时）
  6 诊断：R-hat、变量系数与面板回归对照
  7 回测：测试期实际 vs 预测、活动窗口误差（给了 --backtest 时）
  8 数据：渠道构成、退款率、数据检查

拟合和分解需要 mmm.pkl（会算出 fit_daily.csv、decomposition_daily.csv 缓存起来）；没有 mmm.pkl 时这两节跳过。

v10.1 新增四张图（对应 Meridian 的 response curve / prior-posterior / baseline）：
  2 销量分解：基础销量再拆解（趋势水平 / 季节 / 星期 / 大促变量 / 爆发日）、广告响应曲线
  5 方案：各单元的力度响应曲线（depth_response.csv，由 run_pipeline 或 scenario 算出）
  6 诊断：先验与后验分布对比
  前三项从 mmm.pkl 计算，缓存为 baseline_decomp_daily.csv、ad_response.csv、prior_posterior.csv。
"""
from __future__ import annotations

import argparse
import html
import json
import os
import warnings
from pathlib import Path

from promo import runtime

if __name__ == "__main__":
    runtime.bootstrap()

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
warnings.filterwarnings("ignore")

import numpy as np
import pandas as pd

from promo.config import MODEL_RESULT_DIR, Config

PROMO_VARS = ("x_price", "x_order", "x_gift", "pre", "post", "x_price_sq", "cross")
BASE_PARTS = ["趋势水平", "季节", "星期", "大促变量", "爆发日"]
BASE_COLORS = {"趋势水平": "#9AA5B1", "季节": "#1baf7a", "星期": "#e87ba4", "大促变量": "#6250d6", "爆发日": "#eb6834"}
AD_MULTS = (0.0, 0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 2.0)
COLORS = {"基础销量": "#9AA5B1", "促销力度": "#2F6FDE", "达播": "#E07A2E", "广告": "#3BA272", "交互/其他": "#C9CED6"}
KIND_CN = {"calendar": "排期活动", "live": "达播", "total": "合计"}
VAR_CN = {"x_price": "规范到手价降幅", "x_order": "玩法券叠加深度", "x_gift": "超额赠品", "x_price_sq": "降幅平方",
          "pre": "活动前观望", "post": "活动后回落", "cross": "同品类蚕食", "x_live_ljq": "李佳琦达播", "x_live_t2": "二梯队达播"}


def _read(d: Path, name: str) -> pd.DataFrame | None:
    """读结果目录下的一张 CSV；不存在时返回 None。"""
    f = d / f"{name}.csv"
    return pd.read_csv(f) if f.exists() else None


# ---------------------------------------------------------------- 由 mmm.pkl 计算拟合与分解
def model_tables(out: Path, cfg: Config, mmm=None) -> tuple[pd.DataFrame | None, pd.DataFrame | None]:
    """模型拟合表和销量分解表（按日 × 单元）。算过一次就缓存成 CSV，旧结果目录可直接复用。

    分解用 Shapley 值：对数模型里各组因素是乘法关系，“分别去掉一组”的差额相加会超过总量；
    Shapley 取每组在其他组去掉或保留的各种组合下的平均边际贡献，各部分之和恰好等于实际销量。"""
    fit_f, dec_f = out / "fit_daily.csv", out / "decomposition_daily.csv"
    if fit_f.exists() and dec_f.exists():
        return pd.read_csv(fit_f, parse_dates=["date"]), pd.read_csv(dec_f, parse_dates=["date"])
    pk = out / "mmm.pkl"
    if mmm is None and not pk.exists():
        return None, None
    import pickle
    from meridian.analysis import analyzer
    from meridian.analysis.tensors import DataTensors
    from promo.analysis.backtest import predictive_draws
    print("计算模型拟合与销量分解（结果会缓存）…", flush=True)
    if mmm is None:
        with open(pk, "rb") as f:
            mmm = pickle.load(f)
    idata = mmm.input_data
    geos = [str(g) for g in idata.geo.values]
    dates = pd.to_datetime([str(t) for t in idata.time.values])
    kpi = np.asarray(idata.kpi, dtype=float)
    U = np.clip(np.expm1(kpi), 0, None) if cfg.model.kpi_transform == "log" else kpi
    from promo.model.posterior import anchored_scenarios

    # 拟合：预测分布（含观测噪声）
    draws = predictive_draws(mmm, None, cfg)
    fit = []
    for g, name in enumerate(geos):
        d = draws[:, g, :]
        fit.append(pd.DataFrame({"date": dates, "unit": name, "actual": U[g], "pred": d.mean(0),
                                 "p10": np.quantile(d, .1, 0), "p90": np.quantile(d, .9, 0)}))
    fit = pd.concat(fit, ignore_index=True)
    del draws

    # 分解：分别去掉 促销力度 / 达播 / 广告，看销量少多少；剩下的是基础销量
    tr = np.asarray(idata.non_media_treatments, dtype=float)
    names = [str(n) for n in idata.non_media_treatments.coords[idata.non_media_treatments.dims[-1]].values]
    promo = [i for i, n in enumerate(names) if n in PROMO_VARS]
    live = [i for i, n in enumerate(names) if n.startswith("x_live")]
    log = cfg.model.kpi_transform == "log"
    ad_c, ctrl = None, None
    if idata.controls is not None:
        cnames = [str(n) for n in idata.controls.coords[idata.controls.dims[-1]].values]
        if "ad_log" in cnames:
            ad_c, ctrl = cnames.index("ad_log"), np.asarray(idata.controls, dtype=float)

    def without(idx=None, media=False):
        nd = {}
        if idx:
            t = tr.copy()
            t[..., idx] = 0.0
            nd["non_media_treatments"] = t
        if media and idata.media is not None:
            nd["media"] = np.zeros_like(np.asarray(idata.media, dtype=float))
        if media and ad_c is not None:  # ad_mode="control"：广告是控制变量 ad_log
            cc = ctrl.copy()
            cc[..., ad_c] = 0.0
            nd["controls"] = cc
        return DataTensors(**nd)

    # Shapley 分摊：对数模型里各组是乘法关系，"分别去掉一组"的差额加起来会大于总量。
    # 对每一组，取它在所有"其他组去掉/保留"组合下的边际贡献的加权平均，各组之和恰好 = 实际 − 基础
    import itertools
    from math import factorial
    groups = {"促销力度": dict(idx=promo), "达播": dict(idx=live), "广告": dict(media=True)}
    groups = {k: v for k, v in groups.items() if v.get("idx") or v.get("media")}
    names_g = list(groups)
    n = len(names_g)
    requests = {}
    for count in range(1, n + 1):
        for subset in itertools.combinations(names_g, count):
            idx = sum((groups[k].get("idx", []) for k in subset), [])
            requests[frozenset(subset)] = without(idx or None, media=any(groups[k].get("media") for k in subset))
    cache = anchored_scenarios(mmm, cfg, U, requests)
    cache[frozenset()] = U.astype(float)

    def q(S):
        return cache[frozenset(S)]

    c = {k: np.zeros_like(U, dtype=float) for k in ["促销力度", "达播", "广告"]}
    for k in names_g:
        rest = [x for x in names_g if x != k]
        for r in range(len(rest) + 1):
            for S in itertools.combinations(rest, r):
                w = factorial(len(S)) * factorial(n - len(S) - 1) / factorial(n)
                c[k] += w * (q(S) - q(set(S) | {k}))
    q_base = q(names_g)
    k = np.ones_like(U, dtype=float)
    dec = []
    for g, name in enumerate(geos):
        row = {"date": dates, "unit": name, "实际": U[g], "基础销量": q_base[g]}
        for kk, v in c.items():
            row[kk] = v[g] * k[g]
        dec.append(pd.DataFrame(row))
    dec = pd.concat(dec, ignore_index=True)
    fit.to_csv(fit_f, index=False, encoding="utf-8-sig")
    dec.to_csv(dec_f, index=False, encoding="utf-8-sig")
    return fit, dec


# ---------------------------------------------------------------- 图
def extra_tables(out: Path, cfg: Config, mmm=None) -> dict:
    """基础销量再拆解、广告响应曲线、先验与后验。从 mmm.pkl 计算一次，缓存成 csv；任何一项失败都只跳过那一项。"""
    names = ["baseline_decomp_daily", "ad_response", "prior_posterior"]
    res = {n: _read(out, n) for n in names}
    pk = out / "mmm.pkl"
    if all(v is not None for v in res.values()) or (mmm is None and not pk.exists()):
        return res
    import pickle
    from meridian.analysis import analyzer
    from meridian.analysis.tensors import DataTensors
    print("计算基础销量拆解、广告响应曲线、先验后验对比（结果会缓存）…", flush=True)
    if mmm is None:
        with open(pk, "rb") as f:
            mmm = pickle.load(f)
    idata = mmm.input_data
    geos = [str(g) for g in idata.geo.values]
    dates = pd.to_datetime([str(t) for t in idata.time.values])
    G, T = len(geos), len(dates)
    log = cfg.model.kpi_transform == "log"
    kpi = np.asarray(idata.kpi, dtype=float)
    U = np.clip(np.expm1(kpi), 0, None) if log else kpi
    from promo.model.posterior import anchored_scenarios

    tr = np.asarray(idata.non_media_treatments, dtype=float) if idata.non_media_treatments is not None else None
    media = np.asarray(idata.media, dtype=float) if idata.media is not None else None
    ctrl, cnames = None, []
    if idata.controls is not None:
        ctrl = np.asarray(idata.controls, dtype=float)
        cnames = [str(n) for n in idata.controls.coords[idata.controls.dims[-1]].values]
    ad_c = cnames.index("ad_log") if "ad_log" in cnames else None
    enc = dict(index=False, encoding="utf-8-sig")

    # ---- 1 基础销量再拆解：在"去掉促销力度、达播、广告"的基础上，依次再去掉 大促变量 → 爆发日 → 季节 → 星期 ----
    if res["baseline_decomp_daily"] is None and ctrl is not None:
        try:
            grp = {"大促变量": [i for i, n in enumerate(cnames) if n == "event" or n.startswith("ev_")],
                   "爆发日": [i for i, n in enumerate(cnames) if n.startswith("pk_")],
                   "季节": [i for i, n in enumerate(cnames) if n.startswith("season_")],
                   "星期": [i for i, n in enumerate(cnames) if n.startswith("dow")]}
            nd = {}
            if tr is not None:
                nd["non_media_treatments"] = np.zeros_like(tr)
            if media is not None:
                nd["media"] = np.zeros_like(media)
            cc = ctrl.copy()
            if ad_c is not None:
                cc[..., ad_c] = 0.0

            requests = {0: DataTensors(**nd, controls=cc.copy())}
            for k in ["大促变量", "爆发日", "季节", "星期"]:
                if grp[k]:
                    cc = cc.copy()
                    # 大促、爆发日：置 0 = 没有这个节点；季节、星期：换成全期平均值 = 平均季节、平均星期
                    cc[..., grp[k]] = 0.0 if k in ("大促变量", "爆发日") else ctrl[..., grp[k]].mean(axis=(0, 1))
                requests[len(requests)] = DataTensors(**nd, controls=cc.copy())
            means = anchored_scenarios(mmm, cfg, U, requests)
            B = [means[i] for i in range(5)]
            in_ev = (ctrl[..., grp["大促变量"] + grp["爆发日"]].sum(axis=-1) > 0) if (grp["大促变量"] or grp["爆发日"]) \
                else np.zeros((G, T), bool)
            rows = []
            for g, name in enumerate(geos):
                rows.append(pd.DataFrame({"date": dates, "unit": name, "实际": U[g], "基础销量": B[0][g],
                                          "大促变量": B[0][g] - B[1][g], "爆发日": B[1][g] - B[2][g],
                                          "季节": B[2][g] - B[3][g], "星期": B[3][g] - B[4][g], "趋势水平": B[4][g],
                                          "in_event": in_ev[g].astype(int)}))
            res["baseline_decomp_daily"] = pd.concat(rows, ignore_index=True)
            res["baseline_decomp_daily"].to_csv(out / "baseline_decomp_daily.csv", **enc)
        except Exception as e:  # noqa: BLE001
            print(f"基础销量拆解失败（跳过）：{e!r}")

    # ---- 2 广告响应曲线：各单元的花费整体乘以一个倍数，相对"花费为 0"的增量件数 ----
    if res["ad_response"] is None and media is not None:
        try:
            spend = np.asarray(idata.media_spend, dtype=float) if idata.media_spend is not None else media
            spend_day = spend.reshape(G, -1, spend.shape[-1]).sum(axis=-1).mean(axis=1)   # (G,) 日均花费
            requests = {}
            for m in AD_MULTS:
                nd = {"media": media * m}
                if ad_c is not None:  # ad_mode="control"：ad_log = log(1 + 滞后花费 / 均值)，花费乘 m 等价于下式
                    c2 = ctrl.copy()
                    c2[..., ad_c] = np.log1p(m * np.expm1(ctrl[..., ad_c]))
                    nd["controls"] = c2
                requests[m] = DataTensors(**nd)
            Q = {m: q / T for m, q in anchored_scenarios(mmm, cfg, U, requests, aggregate_times=True).items()}
            rows = []
            for m in AD_MULTS:
                d = Q[m] - Q[0.0]
                for g, name in list(enumerate(geos)) + [(None, "全店")]:
                    v = d.sum(axis=1) if g is None else d[:, g]
                    rows.append(dict(unit=name, mult=m, spend_per_day=float(spend_day.sum() if g is None else spend_day[g]) * m,
                                     incr_units_per_day_mean=float(v.mean()), incr_units_per_day_p10=float(np.quantile(v, .1)),
                                     incr_units_per_day_p90=float(np.quantile(v, .9))))
            res["ad_response"] = pd.DataFrame(rows)
            res["ad_response"].to_csv(out / "ad_response.csv", **enc)
        except Exception as e:  # noqa: BLE001
            print(f"广告响应曲线失败（跳过）：{e!r}")

    # ---- 3 先验与后验 ----
    if res["prior_posterior"] is None:
        try:
            if "prior" not in mmm.inference_data.groups():
                mmm.sample_prior(500, seed=0)
            pri, post = mmm.inference_data.prior, mmm.inference_data.posterior
            tnames = [str(n) for n in idata.non_media_treatments.coords[idata.non_media_treatments.dims[-1]].values] \
                if idata.non_media_treatments is not None else []
            mnames = [str(n) for n in idata.media.coords[idata.media.dims[-1]].values] if idata.media is not None else []
            spec = [("gamma_n", "促销变量系数", tnames, lambda n: VAR_CN.get(n, n))]
            for prm, lab in (("contribution_m", "广告贡献占比（KPI 尺度）"), ("alpha_m", "广告滞后衰减率"),
                             ("ec_m", "广告半饱和点"), ("eta_m", "广告效果的单元差异")):
                spec.append((prm, "广告参数", mnames, lambda n, lab=lab: lab if len(mnames) == 1 else f"{lab} · {n}"))
            rows = []
            for prm, group, names_, label in spec:
                if prm not in pri or prm not in post:
                    continue
                a, b = np.asarray(pri[prm]), np.asarray(post[prm])
                a, b = a.reshape(-1, *a.shape[2:]), b.reshape(-1, *b.shape[2:])
                for i, n in enumerate(names_ if a.ndim > 1 else [None]):
                    for dist, v in (("先验", a[:, i] if a.ndim > 1 else a), ("后验", b[:, i] if b.ndim > 1 else b)):
                        q = np.quantile(v, [.05, .25, .5, .75, .95])
                        rows.append(dict(group=group, param=prm, label=label(n) if n is not None else prm, dist=dist,
                                         mean=float(v.mean()), sd=float(v.std()), p05=q[0], p25=q[1], p50=q[2], p75=q[3], p95=q[4]))
            res["prior_posterior"] = pd.DataFrame(rows)
            res["prior_posterior"].to_csv(out / "prior_posterior.csv", **enc)
        except Exception as e:  # noqa: BLE001
            print(f"先验后验对比失败（跳过）：{e!r}")
    return res


def _fig_baseline(bd: pd.DataFrame):
    """图：基础销量再拆成趋势水平、季节、星期、大促变量、爆发日（按周堆叠）。"""
    import plotly.graph_objects as go
    d = bd.groupby("date")[BASE_PARTS + ["实际"]].sum()
    w = d.resample("W").sum().reset_index()
    fig = go.Figure()
    for k in BASE_PARTS:
        fig.add_trace(go.Bar(x=w.date, y=w[k], name=k, marker_color=BASE_COLORS[k], marker_line=dict(color="#fff", width=0.5)))
    fig.add_trace(go.Scatter(x=w.date, y=w["实际"], name="实际", line=dict(color="#1F2933", width=1.5)))
    fig.update_layout(barmode="relative", yaxis_title="净件数 / 周", hovermode="x unified")
    return fig


def _tbl_baseline(bd: pd.DataFrame, dec: pd.DataFrame | None) -> pd.DataFrame:
    """各部分占实际件数的比例：全期 / 大促窗口内 / 其余日子。"""
    d = bd.copy()
    extra = []
    if dec is not None:
        extra = [k for k in ["促销力度", "达播", "广告"] if k in dec and dec[k].abs().sum() > 0]
        d = d.merge(dec[["date", "unit"] + extra], on=["date", "unit"], how="left")
    rows = []
    for lab, sel in (("全期", d["in_event"] >= 0), ("大促窗口内", d["in_event"] == 1), ("其余日子", d["in_event"] == 0)):
        x = d[sel]
        tot = x["实际"].sum()
        if not len(x) or tot <= 0:
            continue
        r = {"范围": lab, "天数": int(x["date"].nunique()), "实际件数": f"{tot:,.0f}"}
        for k in BASE_PARTS + extra:
            r[k] = f"{x[k].sum() / tot:.1%}"
        rows.append(r)
    return pd.DataFrame(rows)


def _fig_ad_response(ar: pd.DataFrame):
    """图：各单元的广告响应曲线，花费 0–2 倍对应的广告件数，可切换单元。"""
    import plotly.graph_objects as go
    order = ["全店"] + (ar[(ar.unit != "全店") & (ar.mult == 1.0)].sort_values("spend_per_day", ascending=False).unit.tolist())
    fig = go.Figure()
    for i, u in enumerate(order):
        d = ar[ar.unit == u].sort_values("mult")
        vis = i == 0
        cur = d[d.mult == 1.0]
        fig.add_trace(go.Scatter(x=d.spend_per_day, y=d.incr_units_per_day_p90, mode="lines", line=dict(width=0), showlegend=False,
                                 hoverinfo="skip", visible=vis))
        fig.add_trace(go.Scatter(x=d.spend_per_day, y=d.incr_units_per_day_p10, mode="lines", fill="tonexty",
                                 fillcolor="rgba(59,162,114,0.18)", line=dict(width=0), name="80% 区间", hoverinfo="skip", visible=vis))
        fig.add_trace(go.Scatter(x=d.spend_per_day, y=d.incr_units_per_day_mean, mode="lines+markers", name="广告带来的件数",
                                 line=dict(color="#3BA272", width=2), marker=dict(size=7), customdata=d.mult, visible=vis,
                                 hovertemplate="花费 %{x:,.0f} 元/天（当前的 %{customdata:.2f} 倍）<br>广告带来 %{y:,.1f} 件/天<extra></extra>"))
        fig.add_trace(go.Scatter(x=cur.spend_per_day, y=cur.incr_units_per_day_mean, mode="markers+text", name="当前花费",
                                 text=["当前"], textposition="top left", textfont=dict(color="#1F2933"),
                                 marker=dict(size=13, color="#1F2933", symbol="diamond", line=dict(color="#fff", width=2)),
                                 hoverinfo="skip", visible=vis))
    btn = []
    for i, u in enumerate(order):
        v = [False] * (4 * len(order))
        v[4 * i:4 * i + 4] = [True] * 4
        btn.append(dict(label=u, method="update", args=[{"visible": v}]))
    fig.update_layout(updatemenus=[dict(buttons=btn, x=0, xanchor="left", y=1.15, yanchor="top")],
                      xaxis_title="广告花费（元 / 天）", yaxis_title="广告带来的净件数 / 天", hovermode="closest")
    return fig


def _tbl_ad_response(ar: pd.DataFrame) -> pd.DataFrame:
    """当前花费下：平均每千元带来的件数，以及再加 25% 花费时每千元带来的件数（边际）。"""
    p = ar.pivot(index="unit", columns="mult", values="incr_units_per_day_mean")
    sp = ar[ar.mult == 1.0].set_index("unit")["spend_per_day"]
    t = pd.DataFrame({"日均花费（元）": sp, "广告带来件数 / 天": p[1.0]})
    t["平均：每千元件数"] = np.where(sp > 0, p[1.0] / sp * 1000, np.nan)
    t["边际：再加 25% 花费，每千元件数"] = np.where(sp > 0, (p[1.25] - p[1.0]) / (0.25 * sp) * 1000, np.nan)
    t["边际 ÷ 平均"] = t["边际：再加 25% 花费，每千元件数"] / t["平均：每千元件数"]
    t = t.sort_values("日均花费（元）", ascending=False).reset_index().rename(columns={"unit": "单元"})
    t["日均花费（元）"] = t["日均花费（元）"].map("{:,.0f}".format)
    return t.round(2)


def _fig_prior_post(pp: pd.DataFrame):
    """图：促销系数和广告参数的先验与后验箱线图，用来看结果是数据估出来的还是先验给的。"""
    import plotly.graph_objects as go
    from plotly.subplots import make_subplots
    labs = list(dict.fromkeys(pp["label"]))
    cols = 3
    rows = int(np.ceil(len(labs) / cols))
    fig = make_subplots(rows=rows, cols=cols, subplot_titles=labs, horizontal_spacing=0.08,
                        vertical_spacing=min(0.3, 0.42 / max(rows - 1, 1)))
    col = {"先验": "#9AA5B1", "后验": "#2F6FDE"}
    for i, lab in enumerate(labs):
        for dist in ("先验", "后验"):
            r = pp[(pp.label == lab) & (pp.dist == dist)]
            if not len(r):
                continue
            r = r.iloc[0]
            fig.add_trace(go.Box(y=[dist], orientation="h", q1=[r.p25], median=[r.p50], q3=[r.p75], lowerfence=[r.p05], upperfence=[r.p95],
                                 name=dist, legendgroup=dist, showlegend=i == 0, marker_color=col[dist], line=dict(width=2),
                                 fillcolor="rgba(47,111,222,0.25)" if dist == "后验" else "rgba(154,165,177,0.25)",
                                 hovertemplate=f"{dist}<br>中位数 {r.p50:.4f}<br>50% 区间 {r.p25:.4f} ~ {r.p75:.4f}<br>"
                                               f"90% 区间 {r.p05:.4f} ~ {r.p95:.4f}<extra></extra>"),
                          row=i // cols + 1, col=i % cols + 1)
    fig.update_annotations(font_size=12)
    fig.update_layout(height=150 * rows + 90, boxgap=0.35,
                      legend=dict(orientation="h", y=-0.06, yanchor="top", x=0.5, xanchor="center", traceorder="normal"))
    return fig


def _fig_depth_response(dr: pd.DataFrame):
    """图：各单元的力度响应曲线，力度倍数对应的增量件数和增量利润，可切换单元。"""
    import plotly.graph_objects as go
    from plotly.subplots import make_subplots
    order = dr[dr.mult == 1.0].sort_values("incr_units_mean", ascending=False).unit.tolist()
    fig = make_subplots(rows=1, cols=2, subplot_titles=["增量件数", "增量利润（元）"], horizontal_spacing=0.1)
    n = 0
    for i, u in enumerate(order):
        d = dr[dr.unit == u].sort_values("mult")
        vis = i == 0
        for c, key, color, fill in ((1, "incr_units", "#2F6FDE", "rgba(47,111,222,0.15)"), (2, "incr_profit", "#E07A2E", "rgba(224,122,46,0.15)")):
            fig.add_trace(go.Scatter(x=d.avg_depth, y=d[key + "_p90"], mode="lines", line=dict(width=0), showlegend=False,
                                     hoverinfo="skip", visible=vis), row=1, col=c)
            fig.add_trace(go.Scatter(x=d.avg_depth, y=d[key + "_p10"], mode="lines", fill="tonexty", fillcolor=fill, line=dict(width=0),
                                     showlegend=False, hoverinfo="skip", visible=vis), row=1, col=c)
            fig.add_trace(go.Scatter(x=d.avg_depth, y=d[key + "_mean"], mode="lines+markers", showlegend=False, visible=vis,
                                     line=dict(color=color, width=2), customdata=d.mult,
                                     marker=dict(size=np.where(d.mult == 1.0, 13, 8), color=np.where(d.mult > 1.0, "#fff", color),
                                                 symbol=np.where(d.mult == 1.0, "diamond", "circle"), line=dict(color=color, width=2)),
                                     hovertemplate="活动日平均超额力度 %{x:.1%}（历史的 %{customdata:.2f} 倍）<br>%{y:,.0f}<extra></extra>"),
                          row=1, col=c)
        n = 6
    btn = []
    for i, u in enumerate(order):
        v = [False] * (n * len(order))
        v[n * i:n * i + n] = [True] * n
        btn.append(dict(label=u, method="update", args=[{"visible": v}]))
    fig.add_hline(y=0, line_dash="dash", line_color="#9AA5B1")
    fig.update_xaxes(title_text="活动日平均超额力度（占零售价）", tickformat=".0%")
    fig.update_layout(updatemenus=[dict(buttons=btn, x=0, xanchor="left", y=1.22, yanchor="top")], hovermode="closest")
    return fig


def _tbl_depth_response(dr: pd.DataFrame) -> pd.DataFrame:
    """表：各单元历史力度下的增量与利润、盈利概率，以及利润最高的力度倍数。"""
    rows = []
    for u, d in dr.groupby("unit"):
        d = d.sort_values("mult")
        a = d[d.mult == 1.0].iloc[0]
        b = d.loc[d.incr_profit_mean.idxmax()]
        rows.append({"单元": u, "有超额力度的天数": int(a.promo_days), "历史平均力度": f"{a.hist_avg_depth:.1%}",
                     "历史力度下增量件数": round(a.incr_units_mean), "历史力度下增量利润": round(a.incr_profit_mean),
                     "利润为正的概率": f"{a.p_profit_positive:.0%}",
                     "利润最高的倍数": b.mult, "对应平均力度": f"{b.avg_depth:.1%}", "对应增量利润": round(b.incr_profit_mean)})
    return pd.DataFrame(rows).sort_values("历史力度下增量利润", ascending=False)


def _unit_skus(out: Path) -> pd.DataFrame | None:
    """建模单元 → 包含的 SKU（来自 sku_tiering.csv）。"""
    t = _read(out, "sku_tiering")
    if t is None:
        return None
    col = "unit_model" if "unit_model" in t else "unit"
    t = t[t[col].notna()]
    return (t.sort_values("paid_total", ascending=False).groupby(col)
            .agg(n_sku=("sku", "size"), paid=("paid_total", "sum"), skus=("sku", lambda s: "、".join(map(str, s))))
            .reset_index().rename(columns={col: "unit"}).sort_values("paid", ascending=False))


def _fig_fit(fit: pd.DataFrame, us: pd.DataFrame | None = None):
    """图：每日实际件数 vs 模型预测（含 80% 区间），可切换单元。"""
    import plotly.graph_objects as go
    units = ["全店"] + sorted(fit["unit"].unique(), key=lambda u: -fit.loc[fit.unit == u, "actual"].sum())
    nsku = dict(zip(us["unit"], us["n_sku"])) if us is not None else {}
    fig = go.Figure()
    for i, u in enumerate(units):
        d = fit if u == "全店" else fit[fit.unit == u]
        d = d.groupby("date")[["actual", "pred", "p10", "p90"]].sum().reset_index() if u == "全店" else d
        vis = i == 0
        fig.add_trace(go.Scatter(x=d.date, y=d.p90, mode="lines", line=dict(width=0), showlegend=False, hoverinfo="skip", visible=vis))
        fig.add_trace(go.Scatter(x=d.date, y=d.p10, mode="lines", fill="tonexty", fillcolor="rgba(47,111,222,0.15)", line=dict(width=0),
                                 name="80% 区间", hoverinfo="skip", visible=vis))
        fig.add_trace(go.Scatter(x=d.date, y=d.pred, name="模型预测", line=dict(color="#2F6FDE", width=1.5), visible=vis))
        fig.add_trace(go.Scatter(x=d.date, y=d.actual, name="实际", line=dict(color="#1F2933", width=1), visible=vis))
    btn = []
    for i, u in enumerate(units):
        v = [False] * (4 * len(units))
        v[4 * i:4 * i + 4] = [True] * 4
        btn.append(dict(label=f"{u}（{nsku[u]} 个 SKU）" if u in nsku else u, method="update", args=[{"visible": v}]))
    fig.update_layout(updatemenus=[dict(buttons=btn, x=0, xanchor="left", y=1.15, yanchor="top")],
                      yaxis_title="净件数 / 天", hovermode="x unified")
    return fig


def _fig_decomp(dec: pd.DataFrame):
    """图：每周销量拆成基础、促销力度、达播、广告。"""
    import plotly.graph_objects as go
    d = dec.groupby("date")[["基础销量", "促销力度", "达播", "广告", "实际"]].sum().reset_index()
    w = d.set_index("date").resample("W").sum().reset_index()
    fig = go.Figure()
    for k in ["基础销量", "广告", "促销力度", "达播"]:
        fig.add_trace(go.Bar(x=w.date, y=w[k], name=k, marker_color=COLORS[k]))
    fig.add_trace(go.Scatter(x=w.date, y=w["实际"], name="实际", line=dict(color="#1F2933", width=1.5)))
    fig.update_layout(barmode="relative", yaxis_title="净件数 / 周", hovermode="x unified")
    tot = d[["基础销量", "促销力度", "达播", "广告"]].sum()
    pie = go.Figure(go.Bar(x=tot.index, y=tot.values, marker_color=[COLORS[k] for k in tot.index],
                           text=[f"{v / tot.sum():.0%}" for v in tot.values], textposition="outside"))
    pie.update_layout(yaxis_title="净件数（全期合计）", showlegend=False)
    by_u = dec.groupby("unit")[["基础销量", "促销力度", "达播", "广告"]].sum()
    by_u = by_u.div(by_u.sum(1), axis=0).sort_values("促销力度")
    fu = go.Figure()
    for k in ["基础销量", "广告", "促销力度", "达播"]:
        fu.add_trace(go.Bar(y=by_u.index, x=by_u[k], name=k, orientation="h", marker_color=COLORS[k]))
    fu.update_layout(barmode="relative", xaxis_tickformat=".0%", height=max(400, 22 * len(by_u)))
    return fig, pie, fu


def _fig_top(act: pd.DataFrame, n=25):
    """图：增量最大的 n 个活动（横条 + 80% 区间）。"""
    import plotly.graph_objects as go
    s = act[~act.act_id.astype(str).str.startswith("ALL")].copy()
    s["label"] = s.act_name.astype(str) + "（" + s.start.astype(str).str[:10] + "）"
    figs = {}
    for metric, title in [("incr_units", "净增量件数"), ("incr_profit", "增量利润（元）")]:
        t = s.sort_values(f"{metric}_mean", ascending=False).head(n).iloc[::-1]
        fig = go.Figure(go.Bar(
            y=t.label, x=t[f"{metric}_mean"], orientation="h",
            marker_color=[("#E07A2E" if k == "live" else "#2F6FDE") for k in t.kind],
            error_x=dict(type="data", symmetric=False, array=t[f"{metric}_p90"] - t[f"{metric}_mean"],
                         arrayminus=t[f"{metric}_mean"] - t[f"{metric}_p10"], color="#52606D", thickness=1),
            customdata=np.c_[t.kind.map(KIND_CN), t.p_profit_positive],
            hovertemplate="%{y}<br>" + title + " %{x:,.0f}<br>%{customdata[0]} · 利润为正概率 %{customdata[1]:.0%}<extra></extra>"))
        fig.update_layout(xaxis_title=title, height=max(450, 22 * len(t)), margin=dict(l=10))
        figs[metric] = fig
    return figs


def _fig_waterfall(act: pd.DataFrame):
    """图：增量利润瀑布，量的贡献 → 各项漏损 → 增量利润。"""
    import plotly.graph_objects as go
    rows = act[act.act_id.isin(["ALL_CALENDAR", "ALL_LIVE", "ALL_EXECUTED"])]
    figs = []
    for _, r in rows.iterrows():
        ys = [r.volume_contrib, -r.price_giveaway_leak, -r.gift_leak, -r.extra_commission, -r.fixed_cost]
        total = float(np.nansum(ys))
        fig = go.Figure(go.Waterfall(
            x=["量的贡献", "价格让利漏损", "赠品漏损", "额外佣金", "固定投入", "增量利润"],
            measure=["relative", "relative", "relative", "relative", "relative", "total"],
            y=ys + [0], text=[_fmt(v) for v in ys + [total]], textposition="outside",
            increasing=dict(marker_color="#3BA272"), decreasing=dict(marker_color="#D64545"),
            totals=dict(marker_color="#2F6FDE" if total >= 0 else "#B83232"),
            hovertemplate="%{x}<br>%{text} 元<extra></extra>"))
        fig.update_layout(title=dict(text=str(r.act_name), x=0), yaxis_title="元", showlegend=False, height=380)
        figs.append(fig)
    return figs


def _fig_types(bt: pd.DataFrame):
    """图：按活动类型汇总的增量件数和增量利润。"""
    import plotly.graph_objects as go
    from plotly.subplots import make_subplots
    b = bt.sort_values("incr_profit")
    fig = make_subplots(rows=1, cols=2, shared_yaxes=True, subplot_titles=("净增量件数", "增量利润（元）"))
    fig.add_trace(go.Bar(y=b.type, x=b.incr_units, orientation="h", marker_color="#2F6FDE", name="件数",
                         text=b.n.astype(str) + " 个", textposition="auto"), 1, 1)
    fig.add_trace(go.Bar(y=b.type, x=b.incr_profit, orientation="h", name="利润",
                         marker_color=["#3BA272" if v >= 0 else "#D64545" for v in b.incr_profit]), 1, 2)
    fig.update_layout(showlegend=False, height=max(380, 30 * len(b)))
    return fig


def _fig_scatter(act: pd.DataFrame):
    """图：每个活动的增量件数 vs 增量利润散点，右下角是卖得多但不赚钱的活动。"""
    import plotly.express as px
    s = act[~act.act_id.astype(str).str.startswith("ALL")].copy()
    s["类型"] = s.kind.map(KIND_CN)
    s["活动期实际件数"] = s.actual_units_in_window.clip(lower=1)
    fig = px.scatter(s, x="incr_units_mean", y="incr_profit_mean", color="类型", size="活动期实际件数", size_max=40,
                     hover_name="act_name", hover_data={"start": True, "p_profit_positive": ":.0%", "活动期实际件数": ":,.0f"},
                     color_discrete_map={"排期活动": "#2F6FDE", "达播": "#E07A2E"},
                     labels={"incr_units_mean": "净增量件数", "incr_profit_mean": "增量利润（元）"})
    fig.add_hline(y=0, line_dash="dash", line_color="#9AA5B1")
    return fig


def _fig_timeline(act: pd.DataFrame):
    """图：排期活动时间线，颜色表示日均增量。"""
    import plotly.express as px
    s = act[act.kind == "calendar"].copy()
    if s.empty:
        return None
    s["start_d"], s["end_d"] = pd.to_datetime(s.start), pd.to_datetime(s.end) + pd.Timedelta(days=1)
    s["日均增量件数"] = s.incr_units_mean / s.days.clip(lower=1)
    s = s.sort_values("start_d")
    fig = px.timeline(s, x_start="start_d", x_end="end_d", y="act_name", color="日均增量件数",
                      color_continuous_scale="Blues", hover_data={"incr_units_mean": ":,.0f", "incr_profit_mean": ":,.0f"})
    fig.update_yaxes(autorange="reversed", title=None)
    fig.update_layout(height=max(450, 16 * len(s)))
    return fig


def _fig_sku(sku: pd.DataFrame, n=25):
    """图：全部活动合计的单品增量排行。"""
    import plotly.graph_objects as go
    t = sku.groupby("sku")[["incr_units_mean", "incr_profit_mean"]].sum().sort_values("incr_units_mean").tail(n)
    fig = go.Figure(go.Bar(y=t.index, x=t.incr_units_mean, orientation="h", marker_color="#2F6FDE",
                           customdata=t.incr_profit_mean, hovertemplate="%{y}<br>净增量 %{x:,.0f} 件<br>增量利润 %{customdata:,.0f} 元<extra></extra>"))
    fig.update_layout(xaxis_title="全部活动合计的净增量件数", height=max(400, 22 * len(t)))
    return fig


def _fig_plans(ps: pd.DataFrame):
    """图：待审批方案的增量利润和 80% 区间。"""
    import plotly.graph_objects as go
    d = ps.iloc[::-1]
    lab = [f"{i} {str(n)[:28]}" for i, n in zip(d["plan_id"], d["plan_name"])]
    col = ["#3BA272" if v > 0 else "#D64545" for v in d["incr_profit_mean"]]
    fig = go.Figure(go.Bar(y=lab, x=d["incr_profit_mean"], orientation="h", marker_color=col,
                           error_x=dict(type="data", symmetric=False, array=d["incr_profit_p90"] - d["incr_profit_mean"],
                                        arrayminus=d["incr_profit_mean"] - d["incr_profit_p10"], color="#52606D"),
                           customdata=np.c_[d["incr_units_mean"], d["p_profit_positive"]],
                           hovertemplate="%{y}<br>增量利润 %{x:,.0f}<br>增量件数 %{customdata[0]:,.0f}<br>利润为正 %{customdata[1]:.0%}<extra></extra>"))
    fig.add_vline(x=0, line_color="#9AA5B1")
    fig.update_layout(xaxis_title="增量利润（元，误差线为 80% 区间）", margin=dict(l=260))
    return fig


def _fig_scan(ds: pd.DataFrame, names: dict | None = None):
    """图：力度扫描曲线，每个方案一张；空心点表示超出历史范围。"""
    import plotly.graph_objects as go
    figs = []
    names = names or {}
    for pid, d in ds.groupby("plan_id"):
        d = d.sort_values("value")
        xlab = "极限到手价 / RSP" if (d.get("scan", pd.Series(["x"])).iloc[0] == "peak_price_ratio") else "超额直降"
        fig = go.Figure()
        fig.add_trace(go.Scatter(x=d.value, y=d.incr_profit_p90, mode="lines", line=dict(width=0), showlegend=False, hoverinfo="skip"))
        fig.add_trace(go.Scatter(x=d.value, y=d.incr_profit_p10, mode="lines", fill="tonexty", fillcolor="rgba(47,111,222,0.15)",
                                 line=dict(width=0), name="80% 区间", hoverinfo="skip"))
        ext = d.extrapolated.astype(str).str.lower().eq("true")
        fig.add_trace(go.Scatter(x=d.value, y=d.incr_profit_mean, mode="lines+markers", name="增量利润",
                                 line=dict(color="#2F6FDE"), marker=dict(symbol=np.where(ext, "circle-open", "circle"), size=8),
                                 customdata=np.c_[d.incr_units_mean, d.p_profit_positive],
                                 hovertemplate="%{x:.0%}<br>增量利润 %{y:,.0f}<br>增量件数 %{customdata[0]:,.0f}<br>利润为正 %{customdata[1]:.0%}<extra></extra>"))
        fig.add_hline(y=0, line_dash="dash", line_color="#9AA5B1")
        fig.update_layout(title=dict(text=f"{pid} {str(names.get(str(pid), ''))[:30]}", x=0, font=dict(size=13)), xaxis_title=xlab,
                          xaxis_tickformat=".0%", yaxis_title="增量利润（元）", showlegend=False, margin=dict(r=20))
        if xlab.startswith("极限"):
            fig.update_xaxes(autorange="reversed")
        figs.append(fig)
    return figs


def _fig_rhat(rh: pd.DataFrame):
    """图：各参数的 R-hat，超过 1.1 标红。"""
    import plotly.graph_objects as go
    r = rh.dropna(subset=["rhat_max"]).sort_values("rhat_max")
    fig = go.Figure(go.Bar(y=r.param, x=r.rhat_max, orientation="h",
                           marker_color=["#D64545" if v > 1.1 else "#3BA272" for v in r.rhat_max]))
    fig.add_vline(x=1.1, line_dash="dash", line_color="#52606D", annotation_text="1.1")
    fig.update_layout(xaxis_type="log", xaxis_title="R-hat 最大值（对数轴，< 1.1 为收敛）", height=max(350, 24 * len(r)))
    return fig


def _fig_coef(nm: pd.DataFrame, pc: pd.DataFrame | None):
    """图：促销系数在 Meridian 和两种面板回归里的估计对照。"""
    import plotly.graph_objects as go
    from plotly.subplots import make_subplots
    cols = 1 + (0 if pc is None else pc.spec.nunique())
    titles = ["Meridian（标准化尺度）"] + ([] if pc is None else [f"面板回归 {s}" for s in pc.spec.unique()])
    fig = make_subplots(rows=1, cols=cols, shared_yaxes=True, subplot_titles=titles)
    lab = [VAR_CN.get(v, v) for v in nm.variable]

    def add(df, c):
        colr = ["#D64545" if hi < 0 else "#3BA272" if lo > 0 else "#9AA5B1" for lo, hi in zip(df.p05, df.p95)]
        fig.add_trace(go.Scatter(x=df["mean"] if "mean" in df else df.coef, y=[VAR_CN.get(v, v) for v in df.variable], mode="markers",
                                 marker=dict(color=colr, size=9),
                                 error_x=dict(type="data", symmetric=False,
                                              array=df.p95 - (df["mean"] if "mean" in df else df.coef),
                                              arrayminus=(df["mean"] if "mean" in df else df.coef) - df.p05)), 1, c)
        fig.add_vline(x=0, line_dash="dash", line_color="#9AA5B1", row=1, col=c)
    add(nm, 1)
    if pc is not None:
        for i, s in enumerate(pc.spec.unique(), start=2):
            d = pc[pc.spec == s].set_index("variable").reindex(nm.variable).reset_index()
            add(d, i)
    fig.update_layout(showlegend=False, height=max(380, 40 * len(lab)))
    return fig


def _fig_backtest(bd: pd.DataFrame, ba: pd.DataFrame | None):
    """图：回测期每日实际 vs 预测，以及活动窗口误差与朴素预测的对比。"""
    import plotly.graph_objects as go
    from plotly.subplots import make_subplots
    folds = list(bd.cutoff.unique())
    fig = make_subplots(rows=len(folds), cols=1, subplot_titles=[f"训练截至 {c}" for c in folds], vertical_spacing=0.08)
    for i, c in enumerate(folds, start=1):
        d = bd[bd.cutoff == c]
        fig.add_trace(go.Scatter(x=d.date, y=d.pred_p90, mode="lines", line=dict(width=0), showlegend=False, hoverinfo="skip"), i, 1)
        fig.add_trace(go.Scatter(x=d.date, y=d.pred_p10, mode="lines", fill="tonexty", fillcolor="rgba(47,111,222,0.15)", line=dict(width=0),
                                 name="80% 区间", showlegend=i == 1), i, 1)
        fig.add_trace(go.Scatter(x=d.date, y=d.pred_mean, name="模型预测", line=dict(color="#2F6FDE"), showlegend=i == 1), i, 1)
        fig.add_trace(go.Scatter(x=d.date, y=d.naive, name="朴素预测", line=dict(color="#9AA5B1", dash="dot"), showlegend=i == 1), i, 1)
        fig.add_trace(go.Scatter(x=d.date, y=d.actual, name="实际", line=dict(color="#1F2933"), showlegend=i == 1), i, 1)
    fig.update_layout(height=300 * len(folds), hovermode="x unified")
    fa = None
    if ba is not None and len(ba):
        a = ba.copy()
        a["label"] = a.act_name.astype(str) + "（" + a.cutoff.astype(str) + "）"
        a = a.sort_values("err_pct")
        fa = go.Figure()
        fa.add_trace(go.Bar(y=a.label, x=a.err_pct, orientation="h", name="模型", marker_color="#2F6FDE"))
        fa.add_trace(go.Bar(y=a.label, x=a.naive_err_pct, orientation="h", name="朴素预测", marker_color="#C9CED6"))
        fa.update_layout(barmode="group", xaxis_tickformat=".0%", xaxis_title="活动窗口总件数误差（预测 / 实际 − 1）",
                         height=max(380, 34 * len(a)))
    return fig, fa


def _fig_channel(ch: pd.DataFrame):
    """图：各渠道净件数（按月）。"""
    import plotly.express as px
    m = ch.groupby(["month", "channel"])["units"].sum().reset_index()
    fig = px.bar(m, x="month", y="units", color="channel", labels={"units": "净件数", "month": "月份", "channel": "渠道"},
                 color_discrete_map={"货架": "#9AA5B1", "自播": "#3BA272", "李佳琦": "#E07A2E", "二梯队达播": "#F2B880"})
    return fig


def _fig_refund(rr: pd.DataFrame):
    """图：净件数与退款率（按月）。"""
    import plotly.graph_objects as go
    from plotly.subplots import make_subplots
    fig = make_subplots(specs=[[{"secondary_y": True}]])
    fig.add_trace(go.Bar(x=rr.month, y=rr.net, name="净件数", marker_color="#9AA5B1"), secondary_y=False)
    fig.add_trace(go.Scatter(x=rr.month, y=rr.refund_rate, name="退款率", line=dict(color="#D64545")), secondary_y=True)
    fig.update_yaxes(tickformat=".0%", secondary_y=True)
    return fig


# ---------------------------------------------------------------- HTML
CSS = """
body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;margin:0;background:#F7F8FA;color:#1F2933}
.wrap{max-width:1180px;margin:0 auto;padding:24px 16px 64px}
h1{font-size:26px;margin:4px 0 4px}h2{font-size:20px;margin:40px 0 6px;padding-top:8px;border-top:1px solid #E4E7EB}
h3{font-size:16px;margin:22px 0 4px}.note{color:#52606D;font-size:13px;line-height:1.6;margin:2px 0 8px;max-width:72ch}
.meta{color:#7B8794;font-size:13px}.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px;margin:16px 0}
.tile{background:#fff;border:1px solid #E4E7EB;border-radius:8px;padding:12px 14px}.tile b{display:block;font-size:22px;margin-top:4px;font-variant-numeric:tabular-nums}
.tile span{color:#52606D;font-size:12px}.bad{color:#D64545}.ok{color:#2F855A}
.card{background:#fff;border:1px solid #E4E7EB;border-radius:8px;padding:8px 8px 4px;margin:8px 0}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(460px,1fr));gap:12px}
table{border-collapse:collapse;font-size:13px;width:100%}td,th{border-bottom:1px solid #E4E7EB;padding:5px 8px;text-align:left;vertical-align:top}
tr.warn td{background:#FFF5F5}.toc a{margin-right:14px;font-size:14px;color:#2F6FDE;text-decoration:none}
"""


class Doc:
    """拼 HTML 的小工具：依次追加文字段落和 Plotly 图，第一张图负责带上 Plotly 脚本。"""
    def __init__(self, cdn: bool):
        """cdn=True 时从网络加载 Plotly，否则内嵌进文件（离线可打开，文件较大）。"""
        self.parts, self.n, self.cdn = [], 0, cdn

    def add(self, s: str):
        """追加一段 HTML。"""
        self.parts.append(s)

    def fig(self, f, h=None):
        """追加一张图；图为 None 时跳过。"""
        if f is None:
            return
        f.update_layout(template="plotly_white", margin=dict(l=10, r=10, t=40, b=10), font=dict(size=12),
                        **({"height": h} if h else {}))
        inc = ("cdn" if self.cdn else True) if self.n == 0 else False
        self.parts.append('<div class="card">' + f.to_html(full_html=False, include_plotlyjs=inc,
                                                           config={"displaylogo": False, "responsive": True}) + "</div>")
        self.n += 1


def _fmt(v, unit=""):
    """把数字写成中文习惯的量级：亿、万，其余带千分位。"""
    if v is None or (isinstance(v, float) and not np.isfinite(v)):
        return "—"
    a = abs(v)
    s = f"{v / 1e8:,.2f} 亿" if a >= 1e8 else f"{v / 1e4:,.1f} 万" if a >= 1e4 else f"{v:,.0f}"
    return s + unit


def build(out: Path, cfg: Config, backtest: Path | None = None, cdn: bool = False, *,
          mmm=None, formal_backtest: Path | None = None) -> Path:
    """读取结果目录里的各张表，生成 report.html（八个部分：拟合、分解、活动、单品、方案、诊断、回测、数据）。"""
    act = _read(out, "activity_incremental")
    if act is None:
        raise FileNotFoundError(f"{out} 下没有 activity_incremental.csv")
    info = json.loads((out / "run_info.json").read_text(encoding="utf-8")) if (out / "run_info.json").exists() else {}
    rh, acc = _read(out, "rhat_summary"), _read(out, "predictive_accuracy")
    fit, dec = model_tables(out, cfg, mmm)
    D = Doc(cdn)
    D.add(f"<!doctype html><html lang='zh-CN'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>"
          f"<title>活动增量结果报告</title><style>{CSS}</style></head><body><div class='wrap'>")
    D.add("<h1>活动增量结果报告</h1>")
    D.add(f"<div class='meta'>结果目录：{html.escape(str(out.resolve()))} · 单元 {len(info.get('units', []))} 个 · "
          f"变量 {html.escape('、'.join(info.get('treatments', [])))} · 用时 {info.get('seconds', '—')} 秒</div>")
    toc = [("fit", "模型拟合"), ("decomp", "销量分解"), ("acts", "活动"), ("sku", "单品"), ("scan", "方案"),
           ("diag", "诊断"), ("bt", "回测"), ("data", "数据")]
    D.add("<p class='toc'>" + "".join(f"<a href='#{a}'>{b}</a>" for a, b in toc) + "</p>")

    # 概览
    g = act.set_index("act_id")
    rmax = float(rh.rhat_max.max()) if rh is not None and rh.rhat_max.notna().any() else np.nan
    conv = "未收敛" if (np.isfinite(rmax) and rmax > 1.1) else "已收敛" if np.isfinite(rmax) else "—"
    r2 = acc[(acc.metric == "R_Squared") & (acc.geo_granularity == "national")]["value"] if acc is not None else pd.Series(dtype=float)
    tiles = []
    for k, lab in [("ALL_EXECUTED", "全部活动"), ("ALL_CALENDAR", "排期活动"), ("ALL_LIVE", "达播")]:
        if k in g.index:
            r = g.loc[k]
            share = r.incr_units_mean / r.actual_units_in_window if r.actual_units_in_window else np.nan
            tiles.append(f"<div class='tile'><span>{lab} · 净增量件数</span><b>{_fmt(r.incr_units_mean, ' 件')}</b>"
                         f"<span>占活动期销量 {share:.0%} · 增量利润 {_fmt(r.incr_profit_mean, ' 元')}</span></div>")
    tiles.append(f"<div class='tile'><span>收敛（R-hat 最大值）</span><b class='{'bad' if conv == '未收敛' else 'ok'}'>{conv}</b>"
                 f"<span>R-hat {rmax:,.2f}（应 &lt; 1.1）</span></div>")
    if len(r2):
        tiles.append(f"<div class='tile'><span>拟合 R²（全店）</span><b>{float(r2.iloc[0]):.2f}</b><span>每日净件数</span></div>")
    D.add("<div class='tiles'>" + "".join(tiles) + "</div>")
    st = info.get("settings")
    if st:
        lab = {"ad_mode": "广告方式", "use_cross": "交叉项", "knots_per_year": "趋势节点/年",
               "season_fourier_order": "季节阶数", "season_geo_sd": "季节单元差异", "sparse_unit_action": "稀疏单元",
               "eta_m_sd": "广告单元差异", "mcmc": "链数,adapt,burnin,keep", "seed": "种子"}
        D.add("<p class='note'>模型设定 " + html.escape(str(info.get("spec", ""))) + "：" +
              "；".join(f"{v} {html.escape(str(st[k]))}" for k, v in lab.items() if k in st) + "</p>")
    if conv == "未收敛":
        D.add("<p class='note bad'>模型未收敛：下面的增量和利润只能作为参考，不能直接用于决策。</p>")

    # 1 拟合
    D.add("<h2 id='fit'>1 模型拟合</h2><p class='note'>黑线是实际净件数，蓝线是模型预测，浅蓝带是 80% 预测区间。左上角下拉框可以切换到单个单元。"
          "模型按「建模单元」拟合：头部大单品一个单元（包含它的各个规格、套装 SKU），长尾按系列合并；"
          "单个 SKU 的成交太稀疏，单独拟合噪声很大。单品（SKU）层面的增量由单元结果按成交占比分摊，见第 4 部分；"
          "单元包含哪些 SKU 见第 8 部分。</p>")
    us = _unit_skus(out)
    if fit is not None:
        D.fig(_fig_fit(fit, us), 420)
    else:
        D.add("<p class='note'>没有 mmm.pkl，跳过。</p>")

    # 2 分解
    D.add("<h2 id='decomp'>2 销量分解</h2><p class='note'>把每天的净件数拆成：基础销量（没有促销力度、达播和广告时的销量，含季节、趋势、大促流量）、"
          "促销力度、达播、广告。做法是去掉某一组变量看销量少多少；因为各组是乘法关系，用 Shapley 值分摊交互（每组在其他组去掉或保留的各种组合下的平均边际贡献），各部分之和恰好等于实际。"
          "这里的促销力度是全期所有超额折扣的合计，和逐活动的增量口径不同（逐活动只去掉单个活动）。</p>")
    if dec is not None:
        f1, f2, f3 = _fig_decomp(dec)
        D.fig(f1, 420)
        D.add("<div class='grid2'>")
        D.fig(f2, 360)
        D.fig(f3)
        D.add("</div>")
    ex = {}
    try:
        ex = extra_tables(out, cfg, mmm)
    except Exception as e:  # noqa: BLE001
        print(f"附加图表计算失败（跳过）：{e!r}")
    bd = ex.get("baseline_decomp_daily")
    if bd is not None and len(bd):
        bd["date"] = pd.to_datetime(bd["date"])
        D.add("<h3>基础销量再拆解</h3><p class='note'>上图的「基础销量」里还包含模型归给平台和时间的部分，这里把它再拆开："
              "大促变量（双11、618 等窗口的整体抬升）、爆发日（单日虚拟变量）、季节、星期，剩下的是趋势水平。"
              "做法是在去掉促销力度和广告之后，依次再去掉这几组变量（大促、爆发日置 0；季节、星期换成全期平均），五部分之和等于基础销量。"
              "季节和星期是相对全期平均的偏离，可以为负。<b>大促变量和爆发日占得越多，留给自家促销力度解释的就越少</b>——"
              "下表「大促窗口内」一行是判断促销增量是否偏保守的直接依据。</p>")
        D.fig(_fig_baseline(bd), 420)
        dec2 = dec.assign(date=pd.to_datetime(dec["date"])) if dec is not None else None
        D.add("<div class='card'><p class='note'>各部分占实际净件数的比例（一行合计 100%）</p>"
              + _tbl_baseline(bd, dec2).to_html(index=False, border=0, escape=True) + "</div>")
    ar = ex.get("ad_response")
    if ar is not None and len(ar):
        D.add("<h3>广告响应曲线</h3><p class='note'>把各单元每天的广告花费整体乘以一个倍数（0 到 2 倍），看广告带来的净件数怎么变；"
              "菱形是当前花费。曲线越平，说明越接近饱和，加投的效果越小。左上角下拉框切换单元。"
              "0 倍（广告全停）和 2 倍都超出了历史范围，两端只能看形状；当前花费附近的斜率比较可信。"
              "下表的「边际 ÷ 平均」小于 1 表示已经在递减区间，越小越饱和。</p>")
        D.fig(_fig_ad_response(ar), 420)
        D.add("<div class='card'>" + _tbl_ad_response(ar).to_html(index=False, border=0, escape=True, na_rep="—") + "</div>")

    # 3 活动
    D.add("<h2 id='acts'>3 活动</h2>")
    D.add("<h3>增量利润分解（合计）</h3><p class='note'>量的贡献减去四项成本等于增量利润。价格让利和赠品漏损是本来就会买的人也拿到的优惠；"
          "额外佣金是他们走达人渠道多付的佣金。</p><div class='grid2'>")
    for f in _fig_waterfall(act):
        D.fig(f)
    D.add("</div>")
    tops = _fig_top(act)
    D.add("<h3>增量最大的活动</h3><p class='note'>横线是 80% 区间；蓝色是排期活动，橙色是达播。活动之间有重叠，不能直接相加。</p>")
    D.fig(tops["incr_units"])
    D.add("<h3>增量利润最高的活动</h3>")
    D.fig(tops["incr_profit"])
    bt = _read(out, "activity_by_type")
    if bt is not None:
        D.add("<h3>按活动类型汇总</h3><p class='note'>条上的数字是活动个数。同一类型内的活动可能重叠，合计偏大。</p>")
        D.fig(_fig_types(bt))
    D.add("<h3>增量件数 vs 增量利润</h3><p class='note'>每个点是一个活动，大小是活动期实际件数。右下角（件数多、利润为负）是"
          "卖得多但不赚钱的活动。</p>")
    D.fig(_fig_scatter(act), 480)
    D.add("<h3>排期活动时间线</h3><p class='note'>颜色越深，活动期内日均增量越大。</p>")
    D.fig(_fig_timeline(act))

    # 4 单品
    sku = _read(out, "sku_incremental_all")
    D.add("<h2 id='sku'>4 单品</h2><p class='note'>全部活动合计带来的净增量，按单品分摊（长尾单品为近似）。</p>")
    if sku is not None and len(sku):
        D.fig(_fig_sku(sku))

    # 5 方案
    ds, ps, pw = _read(out, "depth_scan"), _read(out, "pending_plan_sim"), _read(out, "pending_plan_extrapolation")
    D.add("<h2 id='scan'>5 方案</h2>")
    dr = _read(out, "depth_response")
    if dr is not None and len(dr):
        D.add("<h3>各单元的力度响应曲线</h3><p class='note'>把一个单元所有有超额力度的日子的力度（直降 + 叠券）整体乘以一个倍数，"
              "与「这些日子都回到常态日水平」相比的增量件数和增量利润；浅色带是 80% 区间。横轴是有超额力度的日子里的平均力度，"
              "菱形是历史实际（1 倍），空心点（&gt; 1 倍）超出历史范围、属于外推。利润曲线的最高点就是这个单元大致合适的力度水平；"
              "曲线全程在 0 以下 = 这个单元的超额折扣整体不赚钱。不含活动固定投入；左上角下拉框切换单元。</p>")
        D.fig(_fig_depth_response(dr), 400)
        D.add("<div class='card'>" + _tbl_depth_response(dr).to_html(index=False, border=0, escape=True) + "</div>")
    else:
        D.add("<p class='note'>没有力度响应曲线（depth_response.csv）。重新运行 run_pipeline，或对旧结果目录运行一次 "
              "python -m promo.simulate.scenario 即可补算。</p>")
    if ps is not None and len(ps) and "incr_profit_mean" in ps:
        ps = ps.dropna(subset=["incr_profit_mean"])
        D.add("<p class='note'>每个方案放到一个可比的历史窗口里：窗口内覆盖的单元按方案力度，与“保持常态日水平”比较。"
              "增量件数和利润已包含活动前后的观望/透支、同品类挤占。区间为 80%。</p>")
        D.fig(_fig_plans(ps), 120 + 60 * len(ps))
        cols = {"plan_id": "方案", "plan_name": "名称", "scope": "范围", "start": "窗口开始", "end": "窗口结束",
                "n_units": "单元数", "implied_std_price_ratio": "规范到手价/RSP", "implied_peak_price_ratio": "极限到手价/RSP",
                "incr_units_mean": "增量件数", "incr_profit_mean": "增量利润", "incr_profit_p10": "利润 P10",
                "incr_profit_p90": "利润 P90", "p_profit_positive": "利润为正概率", "price_giveaway_leak": "价格让利",
                "fixed_cost": "固定投入"}
        t = ps[[c for c in cols if c in ps]].rename(columns=cols)
        for c in ["规范到手价/RSP", "极限到手价/RSP", "利润为正概率"]:
            if c in t:
                t[c] = t[c].map(lambda v: "" if pd.isna(v) else f"{v:.0%}")
        for c in ["增量件数", "增量利润", "利润 P10", "利润 P90", "价格让利", "固定投入"]:
            if c in t:
                t[c] = t[c].map(lambda v: "" if pd.isna(v) else f"{v:,.0f}")
        D.add("<div class='card'>" + t.to_html(index=False, border=0, escape=True) + "</div>")
        if pw is not None and len(pw):
            D.add("<p class='note bad'>力度超出或接近历史范围（结论可信度低）：" + "；".join(
                f"{r.plan_id} {r.unit} {r.variable} {r.plan:.3f}（历史最大 {r.hist_max:.3f}，{r.level}）" for r in pw.itertuples()) + "</p>")
    if ds is not None and len(ds):
        names = dict(zip(ps["plan_id"].astype(str), ps["plan_name"])) if ps is not None and "plan_name" in ps else {}
        D.add("<h3>力度扫描</h3><p class='note'>固定规范到手价，逐步压低极限到手价（多叠玩法券），看增量利润怎么变；"
              "曲线最高点附近就是这个窗口里利润最好的力度。空心点超出了历史上出现过的力度，可信度低。</p>")
        D.add("<div class='grid2'>")
        for f in _fig_scan(ds, names):
            D.fig(f)
        D.add("</div>")
    if (ps is None or not len(ps)) and (ds is None or not len(ds)):
        D.add("<p class='note'>这次运行没有待审批方案。用 python -m promo.simulate.scenario --out 结果目录 --plans 方案表.csv 补算。</p>")

    # 6 诊断
    D.add("<h2 id='diag'>6 诊断</h2>")
    if rh is not None:
        D.add("<h3>收敛：R-hat</h3><p class='note'>红色参数没有收敛（&gt; 1.1）。广告参数、趋势、单元截距不收敛时，增量的绝对值不可信。</p>")
        D.fig(_fig_rhat(rh))
    nm, pc = _read(out, "nonmedia_coef"), _read(out, "panel_fe_coef")
    if nm is not None:
        D.add("<h3>变量系数：Meridian 与面板回归对照</h3><p class='note'>绿色显著为正，红色显著为负，灰色区间跨 0。"
              "面板回归 B 用日期固定效应（只比较同一天里不同单品），最不受大促共线影响；三者方向一致才可信。"
              "预期符号：降幅、叠券、达播为正，观望、回落、蚕食为负。</p>")
        D.fig(_fig_coef(nm, pc))
        if "post_sd_over_prior" in nm:
            D.add("<h3>系数由数据决定的程度</h3><p class='note'>后验 sd ÷ 先验 sd：越小 = 系数主要由数据决定；接近 1 = 数据几乎没提供信息，"
                  "结果基本就是先验。geo_sd 是系数在单元之间的差异，接近 0 = 各单元弹性基本相同。</p>")
            t = nm[["variable", "mean", "p05", "p95", "prior_sd", "post_sd", "post_sd_over_prior", "geo_sd"]].round(4)
            D.add("<div class='card'>" + t.to_html(index=False, border=0, escape=True) + "</div>")
    pp = ex.get("prior_posterior")
    if pp is not None and len(pp):
        D.add("<h3>先验与后验分布</h3><p class='note'>灰色是建模前的设定（先验），蓝色是看过数据后的结果（后验）；盒子是 50% 区间，须线是 90% 区间。"
              "蓝色比灰色窄很多、位置也移开 = 这个参数主要由数据决定；两者几乎重合 = 数据没提供信息，结果就是先验本身"
              "（广告贡献占比通常属于这一类，所以要对它做敏感性）。</p>")
        D.fig(_fig_prior_post(pp))
    mr, vif = _read(out, "model_review"), _read(out, "eda_vif")
    if mr is not None and "status" in mr:
        D.add("<h3>Meridian 模型质量检查</h3><p class='note'>Meridian 自带的建模后检查（meridian.analysis.review）："
              "收敛、基础销量是否为负、后验预测 p 值、拟合优度。FAIL / REVIEW 的行需要处理后再用结果。</p>")
        D.add("<div class='card'>" + mr.to_html(index=False, border=0, escape=True) + "</div>")
    if vif is not None and "vif_overall" in vif:
        D.add("<h3>共线性：VIF</h3><p class='note'>Meridian 自带的建模前检查（meridian.model.eda）。VIF 高 = 该变量能被其他变量线性表示，"
              "系数估不准；一般 &gt; 10 需要留意（例如广告与活动同步加码、力度与大促重合）。vif_unit_max 是单个单元内最高的 VIF。</p>")
        D.add("<div class='card'>" + vif.round(2).to_html(index=False, border=0, escape=True) + "</div>")

    # 7 回测
    D.add("<h2 id='bt'>7 回测</h2>")
    if formal_backtest is not None:
        from promo.analysis.validation_report import add_backtest_section
        add_backtest_section(D, formal_backtest)
    elif backtest is not None and (backtest / "backtest_daily.csv").exists():
        bs = pd.read_csv(backtest / "backtest_summary.csv")
        cols = [c for c in ["cutoff", "test_start", "test_end", "mape_daily_total", "naive_mape_daily_total", "act_window_mape",
                            "naive_act_window_mape", "bias_total", "coverage80_daily_total", "rhat_max"] if c in bs]
        D.add("<p class='note'>每折只用切点前的数据训练，预测之后的销量。模型的活动窗口误差应明显小于朴素预测（训练期最后 28 天日均）。</p>")
        D.add("<div class='card'>" + bs[cols].round(3).to_html(index=False, border=0) + "</div>")
        bd = pd.read_csv(backtest / "backtest_daily.csv", parse_dates=["date"])
        ba = pd.read_csv(backtest / "backtest_activity.csv") if (backtest / "backtest_activity.csv").exists() else None
        f1, f2 = _fig_backtest(bd, ba)
        D.fig(f1)
        if f2 is not None:
            D.add("<h3>测试期活动窗口误差</h3>")
            D.fig(f2)
    else:
        D.add("<p class='note'>没有提供回测结果（--backtest）。</p>")

    # 8 数据
    D.add("<h2 id='data'>8 数据</h2>")
    ch, rr, dc = _read(out, "units_by_channel_month"), _read(out, "refund_rate_by_month"), _read(out, "data_checks")
    D.add("<div class='grid2'>")
    if ch is not None:
        D.add("<div><h3>各渠道净件数（按月）</h3>")
        D.fig(_fig_channel(ch), 360)
        D.add("</div>")
    if rr is not None:
        D.add("<div><h3>净件数与退款率（按月）</h3>")
        D.fig(_fig_refund(rr), 360)
        D.add("</div>")
    D.add("</div>")
    if dc is not None:
        rows = "".join(f"<tr class='{'warn' if s == '注意' else ''}'><td>{html.escape(str(i))}</td><td>{html.escape(str(v))[:120]}</td>"
                       f"<td>{html.escape(str(s))}</td><td>{html.escape('' if pd.isna(n) else str(n))}</td></tr>"
                       for i, v, s, n in zip(dc["item"], dc["value"], dc["status"], dc.get("note", [""] * len(dc))))
        D.add("<h3>数据检查</h3><div class='card'><table><tr><th>检查项</th><th>值</th><th>状态</th><th>说明</th></tr>" + rows + "</table></div>")
    if us is not None:
        rows = "".join(f"<tr><td>{html.escape(str(u))}</td><td>{n}</td><td>{_fmt(p)}</td><td>{html.escape(s[:400])}</td></tr>"
                       for u, n, p, s in zip(us["unit"], us["n_sku"], us["paid"], us["skus"]))
        D.add("<h3>建模单元包含的 SKU</h3><div class='card'><table><tr><th>建模单元</th><th>SKU 数</th><th>实付</th><th>SKU（按实付排序）</th></tr>"
              + rows + "</table></div>")
    D.add("</div></body></html>")
    f = (formal_backtest if formal_backtest is not None else out) / "report.html"
    temporary = f.with_suffix(".html.tmp")
    temporary.write_text("\n".join(D.parts), encoding="utf-8")
    temporary.replace(f)
    return f


def meridian_summary(out: Path) -> Path | None:
    """Meridian 自带的结果报告（模型拟合、渠道贡献、ROI、响应曲线；广告视角）。"""
    import pickle
    from meridian.analysis import summarizer
    with open(out / "mmm.pkl", "rb") as f:
        mmm = pickle.load(f)
    try:
        mmm.sample_prior(200, seed=1)  # 报告里有先验 vs 后验对比，需要先验样本
    except Exception:  # noqa: BLE001
        pass
    summarizer.Summarizer(mmm).output_model_results_summary("meridian_summary.html", str(out))
    return out / "meridian_summary.html"


def main(argv=None):
    """命令行入口：为已有结果目录生成报告，可附上回测结果。"""
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=MODEL_RESULT_DIR, help="run_pipeline 的输出目录")
    ap.add_argument("--backtest", help="backtest 的输出目录（可选）")
    ap.add_argument("--cdn", action="store_true", help="plotly 脚本从网上加载（文件更小，需要联网才能打开）")
    ap.add_argument("--meridian-summary", action="store_true", help="另生成 Meridian 自带的报告（广告视角）")
    runtime.add_arguments(ap)
    a = ap.parse_args(argv)
    out = Path(a.out)
    cfg = Config()
    cfg.runtime = runtime.options(a)
    if (out / "mmm.pkl").exists():
        runtime.initialize(cfg)
    ri = out / "run_info.json"
    if ri.exists():
        cfg.model.kpi_transform = json.loads(ri.read_text(encoding="utf-8")).get("kpi_transform", cfg.model.kpi_transform)
    f = build(out, cfg, Path(a.backtest) if a.backtest else None, cdn=a.cdn)
    print(f"报告：{f}")
    if a.meridian_summary:
        print(f"Meridian 报告：{meridian_summary(out)}")


if __name__ == "__main__":
    main()
