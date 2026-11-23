"""从 MaxCompute 拉汇总结果到本地（只读查询，每次结果 ≤ 1 万行）。

两种用法：
1) 自动（本机装了 pyodps 并能连 MaxCompute）：
     pip install pyodps
     export ODPS_ACCESS_ID=... ODPS_ACCESS_KEY=... ODPS_PROJECT=... ODPS_ENDPOINT=...
     python -m proya_mmm.fetch_mc --out ./data_agg
   按月切块执行，结果达到 1 万行上限时自动把这一块对半再切；全部写到 data_agg/<name>.csv。

2) 手动（只能在 DataWorks / MaxCompute 控制台里跑 SQL）：
     python -m proya_mmm.fetch_mc --render-only --out ./sql_rendered
   生成 sql_rendered/<name>/<起始日>_<结束日>.sql，逐个在控制台执行，把结果另存为
   data_agg/<name>/<起始日>_<结束日>.csv（文件夹里的 CSV 会被自动拼起来）。

然后本地：
     python -m proya_mmm.run_pipeline --source agg --data-dir ./data_agg --checks-only --out ./out
"""
from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path

import pandas as pd

from . import mc_sql
from .config import Config


def chunks(start: str, end: str, how: str) -> list[tuple[str, str]]:
    s, e = pd.Timestamp(start), pd.Timestamp(end)
    out = []
    cur = s
    while cur <= e:
        if how == "week":
            nxt = cur + pd.Timedelta(days=6)
        elif how == "half":
            nxt = cur.replace(day=15) if cur.day < 15 else (cur + pd.offsets.MonthEnd(0))
        else:
            nxt = cur + pd.offsets.MonthEnd(0)
        nxt = min(nxt, e)
        out.append((cur.strftime("%Y-%m-%d"), nxt.strftime("%Y-%m-%d")))
        cur = nxt + pd.Timedelta(days=1)
    return out


def render(cfg: Config, out: Path) -> int:
    n = 0
    for name in mc_sql.available(cfg):
        fn, chunked, _ = mc_sql.QUERIES[name]
        d = out / name
        d.mkdir(parents=True, exist_ok=True)
        parts = chunks(cfg.scope.start, cfg.scope.end, cfg.mc.chunk) if chunked else [(cfg.scope.start, cfg.scope.end)]
        for a, b in parts:
            (d / f"{a}_{b}.sql").write_text(fn(cfg, a, b) + ";\n", encoding="utf-8")
            n += 1
    return n


class Runner:
    def __init__(self, cfg: Config):
        from odps import ODPS  # pip install pyodps
        self.cfg = cfg
        self.o = ODPS(os.environ["ODPS_ACCESS_ID"], os.environ["ODPS_ACCESS_KEY"],
                      project=os.environ["ODPS_PROJECT"], endpoint=os.environ["ODPS_ENDPOINT"])

    def query(self, sql: str) -> pd.DataFrame:
        inst = self.o.execute_sql(sql)
        # 没有下载权限时不能走 tunnel，结果最多 1 万行
        rows, cols = [], None
        with inst.open_reader(tunnel=False) as r:
            for rec in r:
                if cols is None:
                    cols = [c.name for c in rec._columns]
                rows.append(list(rec.values))
        return pd.DataFrame(rows, columns=cols)

    def run(self, name: str, a: str, b: str, depth: int = 0) -> pd.DataFrame:
        fn, chunked, _ = mc_sql.QUERIES[name]
        df = self.query(fn(self.cfg, a, b))
        if len(df) >= self.cfg.mc.max_rows:
            if not chunked or a == b or depth > 6:
                raise RuntimeError(f"{name} {a}~{b} 结果达到 {self.cfg.mc.max_rows} 行上限，可能被截断，且无法再切分")
            mid = pd.Timestamp(a) + (pd.Timestamp(b) - pd.Timestamp(a)) / 2
            m1 = mid.strftime("%Y-%m-%d")
            m2 = (mid + pd.Timedelta(days=1)).strftime("%Y-%m-%d")
            print(f"    {name} {a}~{b} 达到上限，切成 {a}~{m1} 和 {m2}~{b}")
            return pd.concat([self.run(name, a, m1, depth + 1), self.run(name, m2, b, depth + 1)], ignore_index=True)
        return df


def fetch(cfg: Config, out: Path, only: list[str] | None = None):
    rn = Runner(cfg)
    out.mkdir(parents=True, exist_ok=True)
    t0 = time.time()
    for name in mc_sql.available(cfg):
        if only and name not in only:
            continue
        _, chunked, _ = mc_sql.QUERIES[name]
        parts = chunks(cfg.scope.start, cfg.scope.end, cfg.mc.chunk) if chunked else [(cfg.scope.start, cfg.scope.end)]
        dfs = []
        for a, b in parts:
            df = rn.run(name, a, b)
            df["_chunk"] = f"{a}_{b}"
            dfs.append(df)
            print(f"[{time.time() - t0:.0f}s] {name} {a}~{b}: {len(df)} 行")
        pd.concat(dfs, ignore_index=True).to_csv(out / f"{name}.csv", index=False, encoding="utf-8-sig")
    (out / "manifest.json").write_text(json.dumps(dict(start=cfg.scope.start, end=cfg.scope.end, chunk=cfg.mc.chunk,
                                                       tables=cfg.mc.tables, fetched_at=pd.Timestamp.now().isoformat()),
                                                  ensure_ascii=False, indent=1), encoding="utf-8")


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="./data_agg")
    ap.add_argument("--start")
    ap.add_argument("--end")
    ap.add_argument("--render-only", action="store_true", help="只生成 SQL 文件，不执行")
    ap.add_argument("--chunk", choices=["month", "half", "week"])
    ap.add_argument("--only", help="只拉这些结果，逗号分隔，如 sku_day,checks")
    a = ap.parse_args(argv)
    cfg = Config()
    if a.start:
        cfg.scope.start = a.start
    if a.end:
        cfg.scope.end = a.end
    if a.chunk:
        cfg.mc.chunk = a.chunk
    out = Path(a.out)
    if a.render_only:
        n = render(cfg, out)
        print(f"已生成 {n} 个 SQL 文件到 {out}；执行后把结果存成 data_agg/<name>/<起始日>_<结束日>.csv")
        return
    fetch(cfg, out, [x.strip() for x in a.only.split(",")] if a.only else None)
    print(f"完成。下一步：python -m proya_mmm.run_pipeline --source agg --data-dir {out} --checks-only --out ./out")


if __name__ == "__main__":
    main()
