"""MaxCompute 汇总数据导出。入口：python -m promo.data.fetch。"""
import argparse
import calendar
import csv
import ctypes
from dataclasses import asdict
from datetime import date, datetime, timedelta, timezone
import fcntl
import json
import os
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory

from promo.data.fetch import mc_sql
from promo.data.fetch.config import Config

DAY = timedelta(days=1)
DEFAULT_CONFIG = Path(__file__).with_name("config.toml")


def chunks(start, end, mode):
    """把日期范围切成块：按月、半月或周。返回 [(起, 止), ...]，两端都含。"""
    first, last = date.fromisoformat(start), date.fromisoformat(end)
    while first <= last:
        if mode == "week":
            stop = first + 6 * DAY
        elif mode == "half" and first.day <= 15:
            stop = first.replace(day=15)
        else:
            stop = first.replace(day=calendar.monthrange(first.year, first.month)[1])
        stop = min(stop, last)
        yield first.isoformat(), stop.isoformat()
        first = stop + DAY


def ranges(cfg, name):
    """某个查询要执行的日期块；维表类查询不切块。"""
    if mc_sql.QUERIES[name][1]:
        return chunks(cfg.start, cfg.end, cfg.chunk)
    return [(cfg.start, cfg.end)]


def sql_for(cfg, name, start, end):
    """渲染某个查询在给定日期块上的 SQL（分区条件随日期块变化）。"""
    return mc_sql.QUERIES[name][0](cfg.for_dates(start, end), start, end)


def render(cfg, out, names):
    """只生成 SQL 文件不执行，用于离线预览或在 DataWorks 手动执行。"""
    out.mkdir(parents=True, exist_ok=True)
    for name in names:
        folder = out / name
        folder.mkdir(parents=True, exist_ok=True)
        for start, end in ranges(cfg, name):
            (folder / f"{start}_{end}.sql").write_text(sql_for(cfg, name, start, end) + ";\n", encoding="utf-8")

    manifest = manifest_for(cfg, names)
    (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")


def connect():
    """用环境变量里的凭证连接 MaxCompute。凭证不进仓库。"""
    from odps import ODPS
    return ODPS(os.environ["ODPS_ACCESS_ID"], os.environ["ODPS_ACCESS_KEY"],
                project=os.environ["ODPS_PROJECT"], endpoint=os.environ["ODPS_ENDPOINT"])


def read_blocks(client, cfg, name, start, end):
    """执行一个日期块的查询。结果达到行数上限时把日期对半拆开重查，直到每块都低于上限。"""
    instance = client.execute_sql(sql_for(cfg, name, start, end))
    with instance.open_reader(tunnel=False) as reader:
        rows = [row.values for row in reader]
        # SQL Result 的 CSV 即使没有数据行，也提供表头。
        columns = next(csv.reader(reader.raw.splitlines()[:1]))
    if len(rows) < cfg.max_rows:
        yield columns, rows, f"{start}_{end}"
        return
    if not mc_sql.QUERIES[name][1] or start == end:
        raise ValueError(f"{name} {start}~{end} 达到结果行数上限，无法按日期继续拆分")
    a, b = date.fromisoformat(start), date.fromisoformat(end)
    mid = a + (b - a) // 2
    yield from read_blocks(client, cfg, name, start, mid.isoformat())
    yield from read_blocks(client, cfg, name, (mid + DAY).isoformat(), end)


def write_table(client, cfg, destination, name):
    """把一个查询的全部日期块写进同一个 CSV，每行末尾带上所属分块 _chunk。"""
    header, count = None, 0
    with destination.open("w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        for a, b in ranges(cfg, name):
            for columns, rows, label in read_blocks(client, cfg, name, a, b):
                if header is None:
                    header = columns
                    writer.writerow([*header, "_chunk"])
                if columns != header:
                    raise ValueError(f"{name} 分块字段不一致")
                writer.writerows([*row, label] for row in rows)
                count += len(rows)
                print(f"{name} {label}  {len(rows)} 行", flush=True)
    return count


def publish(stage, out):
    """用原子交换把新结果目录换上去：中途中断时，读者看到的要么是旧的完整结果，要么是新的。"""
    if not out.exists():
        stage.rename(out)
        return
    # Linux 原子交换两个目录；中断前后，读者只能看到一份完整结果。
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.renameat2(-100, os.fsencode(stage), -100, os.fsencode(out), 2) != 0:
        err = ctypes.get_errno()
        raise OSError(err, os.strerror(err), str(out))


def manifest_for(cfg, names):
    """生成取数清单：日期、源表、口径设定、导出了哪些结果。建模时据此核对口径。"""
    settings = asdict(cfg)
    for key in ("chunk", "max_rows", "out"):
        settings.pop(key)
    settings["order_quantity_version"] = mc_sql.ORDER_QUANTITY_VERSION
    settings.update(quantity_basis="order_main_code_positions", refund_basis="orders.refund_status=5",
                    paid_basis="orders.share_amount")
    if cfg.live_date_basis == "live_date":
        settings.pop("live_date_basis")  # 兼容使用旧版逐日排期生成的取数清单。
    if not cfg.erp_scoped_snapshot:
        settings.pop("erp_scoped_snapshot")  # 旧版配置可继续增量刷新既有 CSV。
    settings["project"] = os.environ.get("ODPS_PROJECT")
    settings["endpoint"] = os.environ.get("ODPS_ENDPOINT")
    return dict(schema_version=1, start=cfg.start, end=cfg.end, chunk=cfg.chunk,
                tables=cfg.tables, settings=settings, results=list(names),
                live_source=cfg.tables.get(cfg.live_source_key), live_date_basis=cfg.live_date_basis)


def fetch(cfg, out, names):
    """完整取数：加锁 → 在临时目录里逐表导出 → 全部成功后才发布。--only 时保留同口径的其他结果。"""
    out = out.resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    manifest = manifest_for(cfg, names)
    with (out.parent / f".{out.name}.fetch.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        with TemporaryDirectory(dir=out.parent, prefix=f".{out.name}.fetch-") as temp:
            stage = Path(temp) / "data"
            stage.mkdir()
            counts = {}
            all_names = mc_sql.available(cfg)
            if out.exists():
                old_file = out / "manifest.json"
                old = json.loads(old_file.read_text()) if old_file.exists() else {}
                keep = set(mc_sql.QUERIES) - set(names) if names != all_names else set()
                kept = {n for n in keep if (out / f"{n}.csv").exists() or (out / n).is_dir()}
                # 明细输入目录也可能含 products.csv、promotions.csv；它们不是旧汇总。
                raw_inputs = (out / "orders.csv").is_file() and not (out / "sku_day.csv").exists()
                tracked = kept.intersection(old.get("rows", {})) if raw_inputs else kept
                if tracked and old.get("settings") != manifest["settings"]:
                    raise ValueError("部分刷新会混入不同口径的数据，请另选 --out 或刷新整批")
                counts.update({n: old["rows"][n] for n in tracked if n in old.get("rows", {})})
                # 保留用户放在数据目录里的其他文件（如坑位费 CSV）。
                for path in out.iterdir():
                    result_name = path.stem if path.suffix == ".csv" else path.name
                    if path.name == "manifest.json" or (result_name in mc_sql.QUERIES and result_name not in kept):
                        continue
                    target = stage / path.name
                    if path.is_dir() and not path.is_symlink():
                        shutil.copytree(path, target, symlinks=True)
                    else:
                        shutil.copy2(path, target, follow_symlinks=False)
            client = connect()
            for name in names:
                counts[name] = write_table(client, cfg, stage / f"{name}.csv", name)
            manifest.update(rows=counts, results=list(counts), fetched_at=datetime.now(timezone.utc).isoformat())
            (stage / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
            publish(stage, out)


def main(argv=None):
    """命令行入口：python -m promo.data.fetch [--start --end --out --only --render-only]。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    for key in ("start", "end", "out"):
        parser.add_argument("--" + key)
    parser.add_argument("--chunk", choices=("month", "half", "week"))
    parser.add_argument("--render-only", action="store_true")
    parser.add_argument("--only", help="逗号分隔的结果名，例如 sku_day,checks")
    args = parser.parse_args(argv)
    cfg = Config.load(args.config, {k: getattr(args, k) for k in ("start", "end", "out", "chunk")})
    available = mc_sql.available(cfg)
    selected = available if args.only is None else [s.strip() for s in args.only.split(",")]
    if set(selected) - set(available):
        parser.error(f"未知或不可用的结果。可选值：{', '.join(available)}")
    names = [n for n in available if n in selected]
    if args.render_only:
        render(cfg, Path(args.out or "./input/sql_rendered"), names)
    else:
        fetch(cfg, Path(cfg.out), names)


if __name__ == "__main__":
    main()
