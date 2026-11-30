"""固定效应面板回归，作为 Meridian 结果的交叉检验。

    log(件数+1) = 优惠类变量·β + 单元固定效应 + 时间效应 + ε
两种时间设定：
    A：单元×季度固定效应 + 大促虚拟变量 + 星期
    B：日期固定效应（吸收大促、星期、平台流量等所有当天的共同冲击，只靠单元之间的力度差异识别）
增量：对每个活动，Σ 实际件数 × (1 − exp(η_cf − η_act))，η 为优惠类变量部分。
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from promo.analysis.counterfactual import activity_masks
from promo.model.features import Panel


def _long(P: Panel, treat: np.ndarray, names: list) -> pd.DataFrame:
    """把面板展开成长表：每行一个单元×日，含对数件数、各优惠变量、控制变量、季度和日期。"""
    G, T = len(P.units), len(P.dates)
    df = pd.DataFrame({
        "unit": np.repeat(P.units, T),
        "date": np.tile(P.dates, G),
        "y": np.log1p(P.money["units"].ravel()),
    })
    for i, n in enumerate(names):
        df[n] = treat[:, :, i].ravel()
    for i, n in enumerate(P.control_names):
        df[n] = P.controls[:, :, i].ravel()
    df["quarter"] = df["date"].dt.to_period("Q").astype(str)
    df["dstr"] = df["date"].dt.strftime("%Y-%m-%d")
    return df


def fit(P: Panel) -> dict:
    """两种面板回归。A：单元×季度固定效应 + 大促 + 星期；B：单元固定效应 + 日期固定效应。

    B 只靠同一天不同单品的力度差异识别，不受大促共线影响，是 Meridian 结果最重要的交叉检验。"""
    import statsmodels.formula.api as smf
    treat, names = P.treatments()
    df = _long(P, treat, names)
    tx = " + ".join(names)
    ctrl = " + ".join([c for c in P.control_names if not c.startswith("season_")])
    specs = {
        "A_quarter_event": f"y ~ {tx} + {ctrl} + C(unit):C(quarter)" if ctrl else f"y ~ {tx} + C(unit):C(quarter)",
        "B_date_fe": f"y ~ {tx} + C(unit) + C(dstr)",
    }
    out = {}
    for k, f in specs.items():
        r = smf.ols(f, data=df).fit(cov_type="cluster", cov_kwds={"groups": df["dstr"].astype("category").cat.codes})
        out[k] = (r, names)
    return out


def coef_table(fits: dict, truth: dict | None = None) -> pd.DataFrame:
    """把回归系数整理成表：点估计、90% 区间、标准误；合成数据时附上真值。"""
    rows = []
    for k, (r, names) in fits.items():
        for n in names:
            lo, hi = r.conf_int(alpha=0.10).loc[n]
            rows.append(dict(spec=k, variable=n, coef=r.params[n], p05=lo, p95=hi, se=r.bse[n],
                             truth=(truth or {}).get(n, np.nan)))
    return pd.DataFrame(rows)


def activity_increments(P: Panel, fits: dict) -> pd.DataFrame:
    """用面板回归的系数算逐活动增量（与 Meridian 同样的“把力度置 0”口径），供对照。"""
    masks = activity_masks(P)
    tr, names = P.treatments()
    rows = []
    for aid, (m, keys) in masks.items():
        x0 = {k: np.where(m, 0.0, P.x[k]) for k in keys if k in P.x}
        trc, _ = P.treatments(x0)
        row = dict(act_id=aid)
        for k, (r, nm) in fits.items():
            b = np.array([r.params[n] for n in nm])
            deta = (trc - tr) @ b
            row[f"incr_units_{k}"] = float((P.money["units"] * (1 - np.exp(deta))).sum())
        rows.append(row)
    return pd.DataFrame(rows)
