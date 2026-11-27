"""待审批方案模拟与力度扫描。

不用重新建模，直接用已有结果目录里的模型评估新方案（几分钟）：
    python -m promo.simulate.scenario --plans ./my_plans.csv
结果写到 out 目录的 pending_plan_sim.csv、depth_scan.csv、pending_plan_extrapolation.csv，并重新生成 report.html。

Meridian 不能直接预测未来日期，所以方案放到一个可比的历史窗口（同季节、同类节点）里模拟：
把窗口内被覆盖单元的超额力度设为方案值，与"窗口内保持常态日水平"比较。
方案表 pending_plans.csv 字段：
    plan_id, plan_name, scope（"ALL" 或系列/大单品关键词，、分隔）, start, end（历史可比窗口）, fixed_cost
  力度有两种写法，二选一（同时填时以业务口径为准）：
    业务口径（推荐）：std_price_ratio = 规范到手价 / RSP（DBAS 最低到手价）
                      peak_price_ratio = 极限到手价 / RSP（规范到手价叠加玩法券之后）
                      gift_ratio = 赠品成本 / RSP（可空，空 = 常态日水平）
    模型口径：x_price（规范到手价的超额降幅）、x_order（玩法券叠加的超额深度）、x_gift（超额赠品成本率）
业务口径会按各单元的常态日峰值基准换算成模型口径，所以同一个方案在不同单品上的"超额力度"可以不同。
"""
from __future__ import annotations

import re

from promo import runtime

if __name__ == "__main__":
    runtime.bootstrap()

import numpy as np
import pandas as pd

from promo.analysis.counterfactual import CF, summarize
from promo.model import depth


def plan_mask(cf: CF, scope: str, start, end) -> np.ndarray:
    """方案覆盖哪些单元×日：scope 为 ALL 或系列 / 单品关键词，时间取 [start, end]。"""
    P = cf.P
    tm = (P.dates >= pd.Timestamp(start)) & (P.dates <= pd.Timestamp(end))
    if str(scope).strip().upper() in ("ALL", "", "NAN"):
        um = np.ones(len(P.units), bool)
    else:
        toks = [t for t in re.split(r"[、,，/;；\s]+", str(scope)) if t]
        sm = P.sku_map
        hit = sm[sm["sku"].astype(str).apply(lambda s: any(t in s for t in toks)) |
                 sm["series"].astype(str).apply(lambda s: any(t in s for t in toks))]["unit"].unique()
        um = np.isin(P.units, hit)
    return np.outer(um, tm)


def _num(p, k):
    """取方案表里的数值字段；缺失或写法不对时返回 NaN。"""
    v = p.get(k, np.nan)
    try:
        v = float(v)
    except (TypeError, ValueError):
        return np.nan
    return v


def plan_x(cf: CF, mask: np.ndarray, p) -> dict:
    """方案 → 模型口径的超额力度（(G,T) 数组）。"""
    P = cf.P
    std, peak, gr = _num(p, "std_price_ratio"), _num(p, "peak_price_ratio"), _num(p, "gift_ratio")
    if np.isfinite(std) and np.isfinite(peak):
        # 业务口径（到手价 / 零售价）→ 模型口径（相对各单元常态基准的超额力度）
        fc = cf.cfg.feature
        xp, xo = depth.plan_to_x(std, peak, P.base, fc.depth_scale, fc.depth_ratio_floor)
        xg = (gr - P.base["gift_rate"]) if np.isfinite(gr) else np.zeros_like(xp)
    else:
        xp, xo, xg = (np.full(mask.shape, np.nan_to_num(_num(p, k))) for k in ("x_price", "x_order", "x_gift"))
    return {"x_price": np.where(mask, xp, 0.0), "x_order": np.where(mask, xo, 0.0), "x_gift": np.where(mask, xg, 0.0)}


def _implied(cf: CF, mask: np.ndarray, plan: dict) -> dict:
    """模型口径 → 业务口径（窗口内覆盖单元的平均），便于对照。"""
    P = cf.P
    fc = cf.cfg.feature
    std, peak = depth.x_to_plan(plan["x_price"], plan["x_order"], P.base, fc.depth_scale, fc.depth_ratio_floor)
    return dict(implied_std_price_ratio=float(std[mask].mean()), implied_peak_price_ratio=float(peak[mask].mean()),
                avg_x_price=float(plan["x_price"][mask].mean()), avg_x_order=float(plan["x_order"][mask].mean()),
                avg_x_gift=float(plan["x_gift"][mask].mean()))


def extrapolation(cf: CF, mask: np.ndarray, plan: dict) -> list[dict]:
    """方案力度超过该单元历史上出现过的范围时给出警告。"""
    P = cf.P
    out = []
    for k in ("x_price", "x_order", "x_gift"):
        for g in np.nonzero(mask.any(axis=1))[0]:
            hist = P.x[k][g]
            hi, p95 = float(np.max(hist)), float(np.quantile(hist, 0.95))
            v = float(plan[k][g][mask[g]].max())
            if v > hi:
                out.append(dict(variable=k, unit=P.units[g], plan=v, hist_max=hi, hist_p95=p95,
                                level="超出历史最大值，结论不可靠"))
            elif v > p95:
                out.append(dict(variable=k, unit=P.units[g], plan=v, hist_max=hi, hist_p95=p95,
                                level="接近历史上限，样本少"))
    return out


def run_plans(cf: CF, plans: pd.DataFrame) -> tuple[pd.DataFrame, pd.DataFrame]:
    """逐个模拟方案，返回（结果表, 外推警告表）。结果含增量件数、增量利润的均值与区间、盈利概率和利润分项。"""
    rows, warns = [], []
    for _, p in plans.iterrows():
        mask = plan_mask(cf, p["scope"], p["start"], p["end"])
        if not mask.any():
            rows.append(dict(plan_id=p["plan_id"], plan_name=p["plan_name"], error="窗口或范围没有匹配到单元/日期"))
            continue
        plan = plan_x(cf, mask, p)
        res = cf.run_mask(mask, plan=plan, fixed_cost=float(np.nan_to_num(_num(p, "fixed_cost"))), keep_draws=False)
        rows.append(dict(plan_id=p["plan_id"], plan_name=p["plan_name"], scope=p["scope"],
                         start=p["start"], end=p["end"], std_price_ratio=_num(p, "std_price_ratio"),
                         peak_price_ratio=_num(p, "peak_price_ratio"), **_implied(cf, mask, plan),
                         n_units=int(mask.any(axis=1).sum()), **summarize(res)))
        for w in extrapolation(cf, mask, plan):
            warns.append(dict(plan_id=p["plan_id"], **w))
    return pd.DataFrame(rows), pd.DataFrame(warns)


def depth_scan(cf: CF, plans: pd.DataFrame, grid=None) -> pd.DataFrame:
    """对每个方案，固定规范到手价，扫描极限到手价（即玩法券叠加深度）；
    方案用模型口径填写时，固定满减和赠品，扫描超额直降。"""
    P = cf.P
    rows = []
    for _, p in plans.iterrows():
        mask = plan_mask(cf, p["scope"], p["start"], p["end"])
        if not mask.any():
            continue
        fixed = float(np.nan_to_num(_num(p, "fixed_cost")))
        std = _num(p, "std_price_ratio")
        hist_max = {k: float(max(P.x[k][g].max() for g in np.nonzero(mask.any(axis=1))[0])) for k in ("x_price", "x_order")}
        if np.isfinite(std) and np.isfinite(_num(p, "peak_price_ratio")):
            g_ = np.round(np.arange(0.0, 0.201, 0.02), 3) if grid is None else grid   # 叠券深度 = 规范 − 极限
            for d in g_:
                q = dict(p)
                q["peak_price_ratio"] = std - d
                plan = plan_x(cf, mask, q)
                s = summarize(cf.run_mask(mask, plan=plan, fixed_cost=fixed, keep_draws=False))
                rows.append(dict(plan_id=p["plan_id"], scan="peak_price_ratio", value=round(std - d, 3),
                                 extrapolated=float(plan["x_order"][mask].max()) > hist_max["x_order"],
                                 **_implied(cf, mask, plan), **s))
        else:
            g_ = np.round(np.arange(0.0, 0.251, 0.025), 3) if grid is None else grid
            for d in g_:
                q = dict(p)
                q["x_price"] = d
                plan = plan_x(cf, mask, q)
                s = summarize(cf.run_mask(mask, plan=plan, fixed_cost=fixed, keep_draws=False))
                rows.append(dict(plan_id=p["plan_id"], scan="x_price", value=d, extrapolated=d > hist_max["x_price"],
                                 **_implied(cf, mask, plan), **s))
    return pd.DataFrame(rows)


def _load_cfg(out):
    """建模时的设定：优先 config.pkl；旧版结果目录按 run_info.json 的 settings 还原。"""
    import json
    import pickle
    from pathlib import Path
    from promo.config import Config, apply_spec
    out = Path(out)
    if (out / "config.pkl").exists():
        with open(out / "config.pkl", "rb") as f:
            return pickle.load(f)
    info = json.loads((out / "run_info.json").read_text(encoding="utf-8"))
    cfg = apply_spec(Config(), info.get("spec", "v8"))
    st = info.get("settings", {})
    for k in ("ad_mode", "merge_ad_channels", "use_cross", "season_fourier_order", "sparse_unit_action",
              "sparse_zero_share", "event_split", "use_gift"):
        if k in st:
            setattr(cfg.feature, k, st[k])
    for k in ("season_geo_sd", "knots_per_year", "treatment_prior_sd_by_var", "eta_m_sd", "ec_m_loc", "ec_m_sd"):
        if k in st:
            setattr(cfg.model, k, st[k])
    if "model_channels" in st:
        cfg.scope.model_channels = tuple(st["model_channels"]) if st["model_channels"] else None
    if "baseline" in st:
        cfg.baseline.method = st["baseline"]
    if "top_price_quantile" in st:
        cfg.baseline.top_price_quantile = st["top_price_quantile"]
    return cfg


def main(argv=None):
    """命令行入口：读已有结果目录里的模型和设定，评估方案表，补算力度响应曲线并重出报告。不重新建模。"""
    import argparse
    import os
    import pickle
    import time
    import warnings
    from pathlib import Path
    os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
    warnings.filterwarnings("ignore")
    from promo.model import features
    from promo.data import io_loaders
    from promo.data import preprocess
    from promo.config import AGG_DATA_DIR, LEGACY_AGG_DATA_DIR, MODEL_RESULT_DIR, RAW_DATA_DIR

    ap = argparse.ArgumentParser(description="用已有模型评估待审批方案（不重新建模）")
    ap.add_argument("--out", default=MODEL_RESULT_DIR, help="建模结果目录（含 mmm.pkl）")
    ap.add_argument("--plans", required=True, help="方案表 csv，字段见本文件开头")
    ap.add_argument("--source", choices=["synth", "csv", "excel", "sql", "agg"], default="agg")
    ap.add_argument("--data-dir", help="汇总默认使用已训练模型的取数批次，明细默认 input/data_raw")
    runtime.add_arguments(ap)
    a = ap.parse_args(argv)
    t0 = time.time()
    out = Path(a.out)
    cfg = _load_cfg(out)
    cfg.runtime = runtime.options(a)
    runtime.initialize(cfg)
    trained_version = getattr(cfg.mc, "order_quantity_version", None)
    default_dir = RAW_DATA_DIR
    if a.source == "agg":
        default_dir = AGG_DATA_DIR if trained_version == 2 else LEGACY_AGG_DATA_DIR
        recorded = Path(cfg.source.data_dir)
        if (recorded / "sku_day.csv").is_file() or (recorded / "sku_day").is_dir():
            default_dir = str(recorded)
    cfg.source.data_dir = a.data_dir or default_dir
    if a.source == "synth":
        from promo.data import synth
        tables = {k: (io_loaders.clean(k, v) if v is not None else None) for k, v in synth.generate(cfg)["tables"].items()}
    elif a.source == "agg":
        from promo.data import agg
        tables = agg.load_tables(cfg, start=cfg.scope.start, end=cfg.scope.end)
        if trained_version is not None and trained_version != cfg.mc.order_quantity_version:
            raise ValueError("方案模拟的数据计件口径与训练批次不一致")
    else:
        cfg.source.kind = a.source
        tables = io_loaders.load_tables(cfg)
    pre = preprocess.build(tables, cfg)
    P = features.build(pre, tables, cfg)
    with open(out / "mmm.pkl", "rb") as f:
        mmm = pickle.load(f)
    n_geo = len(mmm.input_data.geo)
    if n_geo != len(P.units):
        raise SystemExit(f"数据和模型对不上：模型 {n_geo} 个单元，数据 {len(P.units)} 个。请用建模时相同的数据和日期范围。")
    cf = CF(mmm, P, cfg)
    plans = pd.read_csv(a.plans, dtype={"plan_id": str})
    sim, warn = run_plans(cf, plans)
    enc = dict(index=False, encoding="utf-8-sig")
    sim.to_csv(out / "pending_plan_sim.csv", **enc)
    warn.to_csv(out / "pending_plan_extrapolation.csv", **enc)
    depth_scan(cf, plans).to_csv(out / "depth_scan.csv", **enc)
    if not (out / "depth_response.csv").exists():  # 旧结果目录：补算力度响应曲线（report.html 第 5 部分）
        from promo.analysis.counterfactual import depth_response
        depth_response(cf).to_csv(out / "depth_response.csv", **enc)
    cols = [c for c in ["plan_id", "plan_name", "implied_std_price_ratio", "implied_peak_price_ratio", "incr_units_mean",
                        "incr_profit_mean", "p_profit_positive"] if c in sim]
    print(sim[cols].to_string(index=False))
    try:
        from promo.analysis import report
        print(f"报告：{report.build(out, cfg)}")
    except Exception as e:  # noqa: BLE001
        print(f"报告生成失败：{e!r}")
    print(f"[{time.time() - t0:.0f}s] 完成")


if __name__ == "__main__":
    main()
