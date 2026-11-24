"""固定与滚动回测的离线报告；直接读取已保存的逐日及逐月指标。"""
from __future__ import annotations

import html
import json
from pathlib import Path

import pandas as pd


def build(root):
    import plotly.graph_objects as go
    from plotly.offline import get_plotlyjs
    root = Path(root)
    fixed = pd.read_csv(root / "fixed/daily.csv", parse_dates=["date"])
    rolling = pd.read_csv(root / "rolling/daily.csv", parse_dates=["date"])
    metrics = json.loads((root / "comparison.json").read_text())
    manifest = json.loads((root / "run_manifest.json").read_text())
    sections = []
    for key, title, total in [("fixed", "固定模型：2026 年 1–9 月", fixed),
                               ("rolling", "双月滚动：2026 年 1–8 月", rolling)]:
        detail = pd.read_csv(root / key / "unit_daily.csv", parse_dates=["date"])
        fig = go.Figure()
        labels = ["全部建模单元", *sorted(detail.unit.unique())]
        for label in labels:
            d = total if label == labels[0] else detail[detail.unit.eq(label)]
            visible = label == labels[0]
            for name, column, color in [("80% 上限", "pred_p90", "#dce6f2"),
                                         ("80% 下限", "pred_p10", "#dce6f2"),
                                         ("模型预测", "pred_mean", "#2861a5"),
                                         ("实际销量", "actual", "#1c292e"),
                                         ("朴素预测", "naive", "#a2a8aa")]:
                fig.add_trace(go.Scatter(x=d.date, y=d[column], name=name, visible=visible,
                                        mode="lines", line=dict(color=color, width=0 if "限" in name else 1.4),
                                        fill="tonexty" if name == "80% 下限" else None,
                                        fillcolor="rgba(40,97,165,.12)", showlegend="限" not in name))
        buttons = [dict(label=label, method="update", args=[{"visible": [j // 5 == i for j in range(5 * len(labels))]}])
                   for i, label in enumerate(labels)]
        fig.update_layout(height=480, hovermode="x unified", template="plotly_white",
                          margin=dict(t=55, r=20, b=35, l=60), yaxis_title="净销量（件）",
                          updatemenus=[dict(buttons=buttons, direction="down", x=0, y=1.15)])
        monthly = pd.read_csv(root / key / "monthly.csv")
        monthly["bias"] = monthly.bias.map(lambda x: f"{x:+.1%}" if pd.notna(x) else "—")
        for c in ["actual", "pred_mean", "pred_p10", "pred_p90"]:
            monthly[c] = monthly[c].map(lambda x: f"{x:,.0f}")
        monthly = monthly.rename(columns={"month": "月份", "actual": "实际件数", "pred_mean": "预测件数",
                                          "pred_p10": "80% 区间下限", "pred_p90": "80% 区间上限", "bias": "高估 / 低估"})
        sections.append(f"<section><h2>{title}</h2>" + fig.to_html(full_html=False, include_plotlyjs=False) +
                        "<h3>月度对照</h3>" + monthly.to_html(index=False, border=0) + "</section>")
    rows = []
    names = {"fixed_jan_sep": "固定回测 1–9 月", "fixed_jan_aug": "固定回测 1–8 月",
             "rolling_jan_aug": "滚动回测 1–8 月"}
    columns = {"mape_daily_total": "每日总量误差 MAPE", "wmape_unit_day": "单元日误差 WMAPE",
               "bias_total": "整体高估 / 低估", "coverage80_daily_total": "80% 区间覆盖率",
               "naive_mape_daily_total": "朴素预测误差", "r2_daily_total": "拟合度 R²", "days": "测试天数",
               "act_window_mape": "活动窗口误差", "act_window_coverage80": "活动区间覆盖率"}
    for name, values in metrics.items():
        if isinstance(values, dict):
            row = {"范围": names.get(name, name)}
            for key, value in values.items():
                row[columns.get(key, key)] = ("—" if value is None else str(value) if key == "days" else
                                               f"{value:.3f}" if key == "r2_daily_total" else f"{value:.1%}")
            rows.append(row)
    table = pd.DataFrame(rows).to_html(index=False, border=0)
    body = f"""<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>2026 固定与滚动销量回测</title>
<style>body{{font:15px/1.7 system-ui,sans-serif;color:#243238;background:#f6f7f6;margin:0}}main{{max-width:1280px;margin:auto;padding:48px 32px}}h1{{font-size:30px}}h2{{margin-top:0}}section{{background:white;padding:28px;margin:28px 0;overflow:auto}}table{{border-collapse:collapse;font-size:13px;width:100%}}th,td{{text-align:right;padding:9px 12px;border-bottom:1px solid #e3e8e7}}th{{background:#edf1f1}}p{{max-width:1050px}}code{{font-size:12px}}.note{{color:#596a70}}</style>
<script>{get_plotlyjs()}</script><main><h1>2026 年固定与双月滚动回测</h1>
<p>初始训练：2024-01-01 至 2025-12-31。全部渠道，主赠映射与 ERP num 计件口径。
测试期真实优惠、赠品、排期与投放作为已知输入；测试期销量只参与评分。长期趋势按训练末段延伸。</p>
<p class="note">固定模型覆盖 1–9 月；滚动模型覆盖 1–8 月，每两个月纳入真实数据重新训练。
第一折复用固定模型的 1–2 月预测。区间来自后验预测样本，月度区间先汇总每个样本再取分位数。
新增且无法映射到训练单元的销量另见 coverage.csv，不隐含计入预测总量。</p>
<p><code>分支：{html.escape(manifest['branch'])}<br>代码提交：{html.escape(manifest['code_commit'])}</code></p>
<section><h2>误差对比</h2>{table}<p class="note">误差越小越好；高估为正、低估为负。80% 区间覆盖率是实际销量落入预测区间的日期占比。</p></section>
{''.join(sections)}<p class="note">本报告是给定历史实际业务输入的销量回测，不代表事前未知预算条件下的预测。</p></main></html>"""
    output = root / "report.html"
    output.write_text(body, encoding="utf-8")
    return output
