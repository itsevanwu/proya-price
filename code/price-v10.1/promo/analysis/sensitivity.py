"""广告设定敏感性：促销增量的结论是否依赖“广告怎么进模型”。

    python -m promo.analysis.sensitivity --source agg --out ./result/sensitivity
    python -m promo.analysis.sensitivity --source synth --quick --out ./result/sensitivity_synth

为什么要做
----------
模型里广告只是控制项，我们关心的是促销系数。但广告花费常随当天成交量变动（效果类投放尤其如此），
这样的变量是销量的结果而不是原因：把它放进模型，会把一部分促销带来的销量“解释掉”；
不放，广告与促销同步加码的部分又会算到促销头上。数据本身分不清两者，所以三种设定都跑一遍：

    none     不放广告              → 促销增量的上界（广告的功劳也算给了促销）
    control  广告作简单控制变量    → 中间
    media    Adstock + Hill（默认）→ 促销增量的下界（形式最灵活，吸收得最多）

三者接近，说明结论对广告的处理方式不敏感，可以放心用；差得多，就要靠停投实验来定。
每次正式训练都应附上这张对照表。

输出
----
out/<设定>/                各设定的完整结果目录（与主流程相同）
out/sensitivity_summary.csv  三种设定并排：合计增量件数与利润（含区间）、各促销系数
"""
from __future__ import annotations

import argparse
from pathlib import Path

import pandas as pd

AD_MODES = ("none", "control", "media")
TOTAL_ROW = "ALL_EXECUTED"


def collate(dirs: dict[str, Path]) -> pd.DataFrame:
    """把若干结果目录的关键数字并排成一张表。dirs：设定名 → 结果目录。

    每个设定一行：全部活动合计的增量件数、增量利润（均值与 80% 区间）、盈利概率，
    以及每个促销变量的系数均值（列名 coef_变量名）。
    最后追加一行“相对差距”：各列（最大 − 最小）÷ 平均值的绝对值，用来一眼看出哪个量最不稳。
    """
    rows = []
    for name, folder in dirs.items():
        act = pd.read_csv(Path(folder) / "activity_incremental.csv")
        total = act[act["act_id"].eq(TOTAL_ROW)].iloc[0]
        row = {"设定": name}
        for col in ("incr_units_mean", "incr_units_p10", "incr_units_p90",
                    "incr_profit_mean", "incr_profit_p10", "incr_profit_p90", "p_profit_positive"):
            row[col] = float(total[col])
        coef = pd.read_csv(Path(folder) / "nonmedia_coef.csv")
        row.update({f"coef_{v}": float(m) for v, m in zip(coef["variable"], coef["mean"])})
        rows.append(row)
    table = pd.DataFrame(rows)
    numeric = table.drop(columns="设定")
    spread = (numeric.max() - numeric.min()) / numeric.mean().abs().clip(lower=1e-12)
    return pd.concat([table, pd.DataFrame([{"设定": "相对差距", **spread.to_dict()}])], ignore_index=True)


def verdict(table: pd.DataFrame, tolerance: float = 0.15) -> str:
    """一句话结论：合计增量件数在各设定之间的相对差距是否在容忍范围内。"""
    spread = float(table.loc[table["设定"].eq("相对差距"), "incr_units_mean"].iloc[0])
    if spread <= tolerance:
        return f"合计增量件数在各广告设定之间相差 {spread:.0%}，不超过 {tolerance:.0%}：结论对广告的处理方式不敏感。"
    return (f"合计增量件数在各广告设定之间相差 {spread:.0%}，超过 {tolerance:.0%}："
            "促销增量依赖广告设定，汇报时应给出区间（none 为上界、media 为下界），并考虑用停投实验校准。")


def main(argv=None):
    """命令行入口：依次用三种广告设定跑主流程，再汇总。除 --out、--modes 外的参数原样传给主流程。"""
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", required=True, help="输出根目录；每个设定一个子目录")
    ap.add_argument("--modes", default=",".join(AD_MODES), help="要跑的广告设定，逗号分隔")
    args, passthrough = ap.parse_known_args(argv)
    for banned in ("--ad-mode", "--checks-only"):
        if banned in passthrough:
            raise SystemExit(f"{banned} 由本脚本控制，不要传入")
    from promo import pipeline

    root = Path(args.out)
    dirs = {}
    for mode in [m.strip() for m in args.modes.split(",") if m.strip()]:
        if mode not in AD_MODES:
            raise SystemExit(f"未知广告设定 {mode}")
        dirs[mode] = root / mode
        if (dirs[mode] / "activity_incremental.csv").exists():
            print(f"[{mode}] 已有结果，跳过建模")
            continue
        # 力度响应曲线与本对照无关，跳过以节省时间
        pipeline.main([*passthrough, "--ad-mode", mode, "--out", str(dirs[mode]), "--skip-curves"])
    table = collate(dirs)
    table.to_csv(root / "sensitivity_summary.csv", index=False, encoding="utf-8-sig")
    print(table.round(4).to_string(index=False))
    print(verdict(table))


if __name__ == "__main__":
    from promo import runtime
    runtime.bootstrap()
    main()
