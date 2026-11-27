"""从正式训练留下的 V1 后验生成增量报告，并嵌入完整回测。"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import time

from promo import runtime
from promo.config import AGG_DATA_DIR, LEGACY_AGG_DATA_DIR


def build(root, data_dir):
    """读取一次正式训练的全部产物，核对输入和代码的指纹，恢复首折模型，补算归因结果并生成报告。"""
    from promo.config import Config
    from promo.analysis.formal_run import checkpoint_load, digest, write_json

    root = root.resolve()
    manifest = json.loads((root / "run_manifest.json").read_text())
    if manifest["quick"]:
        raise RuntimeError("正式报告需要正式采样的结果")
    if data_dir is None:
        data_dir = Path(__file__).resolve().parents[2] / AGG_DATA_DIR
        legacy = Path(__file__).resolve().parents[2] / LEGACY_AGG_DATA_DIR
        if (legacy / "manifest.json").is_file() and digest(legacy / "manifest.json") == manifest["input_sha256"].get("manifest.json"):
            data_dir = legacy
    for filename, expected in manifest["input_sha256"].items():
        if digest(data_dir / filename) != expected:
            raise RuntimeError(f"汇总输入与训练记录不同：{filename}")

    cfg0 = Config()
    for field, value in manifest["runtime"].items():
        setattr(cfg0.runtime, field, value)
    runtime.configure_environment(cfg0.runtime)
    runtime.initialize(cfg0)
    import numpy as np

    from promo.data import agg
    from promo.data import checks
    from promo.analysis import counterfactual
    from promo.model import features
    from promo.model import fit as model
    from promo.data import preprocess
    from promo.analysis import report
    from promo.config import spec_summary

    print("加载 V1 模型和训练特征", flush=True)
    folder = root / "models/2025-12-31"
    mmm, panel, cfg = checkpoint_load(folder)
    cfg.source.data_dir = str(data_dir)
    tables = agg.load_tables(cfg, start="2024-01-01", end="2025-12-31", all_channels=True)
    pre = preprocess.build(tables, cfg)
    rebuilt = features.build(pre, tables, cfg)
    if rebuilt.units != panel.units or not rebuilt.dates.equals(panel.dates):
        raise RuntimeError("重建的报告面板与 V1 模型不一致")
    np.testing.assert_array_equal(rebuilt.treatments()[0], panel.treatments()[0])
    np.testing.assert_array_equal(rebuilt.money["units"], panel.money["units"])

    out = root / "official"
    out.mkdir(exist_ok=True)
    stamp = time.monotonic()

    def save(name, frame):
        file = out / f"{name}.csv"
        temp = file.with_suffix(".csv.tmp")
        frame.to_csv(temp, index=False, encoding="utf-8-sig")
        temp.replace(file)

    print("计算 V1 活动增量、利润与模型诊断", flush=True)
    tables_to_save = model.diagnostics(mmm, panel.treatments()[1], panel)
    cf = counterfactual.CF(mmm, panel, cfg)
    tables_to_save.update(counterfactual.run_all(cf, pre["sku_day"], cfg))
    tables_to_save["depth_response"] = counterfactual.depth_response(cf)
    del cf
    tables_to_save.update(checks.run(tables, pre, rebuilt, cfg))
    tiers = pre["tiers"].merge(panel.sku_map[["sku", "unit"]].rename(columns={"unit": "unit_model"}),
                               on="sku", how="left")
    tables_to_save["sku_tiering"] = tiers
    channel = pre["sku_day_channel"].merge(panel.sku_map[["sku", "unit"]], on="sku")
    tables_to_save["units_by_channel_month"] = (
        channel.assign(month=channel.date.dt.to_period("M").astype(str))
        .groupby(["month", "unit", "channel"], as_index=False)[["units", "paid"]].sum()
    )
    for name, table in tables_to_save.items():
        save(name, table)
    write_json(out / "run_info.json", dict(
        model_version="V1", units=panel.units, treatments=panel.treatments()[1],
        train_start=str(panel.dates[0].date()), train_end=str(panel.dates[-1].date()),
        order_quantity_basis=pre["log"]["order_quantity_basis"], kpi_transform=cfg.model.kpi_transform,
        settings=spec_summary(cfg), spec="v10", code_commit=manifest["code_commit"], seconds=round(time.monotonic() - stamp),
    ))
    print("生成正式离线 HTML 和五张回测图", flush=True)
    return report.build(out, cfg, mmm=mmm, formal_backtest=root)


def generate(root, data_dir):
    """带文件锁地生成报告，并把进度写到 report_progress.json，避免两个进程同时写。"""
    import fcntl
    from promo.analysis.formal_run import now, write_json
    progress = root / "report_progress.json"
    with (root / "report.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            write_json(progress, {"state": "running", "updated_at": now()})
            path = build(root, data_dir.resolve() if data_dir else None)
            write_json(progress, {"state": "complete", "report": path.name, "updated_at": now()})
            return path
        except Exception as exc:
            write_json(progress, {"state": "failed", "error": str(exc), "updated_at": now()})
            raise


def main():
    """命令行入口：为指定的正式训练目录生成报告；--wait 时等训练结束再生成。"""
    from promo.analysis.formal_run import DEFAULT_OUT, status

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--data-dir", type=Path, help="默认按训练清单匹配项目汇总目录")
    parser.add_argument("--wait", action="store_true", help="等待正在运行的正式训练与报告完成")
    args = parser.parse_args()
    root = args.run.resolve()
    training = status(root)
    while args.wait and training["state"] == "running" and training.get("observed_state") != "interrupted":
        time.sleep(10)
        training = status(root)
    if training["state"] != "complete":
        raise RuntimeError(training.get("error") or f"正式队列状态 {training['state']}")
    progress = root / "report_progress.json"
    if args.wait and progress.exists() and json.loads(progress.read_text())["state"] == "complete":
        print(root / "report.html")
    else:
        print(generate(root, args.data_dir))


if __name__ == "__main__":
    main()
