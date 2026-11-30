"""滚动回测：每一折只用切点之前的销量训练，预测之后一段时间的销量，与实际对比。

做法
- 每折的日级面板截至测试期末，Meridian 用 holdout 留出测试期的销量。
- 历史回测使用测试期实际记录的优惠力度、活动排期和广告花费。平台爆发日也按实际销量识别。
- 链接映射及计数按相交的取数块汇总。切到月中时，跨边界的月度取数块以整块计入。
- 预测分布 = 后验期望 + 观测噪声（对数尺度上的 σ），换算回件数；用来算 80% 区间覆盖率。

指标（都只算测试期）
- 每日总销量的 MAPE、R²、80% 区间覆盖率
- 单元×日的 wMAPE（Σ|误差| / Σ实际）
- **活动窗口误差**：测试期内每个活动覆盖的单元×日，实际总件数 vs 预测总件数。
  这是最关键的指标，因为增量结论都建立在活动期的预测上
- 对照：朴素预测（每个单元用训练期最后 28 天的日均件数），模型应明显好于它

用法
python -m promo.analysis.backtest --source synth --out ./result/backtest_synth --quick
python -m promo.analysis.backtest --source agg \
    --cutoffs 2025-12-31,2026-03-31,2026-06-30 --horizon-days 61
"""
from __future__ import annotations

import argparse
import copy
import os
import time
import warnings

from promo import runtime

if __name__ == "__main__":
    runtime.bootstrap()

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
warnings.filterwarnings("ignore")

from pathlib import Path

import numpy as np
import pandas as pd

from promo.model import features
from promo.data import io_loaders
from promo.data import preprocess
from promo.config import AGG_DATA_DIR, BACKTEST_RESULT_DIR, Config, apply_spec, spec_summary


def predictive_draws(mmm, P, cfg: Config, seed: int = 0) -> np.ndarray:
    """(S,G,T) 件数的预测分布（后验期望 + 观测噪声）。"""
    from promo.model.posterior import predictive_draws as draw_batches
    return draw_batches(mmm, cfg, seed=seed)


def _mape(a, p):
    """平均绝对百分比误差，只在实际值大于 0 的日子上计算。"""
    a, p = np.asarray(a, float), np.asarray(p, float)
    ok = a > 0
    return float(np.mean(np.abs(a[ok] - p[ok]) / a[ok]))


def _r2(a, p):
    """决定系数：1 − 残差平方和 ÷ 总平方和。"""
    a, p = np.asarray(a, float), np.asarray(p, float)
    return float(1 - ((a - p) ** 2).sum() / ((a - a.mean()) ** 2).sum())


def evaluate(draws: np.ndarray, P, test: np.ndarray, naive: np.ndarray) -> dict:
    """test: (T,) bool 测试日；naive: (G,T) 朴素预测。"""
    from promo.analysis.counterfactual import AGG, activity_masks
    U = P.money["units"]
    tt = np.nonzero(test)[0]
    tr = np.nonzero(~test)[0]
    tot_a = U.sum(axis=0)
    tot_d = draws.sum(axis=1)                       # (S,T)
    tot_m = tot_d.mean(axis=0)
    lo, hi = np.quantile(tot_d, [0.1, 0.9], axis=0)
    mean_gt = draws.mean(axis=0)
    daily = pd.DataFrame({"date": P.dates[tt], "actual": tot_a[tt], "pred_mean": tot_m[tt], "pred_p10": lo[tt],
                          "pred_p90": hi[tt], "naive": naive.sum(axis=0)[tt]})
    # 活动窗口
    acts = []
    meta = P.act_meta.drop_duplicates("act_id").set_index("act_id")
    for aid, (m, _) in activity_masks(P).items():
        if aid in AGG:
            continue
        mt = m & test[None, :]
        if not mt.any():
            continue
        a = float(U[mt].sum())
        d = draws[:, mt].sum(axis=1)
        acts.append(dict(act_id=aid, act_name=meta.loc[aid, "act_name"] if aid in meta.index else aid,
                         kind=meta.loc[aid, "kind"] if aid in meta.index else "",
                         test_days=int(mt.any(axis=0).sum()), actual_units=a, pred_mean=float(d.mean()),
                         pred_p10=float(np.quantile(d, 0.1)), pred_p90=float(np.quantile(d, 0.9)),
                         naive=float(naive[mt].sum())))
    acts = pd.DataFrame(acts)
    if len(acts):
        acts["err_pct"] = acts["pred_mean"] / acts["actual_units"] - 1
        acts["naive_err_pct"] = acts["naive"] / acts["actual_units"] - 1
        acts["in_80"] = (acts["actual_units"] >= acts["pred_p10"]) & (acts["actual_units"] <= acts["pred_p90"])
    U_t, M_t = U[:, tt], mean_gt[:, tt]
    summ = dict(
        test_days=len(tt),
        mape_daily_total=_mape(tot_a[tt], tot_m[tt]),
        r2_daily_total=_r2(tot_a[tt], tot_m[tt]),
        coverage80_daily_total=float(((tot_a[tt] >= lo[tt]) & (tot_a[tt] <= hi[tt])).mean()),
        wmape_unit_day=float(np.abs(U_t - M_t).sum() / U_t.sum()),
        bias_total=float(tot_m[tt].sum() / tot_a[tt].sum() - 1),
        n_test_acts=len(acts),
        act_window_mape=float(acts["err_pct"].abs().mean()) if len(acts) else np.nan,
        act_window_coverage80=float(acts["in_80"].mean()) if len(acts) else np.nan,
        naive_mape_daily_total=_mape(tot_a[tt], naive.sum(axis=0)[tt]),
        naive_act_window_mape=float(acts["naive_err_pct"].abs().mean()) if len(acts) else np.nan,
        train_mape_daily_total=_mape(tot_a[tr], tot_m[tr]),
    )
    return dict(summary=summ, daily=daily, acts=acts)


def window_end(cutoff, horizon_days=61, horizon_months=None):
    """测试期的最后一天。按天数：切点 + horizon_days；按自然月：切点必须是月末，往后数整月。"""
    cut = pd.Timestamp(cutoff)
    if horizon_months is not None:
        if horizon_months < 1 or not cut.is_month_end:
            raise ValueError("按月回测需要正整数月数，且训练切点必须是月末")
        return cut + pd.offsets.MonthEnd(horizon_months)
    if horizon_days < 1:
        raise ValueError("回测天数必须为正整数")
    return cut + pd.Timedelta(days=horizon_days)


def rhat_max(mmm):
    """Meridian 的 R-hat 作为回测摘要，计算失败时留空。"""
    try:
        from meridian.analysis import analyzer
        rh = analyzer.Analyzer(mmm).get_rhat()
        return float(max(np.nanmax(np.asarray(v)) for v in rh.values()))
    except Exception:  # noqa: BLE001
        return np.nan


def run_fold(tables: dict, cfg0: Config, cutoff: str, horizon_days: int, quick: bool,
             horizon_months=None) -> dict:
    """跑一折回测：数据截到测试期末 → 留出测试期销量 → 拟合 → 生成预测分布 → 评分。

    注意这一版回测的特征（常态价基准、单品分层）是用含测试期的数据算的；
    严格只用训练期信息的版本见 formal_run（配合 simulate.forecasting）。"""
    from promo.model import fit as model
    cfg = copy.deepcopy(cfg0)
    cut = pd.Timestamp(cutoff)
    end = min(window_end(cut, horizon_days, horizon_months), pd.Timestamp(cfg0.scope.end))
    cfg.scope.end = end.strftime("%Y-%m-%d")
    pre = preprocess.build(tables, cfg)
    P = features.build(pre, tables, cfg)
    test = np.asarray(P.dates > cut)
    hold = np.tile(test, (len(P.units), 1))
    mmm, _ = model.fit(P, cfg, quick=quick, holdout=hold)
    draws = predictive_draws(mmm, P, cfg)
    # 朴素预测：训练期最后 28 天的日均件数
    tr_idx = np.nonzero(~test)[0][-28:]
    naive = np.tile(P.money["units"][:, tr_idx].mean(axis=1, keepdims=True), (1, len(P.dates)))
    ev = evaluate(draws, P, test, naive)
    ev["summary"]["rhat_max"] = rhat_max(mmm)
    ev["summary"]["spec"] = str(spec_summary(cfg))
    ev["summary"].update(cutoff=cutoff, test_start=(cut + pd.Timedelta(days=1)).date(), test_end=end.date(),
                         n_units=len(P.units))
    return ev


def main(argv=None):
    """命令行入口：逐个切点回测，每折结束就写一次结果，中途中断也有输出。"""
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", choices=["synth", "csv", "excel", "sql", "agg"], default="csv")
    ap.add_argument("--data-dir", help=f"汇总默认 {AGG_DATA_DIR}，明细默认 input/data_raw")
    ap.add_argument("--start")
    ap.add_argument("--end")
    ap.add_argument("--out", default=BACKTEST_RESULT_DIR)
    ap.add_argument("--cutoffs", default="2025-12-31,2026-03-31,2026-06-30",
                    help="训练截至日，逗号分隔；每个切点之后 horizon-days 天为测试期")
    horizon = ap.add_mutually_exclusive_group()
    horizon.add_argument("--horizon-days", type=int, default=61)
    horizon.add_argument("--horizon-months", type=int, help="按自然月回测；cutoffs 必须为月末")
    ap.add_argument("--quick", action="store_true")
    ap.add_argument("--spec", choices=["v11", "v10", "v9", "v8", "v7"], default="v11", help="v11 默认；v10 及更早为旧设定（对比用）")
    ap.add_argument("--media-scale", choices=["units", "spend", "none"], help="广告花费按单元规模换算：units（默认）/ spend / none（v9）")
    ap.add_argument("--sigma", choices=["geo", "shared"], help="残差标准差：shared = 各单元共用（默认）；geo = 每个单元一个（对照用）")
    ap.add_argument("--ad-mode", choices=["media", "control", "none"], help="广告进模型的方式，默认 media")
    ap.add_argument("--cross", choices=["on", "off"], help="同品类交叉项，v8 默认 off")
    ap.add_argument("--event-split", choices=["single", "type", "node"], help="大促虚拟变量：一个 / 按类型 / 按平台节点")
    ap.add_argument("--baseline", choices=["code_price", "top_price", "calendar", "mode", "quantile"])
    ap.add_argument("--all-channels", action="store_true", help="保留达播渠道销量（v8 及以前的口径）")
    ap.add_argument("--peak-ratio", type=float, help="平台爆发日识别阈值（全店件数 / 前后中位数），0 = 不加；默认 2.5")
    ap.add_argument("--event-geo-sd", type=float, help="大促系数在单元间的差异先验，默认 0.5；0.01 = 各单元相同（v9）")
    ap.add_argument("--seed", type=int, help="MCMC 随机种子（换种子复核用）")
    ap.add_argument("--mcmc", help="链数,adapt,burnin,keep")
    runtime.add_arguments(ap)
    a = ap.parse_args(argv)

    cfg = apply_spec(Config(), a.spec, a.ad_mode)
    cfg.runtime = runtime.options(a)
    runtime_info = runtime.initialize(cfg)
    timing = runtime.Timings()
    if a.seed is not None:
        cfg.model.seed = a.seed
    if a.media_scale:
        cfg.model.media_unit_scale = a.media_scale
    if a.sigma:
        cfg.model.unique_sigma = a.sigma == "geo"
    if a.event_split:
        cfg.feature.event_split = a.event_split
    if a.baseline:
        cfg.baseline.method = a.baseline
    if a.peak_ratio is not None:
        cfg.feature.peak_ratio = a.peak_ratio
    if a.event_geo_sd is not None:
        cfg.model.event_geo_sd = a.event_geo_sd
    if a.all_channels:
        cfg.scope.model_channels = None
    if a.cross:
        cfg.feature.use_cross = a.cross == "on"
    if a.start:
        cfg.scope.start = a.start
    if a.end:
        cfg.scope.end = a.end
    if a.data_dir is not None:
        cfg.source.data_dir = a.data_dir
    elif a.source == "agg":
        cfg.source.data_dir = AGG_DATA_DIR
    if a.mcmc:
        c, ad, bi, kp = (int(v) for v in a.mcmc.split(","))
        cfg.model.n_chains, cfg.model.n_adapt, cfg.model.n_burnin, cfg.model.n_keep = c, ad, bi, kp
        a.quick = False
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    if a.source == "synth":
        from promo.data import synth
        tables = {k: (io_loaders.clean(k, v) if v is not None else None) for k, v in synth.generate(cfg)["tables"].items()}
    elif a.source == "agg":
        from promo.data import agg
        tables = agg.load_tables(cfg, start=a.start, end=a.end, all_channels=a.all_channels)
    else:
        cfg.source.kind = a.source
        tables = io_loaders.load_tables(cfg)
    print(f"[{time.time() - t0:.0f}s] 读入完成")
    timing.mark("load")

    summ, daily, acts = [], [], []
    for cut in [c.strip() for c in a.cutoffs.split(",") if c.strip()]:
        ev = run_fold(tables, cfg, cut, a.horizon_days, a.quick, a.horizon_months)
        s = ev["summary"]
        summ.append(s)
        daily.append(ev["daily"].assign(cutoff=cut))
        acts.append(ev["acts"].assign(cutoff=cut))
        print(f"[{time.time() - t0:.0f}s] 切点 {cut}：每日总量 MAPE {s['mape_daily_total']:.1%}（朴素 {s['naive_mape_daily_total']:.1%}），"
              f"活动窗口误差 {s['act_window_mape']:.1%}（朴素 {s['naive_act_window_mape']:.1%}），"
              f"80% 区间覆盖 {s['coverage80_daily_total']:.0%}")
        # 每折写一次，中途中断也有结果
        pd.DataFrame(summ).to_csv(out / "backtest_summary.csv", index=False, encoding="utf-8-sig")
        pd.concat(daily).to_csv(out / "backtest_daily.csv", index=False, encoding="utf-8-sig")
        pd.concat(acts).to_csv(out / "backtest_activity.csv", index=False, encoding="utf-8-sig")
        timing.mark(f"fold_{cut}")
        timing.save(out / "performance.json", runtime_info)
        runtime.release_fold()
    print(f"[{time.time() - t0:.0f}s] 完成。输出在 {out}")


if __name__ == "__main__":
    main()
