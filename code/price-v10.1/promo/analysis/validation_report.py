"""固定和滚动回测的交互图，可嵌入正式报告。"""
from __future__ import annotations

import html
import json
from pathlib import Path

import pandas as pd


MODEL_WINDOWS = [
    ("V1", "2025-12-31", "2026-01-01", "2026-02-28"),
    ("V2", "2026-02-28", "2026-03-01", "2026-04-30"),
    ("V3", "2026-04-30", "2026-05-01", "2026-06-30"),
    ("V4", "2026-06-30", "2026-07-01", "2026-08-31"),
]


def _daily_chart(total, detail):
    """图：回测期每日实际 vs 预测，可在全部单元和单个单元之间切换。"""
    import plotly.graph_objects as go

    fig = go.Figure()
    labels = ["全部建模单元", *sorted(detail.unit.unique())]
    for index, label in enumerate(labels):
        data = total if index == 0 else detail[detail.unit.eq(label)]
        data = data.sort_values("date")
        visible = index == 0
        error = data.pred_mean - data.actual
        rate = error.div(data.actual.where(data.actual.ne(0)))
        tooltip = [
            f"实际 {a:,.0f} 件<br>预测 {p:,.0f} 件<br>偏差 {e:+,.0f} 件"
            f"<br>偏差比例 {r:+.1%}<br>80% 区间 {lo:,.0f}–{hi:,.0f} 件"
            if pd.notna(r) else
            f"实际 0 件<br>预测 {p:,.0f} 件<br>偏差 {e:+,.0f} 件"
            f"<br>80% 区间 {lo:,.0f}–{hi:,.0f} 件"
            for a, p, e, r, lo, hi in zip(data.actual, data.pred_mean, error, rate, data.pred_p10, data.pred_p90)
        ]
        fig.add_trace(go.Scatter(
            x=data.date, y=data.pred_p90, name="区间上限", visible=visible, mode="lines",
            line=dict(width=0), showlegend=False, hoverinfo="skip",
        ))
        fig.add_trace(go.Scatter(
            x=data.date, y=data.pred_p10, name="80% 预测区间", visible=visible, mode="lines",
            line=dict(width=0), fill="tonexty", fillcolor="rgba(40,97,165,.14)", hoverinfo="skip",
        ))
        fig.add_trace(go.Scatter(
            x=data.date, y=data.actual, name="实际销量", visible=visible, mode="lines+markers",
            marker=dict(size=3), line=dict(color="#1c292e", width=1.5), hoverinfo="skip",
        ))
        fig.add_trace(go.Scatter(
            x=data.date, y=data.pred_mean, name="模型预测", visible=visible, mode="lines+markers",
            marker=dict(size=3), line=dict(color="#2861a5", width=1.6), customdata=tooltip,
            hovertemplate="%{customdata}<extra></extra>",
        ))
        fig.add_trace(go.Scatter(
            x=data.date, y=data.naive, name="朴素预测", visible=visible, mode="lines",
            line=dict(color="#878f94", dash="dot"), hovertemplate="%{y:,.0f} 件<extra>朴素预测</extra>",
        ))
    buttons = [
        dict(label=label, method="update", args=[{"visible": [j // 5 == i for j in range(5 * len(labels))]}])
        for i, label in enumerate(labels)
    ]
    fig.update_layout(
        height=460, hovermode="x unified", dragmode="zoom", yaxis_title="净销量（件）",
        xaxis=dict(hoverformat="%Y-%m-%d", tickformat="%m-%d", rangeslider=dict(visible=True, thickness=.08)),
        legend=dict(orientation="h", x=1, xanchor="right", y=1.10),
        updatemenus=[dict(buttons=buttons, direction="down", x=0, y=1.16)],
    )
    return fig


def _comparison(root):
    """表：本次与上一版在固定回测、滚动回测上的各项指标对比。"""
    scores = json.loads((root / "comparison.json").read_text())
    names = {"fixed_jan_sep": "固定回测 1–9 月", "fixed_jan_aug": "固定回测 1–8 月",
             "rolling_jan_aug": "滚动回测 1–8 月"}
    columns = {
        "days": "测试天数", "mape_daily_total": "每日总量误差 MAPE",
        "wape_daily_total": "每日总量 WAPE", "naive_wape_daily_total": "近 28 天均值 WAPE",
        "wmape_unit_day": "单元日误差 WMAPE", "bias_total": "整体高估 / 低估",
        "coverage80_daily_total": "80% 区间覆盖率", "naive_mape_daily_total": "朴素预测误差",
        "r2_daily_total": "R²", "act_window_mape": "活动窗口误差", "act_window_coverage80": "活动区间覆盖率",
    }
    rows = []
    for name, values in scores.items():
        row = {"范围": names.get(name, name)}
        for key, value in values.items():
            if value is None:
                formatted = "—"
            elif key == "days":
                formatted = str(value)
            elif key == "r2_daily_total":
                formatted = f"{value:.3f}"
            else:
                formatted = f"{value:.1%}"
            row[columns.get(key, key)] = formatted
        rows.append(row)
    return pd.DataFrame(rows).to_html(index=False, border=0)


def _model_index(doc, root):
    """表：各折模型的训练截止日、测试窗口、R-hat 和完成状态。"""
    rows = []
    for version, cutoff, start, end in MODEL_WINDOWS:
        folder = root / "models" / cutoff
        summary = folder / "complete.json"
        stats = json.loads(summary.read_text()) if summary.exists() else {}
        rhat = stats.get("rhat_max")
        metrics = f"{rhat:.3f}" if rhat is not None else "—"
        name = f"models/{cutoff}/checkpoint.json"
        link = f"<a href='{name}'>恢复文件索引</a>" if (root / name).is_file() else "—"
        rows.append(f"<tr><td>{version}</td><td>2024-01-01 至 {cutoff}</td>"
                    f"<td>{start} 至 {end}</td><td>{metrics}</td><td>{link}</td></tr>")
    doc.add("<h3>回测对应的模型版本</h3><div class='card'><table>"
            "<tr><th>模型</th><th>训练范围</th><th>滚动预测范围</th><th>最大 R-hat</th><th>模型文件</th></tr>"
            + "".join(rows) + "</table></div>")


def add_backtest_section(doc, root):
    """一个固定图和四个滚动图，使用正式运行产出的逐日数据。"""
    root = Path(root)
    frames = {}
    for name in ("fixed", "rolling"):
        frames[name] = [
            pd.read_csv(root / name / f"{filename}.csv", parse_dates=["date"])
            for filename in ("daily", "unit_daily")
        ]
    manifest = json.loads((root / "run_manifest.json").read_text())
    methods = {
        "calibration": "趋势斜率衰减，并用训练期相似日校准销量水平。",
        "response": "采用边际效应递减的直降项和已知大促排期的阶段首末日，趋势按末段斜率延伸。",
        "combined": "采用边际效应递减的直降项和大促阶段首末日，趋势斜率衰减，并用训练期相似日校准。",
    }
    method = methods.get(manifest.get("variant"), "长期趋势延续训练期最后一段走势。")
    doc.add("<p class='note'>全部渠道。固定模型训练到 2025-12-31，连续预测 2026 年 1–9 月。"
            "滚动回测每两个月加入该段实际数据，再训练下一版。测试期采用历史实际优惠、赠品、排期和投放，"
            f"{method}悬停可查看当天实际、预测及偏差，拖动可放大日期范围。"
            "未归入建模单元的销量见各回测目录下的 coverage.csv。</p>")
    doc.add("<div class='card'>" + _comparison(root) + "</div>")
    comparisons = root / "rolling/comparison_by_fold.csv"
    if comparisons.exists():
        cols = {"cutoff": "训练截止", "wape_daily_total": "本次 WAPE",
                "previous_wape_daily_total": "上版 WAPE", "naive_wape_daily_total": "近 28 天均值 WAPE",
                "bias_total": "总量偏差", "coverage80_daily_total": "80% 区间覆盖率"}
        table = pd.read_csv(comparisons)[list(cols)].copy()
        for col in list(cols)[1:]:
            table[col] = table[col].map(lambda v: "—" if pd.isna(v) else f"{v:.1%}")
        doc.add("<h3>滚动回测逐折对照</h3>" + table.rename(columns=cols).to_html(index=False))
    _model_index(doc, root)
    doc.add("<h3 id='fixed-jan-sep'>固定模型 V1 · 2026 年 1–9 月逐日预测</h3>"
            "<p class='note'>训练截至 2025-12-31 · 预测 2026-01-01 至 2026-09-30 · 273 天</p>")
    doc.fig(_daily_chart(*frames["fixed"]))
    daily, detail = frames["rolling"]
    for i, (version, cutoff, start, end) in enumerate(MODEL_WINDOWS, 1):
        total = daily[daily.cutoff.eq(cutoff)]
        units = detail[detail.cutoff.eq(cutoff)]
        expected = pd.date_range(start, end)
        if not pd.DatetimeIndex(total.date).equals(expected):
            raise ValueError(f"{version} 滚动回测逐日日期不完整")
        doc.add(f"<h3 id='rolling-fold-{i}'>滚动第 {i} 折 · {version} · {int(start[5:7])}–{int(end[5:7])} 月逐日预测</h3>"
                f"<p class='note'>训练截至 {cutoff} · 预测 {start} 至 {end} · {len(expected)} 天</p>")
        doc.fig(_daily_chart(total, units))
    for key, title in [("fixed", "固定回测"), ("rolling", "滚动回测")]:
        monthly = pd.read_csv(root / key / "monthly.csv")
        monthly["bias"] = monthly.bias.map(lambda x: f"{x:+.1%}" if pd.notna(x) else "—")
        for column in ("actual", "pred_mean", "pred_p10", "pred_p90"):
            monthly[column] = monthly[column].map(lambda x: f"{x:,.0f}")
        monthly = monthly.rename(columns={"month": "月份", "actual": "实际件数", "pred_mean": "预测件数",
                                          "pred_p10": "80% 区间下限", "pred_p90": "80% 区间上限",
                                          "bias": "高估 / 低估", "cutoff": "训练截止日"})
        doc.add(f"<h3>{title}月度对照</h3><div class='card'>" + monthly.to_html(index=False, border=0) + "</div>")


def build(root):
    """保留独立回测报告入口，用于检查和预览。"""
    from promo.analysis.report import CSS, Doc

    root = Path(root)
    manifest = json.loads((root / "run_manifest.json").read_text())
    doc = Doc(cdn=False)
    doc.add(f"<!doctype html><html lang='zh-CN'><meta charset='utf-8'><title>2026 销量回测</title>"
            f"<style>{CSS}</style><body><div class='wrap'><h1>2026 年固定与滚动回测</h1>"
            f"<p class='note'>代码提交 {html.escape(manifest['code_commit'])}</p>")
    add_backtest_section(doc, root)
    doc.add("</div></body></html>")
    output = root / "report.html"
    output.write_text("\n".join(doc.parts), encoding="utf-8")
    return output
