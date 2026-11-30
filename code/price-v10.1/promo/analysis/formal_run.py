"""正式训练队列及文件进度监控。运行参数、模型恢复文件和报告保存在本次输出目录。"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import gzip
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import pickle
import socket
import subprocess
import sys
import time

from promo import runtime
from promo.config import AGG_DATA_DIR

BRANCH = "main"
ROOT = Path(__file__).resolve().parents[4]   # 仓库根目录
PREVIOUS_RUN = ROOT / "runs/formal_2024_2025_bt2026_20261124_gift_pool"
DEFAULT_OUT = ROOT / "runs/rolling_optimization_combined"
VARIANTS = ("combined", "calibration", "response")
FOLDS = [("2025-12-31", "2026-09-30"), ("2026-02-28", "2026-04-30"),
         ("2026-04-30", "2026-06-30"), ("2026-06-30", "2026-08-31")]


def configure_variant(cfg, variant):
    """三个对比方案的定义放在 promo.config.apply_variant，主流程和正式回测共用同一份。"""
    from promo.config import apply_variant
    apply_variant(cfg, variant)


def now():
    """当前 UTC 时间的 ISO 字符串，用作心跳和时间戳。"""
    return datetime.now(timezone.utc).isoformat()


def write_json(path, value):
    """先写临时文件再替换，保证读者不会读到写了一半的 JSON。"""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False) + "\n")
    temp.replace(path)


def git(*args):
    """在仓库根目录执行 git 命令并返回输出。"""
    return subprocess.check_output(["git", *args], cwd=ROOT, text=True).strip()


def digest(path):
    """文件的 SHA-256，用来给输入数据和代码做指纹。"""
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for block in iter(lambda: f.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def checkpoint_save(folder, model, panel, cfg):
    """每个 Git 对象小于 45 MiB，同时保留完整可恢复模型。"""
    folder = Path(folder)
    temporary = folder / "checkpoint.tmp"
    with gzip.open(temporary, "wb", compresslevel=3) as f:
        pickle.dump((model, panel, cfg), f, protocol=pickle.HIGHEST_PROTOCOL)
    parts = []
    with temporary.open("rb") as f:
        for i in range(10000):
            data = f.read(45 * 1024 ** 2)
            if not data:
                break
            p = folder / f"checkpoint.pkl.gz.part{i:03d}"
            p.write_bytes(data)
            parts.append({"file": p.name, "bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()})
    temporary.unlink()
    write_json(folder / "checkpoint.json", {"format": "gzip-pickle-shards-v1", "parts": parts})


def checkpoint_load(folder):
    """把分片合并、校验后恢复 (模型, 训练面板, 设定)。只应加载自己生成的存档（pickle 不安全）。"""
    folder = Path(folder)
    meta = json.loads((folder / "checkpoint.json").read_text())
    temp = folder / "restore.tmp"
    try:
        with temp.open("wb") as out:
            for part in meta["parts"]:
                p = folder / part["file"]
                if digest(p) != part["sha256"]:
                    raise ValueError(f"模型文件校验失败：{p.name}")
                with p.open("rb") as f:
                    for block in iter(lambda: f.read(1024 * 1024), b""):
                        out.write(block)
        with gzip.open(temp, "rb") as f:
            return pickle.load(f)
    finally:
        temp.unlink(missing_ok=True)


def preflight(a):
    """用首折训练数据检查采样，或用四个真实窗口检查先验预测。"""
    import numpy as np
    from promo.data import agg
    from promo.model import features
    from promo.simulate import forecasting
    from promo.model import fit as model
    from promo.data import preprocess
    from promo.config import Config, apply_spec
    from promo.simulate.forecast_reference import historical_reference

    cfg = apply_spec(Config(), "v11")
    configure_variant(cfg, a.variant)
    cfg.runtime = runtime.options(a)
    runtime.initialize(cfg)
    from meridian.model.model import Meridian

    cfg.source.data_dir = str(a.data_dir)
    tables = agg.load_tables(cfg, start="2024-01-01", end=FOLDS[0][1], all_channels=True)
    for cutoff, end in FOLDS:
        cfg.scope.end = cutoff
        panel = features.build(preprocess.build(tables, cfg), tables, cfg)
        if a.action == "check-sampling":
            check_sampling(panel, cfg, a.target_accept)
            return
        values, names = panel.treatments()
        mmm = Meridian(input_data=model.build_input_data(panel, values, names, cfg),
                       model_spec=model.build_spec(panel, names, cfg))
        mmm.sample_prior(2, seed=cfg.model.seed)
        future, _, _ = forecasting.build_prediction_panel(tables, panel, cfg, end)
        y = forecasting.latent_outcome(mmm, mmm.inference_data.prior, panel, future)
        n = len(panel.dates)
        if cfg.model.forecast_reference_days:
            ref = historical_reference(panel, future, cfg.model.forecast_reference_days)
            y = ref.apply(y, n)
        else:
            y = y[:, :, n:]
        expected = (2, len(panel.units), len(future.dates) - n)
        if y.shape != expected or not np.isfinite(y).all():
            raise ValueError(f"{cutoff} 预测维度或数值异常")
        print(f"{cutoff} 校验通过，单元 {y.shape[1]} 个，预测 {y.shape[2]} 天", flush=True)


def sampling_reporter(emit):
    """限频写盘，阶段切换、首步与末步立即发布。draw 以当前批次每条链计。"""
    last_phase = None
    last_write = 0.0
    phases = {"adaptation": "适配", "burnin": "预热", "keep": "保留样本", "reconstruction": "后验重建"}

    def report(event):
        nonlocal last_phase, last_write
        phase = event.stage.value
        key = (event.chain_batch, phase)
        stamp = time.monotonic()
        if phase == "reconstruction":
            done, total = event.reconstruction_batch, event.n_reconstruction_batches
        else:
            done, total = event.draw, event.n_draws
        if key == last_phase and done not in (1, total) and stamp - last_write < 5:
            return
        last_phase, last_write = key, stamp
        progress = dict(phase=phases[phase], chain_batch=event.chain_batch + 1,
                        chain_batches=event.n_chain_batches, draw=event.draw, total_draws=event.n_draws,
                        percent=round(100 * event.draw / event.n_draws, 2))
        if phase == "reconstruction":
            progress.update(reconstructed=done, reconstruction_batches=total)
        emit(progress)

    return report


def check_sampling(panel, cfg, target_accept):
    """验证每批链的逐步回调和最终后验维度。短样本只在内存中使用。"""
    from dataclasses import replace
    from math import ceil
    from promo.model.fit import fit

    mc = replace(cfg.model, n_adapt=20, n_burnin=5, n_keep=5)
    total_steps = mc.n_adapt + mc.n_burnin + mc.n_keep
    batch_count = ceil(mc.n_chains / cfg.runtime.chain_batch)
    observed = set()

    def log_progress(progress):
        batch, draw = progress["chain_batch"], progress["draw"]
        if progress["phase"] != "后验重建":
            observed.add((batch, draw))
        print(f"链批 {batch}/{progress['chain_batches']} · {progress['phase']} · "
              f"每链 {draw}/{progress['total_draws']} 步 ({progress['percent']}%)", flush=True)

    mmm, _ = fit(panel, replace(cfg, model=mc), target_accept=target_accept,
                 progress_callback=sampling_reporter(log_progress))
    for batch in range(1, batch_count + 1):
        # Meridian 在批次结束时也会报告末步，首步单独证明逐步回调实际执行。
        if (batch, 1) not in observed or (batch, total_steps) not in observed:
            raise RuntimeError(f"链批 {batch}/{batch_count} 缺少首步或末步的采样进度")
    sizes = mmm.inference_data.posterior.sizes
    if (sizes["chain"], sizes["draw"]) != (mc.n_chains, mc.n_keep):
        raise RuntimeError(f"短采样后验维度异常：{dict(sizes)}")
    print(f"短采样验证通过：{mc.n_chains} 条链，{batch_count} 批，每链保留 {mc.n_keep} 个样本", flush=True)


def worker(a):
    """单折工作进程：训练（或恢复存档）→ 核对预测公式 → 构造测试期输入 → 生成预测分布 → 按日、月、活动窗口评分。

    训练期的单品映射、常态价基准、变换参数都在切点处冻结，测试期销量不回流。"""
    import numpy as np
    import pandas as pd
    from promo.data import agg
    from promo.model import features
    from promo.simulate import forecasting
    from promo.model import fit as model
    from promo.data import preprocess
    from promo.config import Config, apply_spec
    folder = a.out / "models" / a.worker_cutoff
    folder.mkdir(parents=True, exist_ok=True)
    def stage(name, sampling=None):
        snapshot = {"cutoff": a.worker_cutoff, "stage": name, "worker_pid": os.getpid(), "updated_at": now()}
        detail = ""
        if sampling:
            snapshot["sampling"] = sampling
            detail = (f" {sampling['phase']} · 链批 {sampling['chain_batch']}/{sampling['chain_batches']}"
                      f" · 每链 {sampling['draw']}/{sampling['total_draws']} 步 ({sampling['percent']}%)")
            if "reconstructed" in sampling:
                detail += f" · 重建 {sampling['reconstructed']}/{sampling['reconstruction_batches']} 批"
        print(f"[{snapshot['updated_at']}] {a.worker_cutoff} {name}{detail}", flush=True)
        write_json(folder / "stage.json", snapshot)
    stage("读取输入")
    cfg = apply_spec(Config(), "v11")
    configure_variant(cfg, a.variant)
    cfg.runtime = runtime.options(a)
    runtime.initialize(cfg)
    cfg.source.data_dir = str(a.data_dir)
    tables = agg.load_tables(cfg, start="2024-01-01", end=a.worker_end, all_channels=True)
    cfg.scope.end = a.worker_cutoff
    if (folder / "checkpoint.json").exists():
        stage("恢复已保存模型")
        mmm, training, cfg = checkpoint_load(folder)
    else:
        stage("训练期预处理")
        pre = preprocess.build(tables, cfg)
        training = features.build(pre, tables, cfg)
        training.sku_map.to_csv(folder / "training_sku_map.csv", index=False)
        stage("MCMC 采样")
        callback = sampling_reporter(lambda progress: stage("MCMC 采样", progress))
        mmm, _ = model.fit(training, cfg, quick=a.quick, target_accept=a.target_accept,
                           progress_callback=callback)
        stage("保存模型恢复文件")
        checkpoint_save(folder, mmm, training, cfg)
    stage("预测公式对账")
    verified = forecasting.verify_prediction(mmm, training, cfg)
    write_json(folder / "prediction_verification.json", verified)
    stage("构造测试期已知输入")
    panel, coverage, unmatched = forecasting.build_prediction_panel(tables, training, cfg, a.worker_end)
    unmatched.to_csv(folder / "unmodeled_skus.csv", index=False)
    stage("分批生成预测分布")
    draws = forecasting.forecast_draws(mmm, training, panel, cfg, seed=7)
    n = len(training.dates)
    dates = panel.dates[n:]
    actual = panel.money["units"][:, n:]
    coverage["modeled_actual"] = panel.money["units"].sum(axis=0)
    denominator = coverage.modeled_actual + coverage.unmodeled_actual
    coverage["coverage_share"] = coverage.modeled_actual.div(denominator.where(denominator.gt(0)))
    naive = np.broadcast_to(training.money["units"][:, -28:].mean(1, keepdims=True), actual.shape)
    daily, unit_daily, monthly, scores = forecasting.summarize(draws, actual, dates, panel.units, naive)
    # 相似日校准只保留模型一半的响应，校准后的精度不能说明促销系数估得对不对。
    # 所以同时给出不做校准的原始预测指标，两组一起看。
    scores_raw = None
    if cfg.model.forecast_reference_days:
        import copy
        raw_cfg = copy.deepcopy(cfg)
        raw_cfg.model.forecast_reference_days = 0
        stage("生成未校准的对照预测")
        raw_draws = forecasting.forecast_draws(mmm, training, panel, raw_cfg, seed=7)
        raw_daily, _, _, scores_raw = forecasting.summarize(raw_draws, actual, dates, panel.units, naive)
        raw_daily.to_csv(folder / "daily_raw.csv", index=False)
        del raw_draws
    for name, df in [("daily", daily), ("unit_daily", unit_daily), ("monthly", monthly),
                     ("coverage", coverage.iloc[n:])]:
        df.to_csv(folder / f"{name}.csv", index=False)
    # 第一折与固定回测共享相同模型、样本和预测值。
    if a.worker_cutoff == "2025-12-31":
        keep = dates <= pd.Timestamp("2026-02-28")
        d, u, m, s = forecasting.summarize(draws[:, :, keep], actual[:, keep], dates[keep], panel.units, naive[:, keep])
        for name, df in [("first_daily", d), ("first_unit_daily", u), ("first_monthly", m)]:
            df.to_csv(folder / f"{name}.csv", index=False)
    stage("活动窗口评分")
    from promo.analysis.counterfactual import AGG, activity_masks
    meta = panel.act_meta.drop_duplicates("act_id").set_index("act_id")
    masks = activity_masks(panel)
    windows = [("", pd.Timestamp(a.worker_end))]
    if a.worker_cutoff == "2025-12-31":
        windows.append(("first_", pd.Timestamp("2026-02-28")))
        windows.append(("common_", pd.Timestamp("2026-08-31")))
    for prefix, last in windows:
        rows = []
        for aid, (mask, _) in masks.items():
            mask = mask[:, n:] & (dates <= last)[None, :]
            if aid in AGG or not mask.any():
                continue
            samples = draws[:, mask].sum(axis=1, dtype=np.float64)
            a_units = float(actual[mask].sum())
            rows.append(dict(act_id=aid, act_name=str(meta.loc[aid, "act_name"]), actual=a_units,
                             pred_mean=float(samples.mean()), pred_p10=float(np.quantile(samples, .1)),
                             pred_p90=float(np.quantile(samples, .9)),
                             in_80=bool(np.quantile(samples, .1) <= a_units <= np.quantile(samples, .9)),
                             err_pct=float(samples.mean() / a_units - 1) if a_units else None))
        pd.DataFrame(rows).to_csv(folder / f"{prefix}activity.csv", index=False)
    from promo.analysis.backtest import rhat_max
    rh = rhat_max(mmm)
    write_json(folder / "complete.json", {"cutoff": a.worker_cutoff, "test_end": a.worker_end,
                                          "train_days": n, "units": panel.units, "metrics": scores, "metrics_raw": scores_raw,
                                          "rhat_max": rh if np.isfinite(rh) else None, "quick": a.quick,
                                          "completed_at": now()})
    stage("本次拟合与预测完成")


def collect(root):
    """把四折的结果拼成两套口径：固定回测（首折预测 1–9 月）和滚动回测（每折预测其后两个月），并与上一版对比。"""
    import shutil
    import pandas as pd
    from promo.simulate.forecasting import metrics
    base = root / "models/2025-12-31"
    fixed = root / "fixed"
    rolling = root / "rolling"
    fixed.mkdir(exist_ok=True)
    rolling.mkdir(exist_ok=True)
    for name in ["daily", "unit_daily", "monthly", "activity", "coverage"]:
        shutil.copyfile(base / f"{name}.csv", fixed / f"{name}.csv")
    for name in ["daily", "unit_daily", "monthly"]:
        frames = [pd.read_csv(base / f"first_{name}.csv").assign(cutoff="2025-12-31")]
        for cutoff, _ in FOLDS[1:]:
            frames.append(pd.read_csv(root / "models" / cutoff / f"{name}.csv").assign(cutoff=cutoff))
        pd.concat(frames, ignore_index=True).to_csv(rolling / f"{name}.csv", index=False)
    for name in ["activity", "coverage"]:
        frames = []
        for cutoff, _ in FOLDS:
            prefix = "first_" if cutoff == FOLDS[0][0] and name == "activity" else ""
            p = root / "models" / cutoff / f"{prefix}{name}.csv"
            if p.stat().st_size > 1:
                frame = pd.read_csv(p)
                if cutoff == FOLDS[0][0] and "date" in frame:
                    frame = frame[frame.date <= "2026-02-28"]
                frames.append(frame.assign(cutoff=cutoff))
        if frames:
            pd.concat(frames, ignore_index=True).to_csv(rolling / f"{name}.csv", index=False)
    d = pd.read_csv(fixed / "daily.csv", parse_dates=["date"])
    u = pd.read_csv(fixed / "unit_daily.csv", parse_dates=["date"])
    rd = pd.read_csv(rolling / "daily.csv", parse_dates=["date"])
    ru = pd.read_csv(rolling / "unit_daily.csv", parse_dates=["date"])
    assert len(d) == 273 and len(rd) == 243 and not rd.date.duplicated().any()
    assert pd.DatetimeIndex(rd.date).equals(pd.date_range("2026-01-01", "2026-08-31"))
    common = d.date <= "2026-08-31"
    scores = {"fixed_jan_sep": metrics(d, u), "fixed_jan_aug": metrics(d[common], u[u.date <= "2026-08-31"]),
              "rolling_jan_aug": metrics(rd, ru)}
    for key, path in [("fixed_jan_sep", fixed / "activity.csv"),
                      ("fixed_jan_aug", base / "common_activity.csv"),
                      ("rolling_jan_aug", rolling / "activity.csv")]:
        if path.exists() and path.stat().st_size > 1:
            activities = pd.read_csv(path)
            scores[key]["act_window_mape"] = float(activities.err_pct.abs().mean())
            scores[key]["act_window_coverage80"] = float(activities.in_80.mean())
    write_json(root / "comparison.json", scores)
    compare_rolling_folds(root, rd, ru)
    from promo.analysis.validation_report import build
    build(root)


def compare_rolling_folds(root, daily, unit_daily):
    """所有指标都基于同一折建模范围，用日期和实际销量核对历史对照。"""
    import numpy as np
    import pandas as pd
    from promo.simulate.forecasting import metrics

    baseline_file = PREVIOUS_RUN / "rolling/daily.csv"
    baseline = pd.read_csv(baseline_file, parse_dates=["date"]) if baseline_file.is_file() else None
    rows = []
    for cutoff, current in daily.groupby("cutoff"):
        stats = metrics(current, unit_daily[unit_daily.cutoff.eq(cutoff)])
        previous_wape = np.nan
        if baseline is not None:
            previous = baseline[baseline.cutoff.eq(cutoff)].set_index("date").reindex(current.date)
            actual = current.actual.sum()
            if actual > 0 and np.allclose(current.actual, previous.actual, rtol=1e-9, atol=1e-6):
                previous_wape = (previous.pred_mean - previous.actual).abs().sum() / actual
        rows.append(dict(cutoff=cutoff, **stats, previous_wape_daily_total=previous_wape))
    pd.DataFrame(rows).to_csv(root / "rolling/comparison_by_fold.csv", index=False)


def gpu_status():
    """nvidia-smi 的 GPU 利用率和显存；取不到时返回 unavailable。"""
    try:
        return subprocess.check_output(["nvidia-smi", "--query-gpu=utilization.gpu,memory.used,memory.total",
                                        "--format=csv,noheader,nounits"], text=True, timeout=5).strip()
    except (OSError, subprocess.SubprocessError):
        return "unavailable"


def status(root):
    """读取进度文件，补上心跳年龄，并判断进程是否仍在本机存活。"""
    p = Path(root) / "progress.json"
    if not p.exists():
        return {"state": "not_started", "out": str(root)}
    value = json.loads(p.read_text())
    heartbeat = datetime.fromisoformat(value["updated_at"])
    value["heartbeat_age_seconds"] = round((datetime.now(timezone.utc) - heartbeat).total_seconds())
    if value.get("host") and value["host"] != socket.gethostname():
        value["observed_state"] = "remote_snapshot"
    elif value.get("state") == "running":
        try:
            os.kill(value["pid"], 0)
        except ProcessLookupError:
            value["observed_state"] = "interrupted"
        except PermissionError:
            value["observed_state"] = "process_not_accessible"
    return value


def supervisor(a):
    """调度进程：加锁、记录输入和代码指纹，然后按顺序为每个切点启动一个 worker 并持续写进度；全部完成后汇总并出报告。"""
    import fcntl
    root = a.out
    root.mkdir(parents=True, exist_ok=True)
    lock = (root / "run.lock").open("w")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    if git("branch", "--show-current") != BRANCH:
        raise RuntimeError(f"正式运行必须检出分支 {BRANCH}")
    inputs = {p.name: digest(p) for p in sorted(a.data_dir.iterdir()) if p.is_file()}
    code = {str(p.relative_to(ROOT)): digest(p) for p in sorted(Path(__file__).resolve().parents[1].rglob("*.py"))}
    packages = {d.metadata["Name"]: d.version for d in importlib.metadata.distributions()}
    identity = {"input_sha256": inputs, "source_sha256": code, "quick": a.quick,
                "mcmc": [4, 1000, 1000, 1000], "seed": 7, "scope": "all_channels",
                "target_accept": a.target_accept, "variant": a.variant,
                "runtime": vars(runtime.options(a)), "packages": packages}
    signature = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
    manifest_path = root / "run_manifest.json"
    if manifest_path.exists():
        if json.loads(manifest_path.read_text())["signature"] != signature:
            raise RuntimeError("已有运行的代码、输入或参数不同；请使用新的输出目录")
    else:
        write_json(manifest_path, {**identity, "signature": signature, "branch": BRANCH,
                                   "code_commit": git("rev-parse", "HEAD"), "python": sys.executable,
                                   "folds": FOLDS, "created_at": now()})
    start = time.time()
    progress = {"state": "running", "pid": os.getpid(), "host": socket.gethostname(), "branch": BRANCH, "started_at": now(),
                "total_fits": 4, "completed_fits": 0, "target_accept": a.target_accept, "sampling": None}
    def publish(**values):
        progress.update(values, updated_at=now(), elapsed_seconds=round(time.time() - start), gpu=gpu_status())
        write_json(root / "progress.json", progress)
    try:
        for i, (cutoff, end) in enumerate(FOLDS):
            folder = root / "models" / cutoff
            folder.mkdir(parents=True, exist_ok=True)
            if (folder / "complete.json").exists():
                completed = json.loads((folder / "complete.json").read_text())
                if completed["quick"] != a.quick or completed["test_end"] != end:
                    raise RuntimeError("已完成折的参数不同")
                publish(completed_fits=i + 1, stage="复用已完成结果", cutoff=cutoff)
                continue
            log = folder / "worker.log"
            args = [sys.executable, "-u", "-m", "promo.analysis.formal_run", "worker", "--out", str(root),
                    "--data-dir", str(a.data_dir), "--worker-cutoff", cutoff, "--worker-end", end,
                    "--device", a.device, "--precision", a.precision, "--work-dir", str(a.work_dir),
                    "--target-accept", str(a.target_accept), "--variant", a.variant,
                    "--chain-batch", str(a.chain_batch)]
            if a.quick:
                args.append("--quick")
            publish(stage="启动拟合", cutoff=cutoff, test_end=end, completed_fits=i, sampling=None)
            with log.open("a") as f:
                process = subprocess.Popen(args, stdout=f, stderr=subprocess.STDOUT)
                while process.poll() is None:
                    stage_path = folder / "stage.json"
                    snapshot = json.loads(stage_path.read_text()) if stage_path.exists() else {}
                    if snapshot.get("worker_pid") != process.pid:
                        snapshot = {}
                    tail = log.read_text(errors="replace").splitlines()[-4:]
                    publish(stage=snapshot.get("stage", "启动拟合"), sampling=snapshot.get("sampling"),
                            worker_pid=process.pid, recent_log=tail)
                    time.sleep(10)
            if process.returncode:
                raise RuntimeError(f"训练截止 {cutoff} 的任务退出 {process.returncode}；详见 {log}")
            publish(completed_fits=i + 1, stage="本折完成", sampling=None)
        publish(stage="汇总两种回测并生成报告")
        collect(root)
        if not a.quick:
            from promo.analysis.formal_report import generate
            publish(stage="生成含四折回测的正式报告")
            generate(root, a.data_dir)
        publish(state="complete", stage="完成", report=str(root / "report.html"))
    except BaseException as exc:
        publish(state="failed", stage="停止并保留诊断", error=str(exc))
        raise
    finally:
        lock.close()


def main():
    """命令行入口。run 启动整个队列；worker 由调度进程调用；status / watch 查看进度；check / check-sampling 做启动前检查。"""
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("action", choices=["run", "worker", "status", "watch", "path", "check", "check-sampling"],
                    nargs="?", default="run")
    ap.add_argument("--out", type=Path)
    ap.add_argument("--variant", choices=VARIANTS, default="combined")
    ap.add_argument("--target-accept", type=float, default=.97, help="NUTS 步长适配的目标接受概率")
    ap.add_argument("--data-dir", type=Path, default=Path(__file__).resolve().parents[2] / AGG_DATA_DIR)
    ap.add_argument("--worker-cutoff")
    ap.add_argument("--worker-end")
    ap.add_argument("--quick", action="store_true")
    runtime.add_arguments(ap)
    a = ap.parse_args()
    a.out = (a.out or DEFAULT_OUT.with_name(f"rolling_optimization_{a.variant}")).resolve()
    if a.action == "path":
        print(a.out)
        return
    if not 0 < a.target_accept < 1:
        ap.error("--target-accept 必须大于 0、小于 1")
    if a.action in ("status", "watch"):
        while True:
            print(json.dumps(status(a.out), ensure_ascii=False, indent=2), flush=True)
            if a.action == "status":
                return
            time.sleep(10)
    else:
        runtime.configure_environment(runtime.options(a))
        if a.action in ("check", "check-sampling"):
            preflight(a)
        elif a.action == "worker":
            worker(a)
        else:
            supervisor(a)


if __name__ == "__main__":
    main()
