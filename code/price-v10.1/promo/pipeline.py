"""命令行入口。

python -m promo.pipeline --source synth --out ./result/synth --quick
python -m promo.pipeline --source agg --checks-only
python -m promo.pipeline --source agg
"""
from __future__ import annotations

import argparse
import json
import os
import pickle
import time
import warnings
from pathlib import Path

from promo import runtime

if __name__ == "__main__":
    runtime.bootstrap()

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
warnings.filterwarnings("ignore")

import numpy as np
import pandas as pd

from promo.data import checks
from promo.model import features
from promo.data import io_loaders
from promo.data import preprocess
from promo.config import (AGG_DATA_DIR, INPUT_CHECKS_DIR, LEGACY_AGG_DATA_DIR, MODEL_RESULT_DIR,
                     PREVIOUS_AGG_DATA_DIR, Config, VARIANTS, apply_spec, apply_variant, spec_summary)

TRAIN_START = "2024-01-01"
TRAIN_END = "2025-12-31"


def _save(out: Path, name: str, df: pd.DataFrame):
    """把一张结果表存成带 BOM 的 UTF-8 CSV（Excel 直接打开不乱码）。"""
    df.to_csv(out / f"{name}.csv", index=False, encoding="utf-8-sig")


def main(argv=None):
    """主流程：读数据 → 预处理 → 特征 → 数据检查 →（面板回归对照）→ 建模 → 诊断 →
    逐活动反事实 → 力度响应曲线 → 方案模拟 → 报告。

    --checks-only 只做到数据检查；数据检查有“阻断”项时默认不建模。"""
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", choices=["synth", "csv", "excel", "sql", "agg"], default="csv")
    ap.add_argument("--data-dir", help=f"汇总默认 {AGG_DATA_DIR}，明细默认 input/data_raw")
    ap.add_argument("--start")
    ap.add_argument("--end")
    ap.add_argument("--out", help=f"建模默认 {MODEL_RESULT_DIR}，只做检查默认 {INPUT_CHECKS_DIR}")
    ap.add_argument("--quick", action="store_true", help="少量 MCMC 样本，用于跑通")
    ap.add_argument("--checks-only", action="store_true")
    ap.add_argument("--no-event-controls", action="store_true")
    ap.add_argument("--baseline", choices=["code_price", "top_price", "calendar", "mode", "quantile"])
    ap.add_argument("--plans", help="待审批方案 csv（字段见 scenario.py）")
    ap.add_argument("--skip-panel", action="store_true")
    ap.add_argument("--skip-curves", action="store_true", help="不算力度响应曲线（每个单元 7 次反事实，单元多、样本多时较慢）")
    ap.add_argument("--media-share", type=float, help="广告总贡献占比先验均值，默认 0.10")
    ap.add_argument("--media-share-sd", type=float, help="广告总贡献占比先验标准差，默认 0.02")
    ap.add_argument("--spec", choices=["v11", "v10", "v9", "v8", "v7"], default="v11",
                    help="v11 默认；v10 及更早为旧设定，用于复现历史结果")
    ap.add_argument("--variant", choices=list(VARIANTS), help="正式回测的对比方案（combined = v11 默认设定）")
    ap.add_argument("--depth-scale", choices=["log_normal", "rsp_points"],
                    help="力度口径：log_normal = 相对常态价的对数降幅（默认）；rsp_points = 以零售价为分母的点数（v10）")
    ap.add_argument("--ignore-blocks", action="store_true", help="数据检查有“阻断”项时仍继续建模（默认停止）")
    ap.add_argument("--media-scale", choices=["units", "spend", "none"], help="广告花费按单元规模换算：units（默认）/ spend / none（v9）")
    ap.add_argument("--sigma", choices=["geo", "shared"], help="残差标准差：shared = 各单元共用（默认）；geo = 每个单元一个（对照用）")
    ap.add_argument("--ad-mode", choices=["media", "control", "none"], help="广告进模型的方式，默认 media")
    ap.add_argument("--cross", choices=["on", "off"], help="同品类交叉项，v8 默认 off")
    ap.add_argument("--event-split", choices=["single", "type", "node"], help="大促虚拟变量：一个 / 按类型 / 按平台节点")
    ap.add_argument("--all-channels", action="store_true", help="保留达播渠道销量（v8 及以前的口径）")
    ap.add_argument("--peak-ratio", type=float, help="平台爆发日识别阈值（全店件数 / 前后中位数），0 = 不加；默认 2.5")
    ap.add_argument("--event-geo-sd", type=float, help="大促系数在单元间的差异先验，默认 0.5；0.01 = 各单元相同（v9）")
    ap.add_argument("--seed", type=int, help="MCMC 随机种子（换种子复核用）")
    ap.add_argument("--mcmc", help="自定义采样：链数,adapt,burnin,keep，例如 2,300,300,300")
    runtime.add_arguments(ap)
    a = ap.parse_args(argv)

    cfg = apply_spec(Config(), a.spec, a.ad_mode)
    if a.variant:
        apply_variant(cfg, a.variant)
    if a.depth_scale:
        cfg.feature.depth_scale = a.depth_scale
    cfg.runtime = runtime.options(a)
    timing = runtime.Timings()
    runtime_info = {} if a.checks_only else runtime.initialize(cfg)
    if a.seed is not None:
        cfg.model.seed = a.seed
    if a.media_scale:
        cfg.model.media_unit_scale = a.media_scale
    if a.sigma:
        cfg.model.unique_sigma = a.sigma == "geo"
    if a.event_split:
        cfg.feature.event_split = a.event_split
    if a.peak_ratio is not None:
        cfg.feature.peak_ratio = a.peak_ratio
    if a.event_geo_sd is not None:
        cfg.model.event_geo_sd = a.event_geo_sd
    if a.all_channels:
        cfg.scope.model_channels = None
    if a.cross:
        cfg.feature.use_cross = a.cross == "on"
    if a.source != "synth":
        cfg.scope.start, cfg.scope.end = TRAIN_START, TRAIN_END
    if a.start:
        cfg.scope.start = a.start
    if a.end:
        cfg.scope.end = a.end
    if a.data_dir is not None:
        cfg.source.data_dir = a.data_dir
    elif a.source == "agg":
        cfg.source.data_dir = AGG_DATA_DIR
    if a.no_event_controls:
        cfg.feature.use_event_controls = False
    if a.baseline:
        cfg.baseline.method = a.baseline
    if a.media_share is not None:
        cfg.model.media_share_prior_mean = a.media_share
    if a.media_share_sd is not None:
        cfg.model.media_share_prior_sd = a.media_share_sd
    if a.mcmc:
        c, ad, bi, kp = (int(v) for v in a.mcmc.split(","))
        cfg.model.n_chains, cfg.model.n_adapt, cfg.model.n_burnin, cfg.model.n_keep = c, ad, bi, kp
        a.quick = False
    out = Path(a.out or (INPUT_CHECKS_DIR if a.checks_only else MODEL_RESULT_DIR))
    out.mkdir(parents=True, exist_ok=True)
    t0 = time.time()

    truth = None
    if a.source == "synth":
        from promo.data import synth
        res = synth.write(cfg, str(out / "synth_data"))
        tables = {k: (io_loaders.clean(k, v) if v is not None else None) for k, v in res["tables"].items()}
        truth = res["truth"]
    elif a.source == "agg":  # MaxCompute 汇总结果（fetch_mc.py 的输出）
        from promo.data import agg
        end = a.end
        project_inputs = {Path(path).resolve() for path in (AGG_DATA_DIR, PREVIOUS_AGG_DATA_DIR, LEGACY_AGG_DATA_DIR)}
        if not a.checks_only and end is None and Path(cfg.source.data_dir).resolve() in project_inputs:
            end = TRAIN_END  # 默认汇总也包含 2026 年留作回测的数据。
        tables = agg.load_tables(cfg, start=a.start, end=end, all_channels=a.all_channels)
    else:
        cfg.source.kind = a.source
        tables = io_loaders.load_tables(cfg)
    print(f"[{time.time() - t0:.0f}s] 读入：" + ", ".join(f"{k} {len(v) if v is not None else '无'}" for k, v in tables.items() if not k.startswith("_")))
    timing.mark("load")

    pre = preprocess.build(tables, cfg)
    P = features.build(pre, tables, cfg)
    train_start, train_end = P.dates[0].date().isoformat(), P.dates[-1].date().isoformat()
    print(f"[{time.time() - t0:.0f}s] 面板：{train_start} 至 {train_end}，{len(P.units)} 个单元 × {len(P.dates)} 天；"
          f"广告渠道 {P.media_names}；达播变量 {P.live_vars}；控制变量 {P.control_names}")
    _save(out, "sku_tiering", pre["tiers"].merge(P.sku_map[["sku", "unit"]].rename(columns={"unit": "unit_model"}),
                                                 on="sku", how="left"))  # unit_model 为空 = 稀疏单元被剔除
    _save(out, "activity_list", P.act_meta)
    ch = pre["sku_day_channel"].merge(P.sku_map[["sku", "unit"]], on="sku")
    _save(out, "units_by_channel_month", ch.assign(month=ch["date"].dt.to_period("M").astype(str))
          .groupby(["month", "unit", "channel"])[["units", "paid"]].sum().reset_index())
    check_tables = checks.run(tables, pre, P, cfg)
    for k, df in check_tables.items():
        _save(out, k, df)
    blocks = checks.blocked(check_tables["data_checks"])
    base = pd.DataFrame({"unit": P.units,
                         "normal_days": P.normal_mask.sum(1),
                         "base_price_ratio_median": np.nanmedian(P.base["price_ratio"], 1),
                         "base_order_rate_median": np.nanmedian(P.base["order_rate"], 1),
                         "base_gift_rate_median": np.nanmedian(P.base["gift_rate"], 1),
                         "x_price_max": P.x["x_price"].max(1), "x_price_p95": np.quantile(P.x["x_price"], .95, axis=1)})
    _save(out, "baseline_summary", base)
    timing.mark("preprocess_features_checks")
    if blocks:
        print("数据检查有阻断项：" + "、".join(blocks) + f"。详见 {out / 'data_checks.csv'}")
    if a.checks_only:
        timing.save(out / "performance.json", runtime_info)
        print(f"完成（只做检查）。输出在 {out}")
        return
    if blocks and not a.ignore_blocks:
        raise SystemExit("已停止：先处理阻断项，或加 --ignore-blocks 继续。")

    # 面板回归对照
    if not a.skip_panel:
        from promo.analysis import panel_check
        from promo.data.synth import TRUE_BETA
        fits = panel_check.fit(P)
        _save(out, "panel_fe_coef", panel_check.coef_table(fits, TRUE_BETA if truth is not None else None))
        pfe = panel_check.activity_increments(P, fits)
        _save(out, "panel_fe_activity", pfe)
        print(f"[{time.time() - t0:.0f}s] 面板回归完成")
    timing.mark("panel_regression")

    from promo.analysis import counterfactual
    from promo.model import fit as model
    mmm, names = model.fit(P, cfg, quick=a.quick)
    print(f"[{time.time() - t0:.0f}s] Meridian 采样完成")
    timing.mark("sampling")
    for k, df in model.diagnostics(mmm, names, P).items():
        _save(out, k, df)
    timing.mark("diagnostics")
    cf = counterfactual.CF(mmm, P, cfg)
    res = counterfactual.run_all(cf, pre["sku_day"], cfg)
    if truth is not None:
        t = truth.rename(columns={"序号": "act_id"})[["act_id", "true_incr_units"]]
        res["activity_incremental"] = res["activity_incremental"].merge(t, on="act_id", how="left")
        if not a.skip_panel:
            res["activity_incremental"] = res["activity_incremental"].merge(pfe, on="act_id", how="left")
    for k, df in res.items():
        _save(out, k, df)
    print(f"[{time.time() - t0:.0f}s] 反事实完成")
    timing.mark("counterfactual")
    if not a.skip_curves:
        _save(out, "depth_response", counterfactual.depth_response(cf))
        print(f"[{time.time() - t0:.0f}s] 力度响应曲线完成")
    timing.mark("depth_response")

    # 待审批方案
    plans = None
    if a.plans:
        plans = pd.read_csv(a.plans, dtype={"plan_id": str})
    elif a.source == "synth":
        plans = pd.DataFrame([
            dict(plan_id="P1", plan_name="红宝石品牌日加深力度（业务口径）", scope="红宝石", start="2026-04-10",
                 end="2026-04-12", std_price_ratio=0.62, peak_price_ratio=0.55, gift_ratio=0.12, fixed_cost=50000),
            dict(plan_id="P2", plan_name="全店会员日", scope="ALL", start="2026-07-28", end="2026-07-28",
                 x_price=0.06, x_order=0.0, x_gift=0.0, fixed_cost=0),
        ])
    if plans is not None:
        from promo.simulate import scenario
        sim, warn = scenario.run_plans(cf, plans)
        _save(out, "pending_plan_sim", sim)
        _save(out, "pending_plan_extrapolation", warn)
        _save(out, "depth_scan", scenario.depth_scan(cf, plans))
    timing.mark("plans")
    with open(out / "mmm.pkl", "wb") as f:
        pickle.dump(mmm, f)
    with open(out / "config.pkl", "wb") as f:  # 建模时的全部设定：方案模拟、回测复用
        pickle.dump(cfg, f)
    (out / "run_info.json").write_text(json.dumps(dict(quick=a.quick, units=P.units, treatments=names,
                                                       train_start=train_start, train_end=train_end,
                                                       order_quantity_basis=pre["log"]["order_quantity_basis"],
                                                       kpi_transform=cfg.model.kpi_transform, spec=a.spec,
                                                       settings={**spec_summary(cfg), **({"mcmc": [cfg.model.quick[k] for k in
                                                                 ("n_chains", "n_adapt", "n_burnin", "n_keep")]} if a.quick else {})},
                                                       seconds=round(time.time() - t0)), ensure_ascii=False, indent=1))
    timing.mark("save_model")
    try:  # 可视化报告：out/report.html
        from promo.analysis import report
        print(f"[{time.time() - t0:.0f}s] 报告：{report.build(out, cfg)}")
    except Exception as e:  # noqa: BLE001
        print(f"报告生成失败（不影响结果文件）：{e!r}；可单独运行 python -m promo.analysis.report --out {out}")
    timing.mark("report")
    timing.save(out / "performance.json", runtime_info)
    print(f"[{time.time() - t0:.0f}s] 完成。输出在 {out}")


if __name__ == "__main__":
    main()
