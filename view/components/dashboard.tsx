"use client";

import { Activity, ArrowDownRight, ArrowRight, CalendarDays, ChartNoAxesCombined, ChevronRight, Database, Gauge, ShieldCheck, TrendingUp, Waypoints } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { activities, coefficients, contributions, dataChecks, diagnostics, getPerformance, model, units, type Check, type FitMode, type Scope } from "@/lib/demo-data";
import { integer, money, percent, shortDate, signed, tenThousands } from "@/lib/format";
import { dashboardTabs, type DashboardTab } from "@/lib/navigation";
import { Plot } from "./plot";
import { Status } from "./status";

const performance = getPerformance("all");
const profit = activities.reduce((sum, activity) => sum + activity.profit, 0);
const dataPassCount = dataChecks.filter((check) => check.status === "pass").length;
const unitScores = units.map(({ id, name }) => {
  const unit = getPerformance(id);
  return {
    name,
    volume: unit.training.reduce((sum, point) => sum + point.actual, 0),
    r2: unit.trainingMetrics.r2,
    wape: unit.fixedMetrics.wape,
  };
});

const channelMonths = [
  { month: "04", shares: [0.69, 0.11], refund: 0.083 },
  { month: "05", shares: [0.64, 0.16], refund: 0.094 },
  { month: "06", shares: [0.58, 0.23], refund: 0.116 },
].map(({ month, shares, refund }) => {
  const volume = performance.training.filter((point) => point.date.slice(5, 7) === month).reduce((sum, point) => sum + point.actual, 0);
  const self = Math.round(volume * shares[0]);
  const live = Math.round(volume * shares[1]);
  return { month: `2025.${month}`, volume, self, live, other: volume - self - live, refund };
});

function MetricCards() {
  return (
    <div className="metrics-grid" aria-label="全店核心指标">
      <article className="metric metric-main">
        <div className="metric-label"><Activity size={16} aria-hidden />训练拟合 R²</div>
        <div className="metric-value">{performance.trainingMetrics.r2.toFixed(3)}</div>
        <div className="metric-note">全店 · 2025 年 4–6 月</div>
        <div className="metric-lines" aria-hidden />
      </article>
      <article className="metric">
        <div className="metric-label"><Gauge size={16} aria-hidden />固定回测 WAPE</div>
        <div className="metric-value">{percent(performance.fixedMetrics.wape)}</div>
        <div className="metric-note">2026 年 1–9 月</div>
      </article>
      <article className="metric">
        <div className="metric-label"><ShieldCheck size={16} aria-hidden />80% 区间覆盖率</div>
        <div className="metric-value">{percent(performance.fixedMetrics.coverage)}</div>
        <div className="metric-note">固定回测 · 全店日销量</div>
      </article>
      <article className="metric">
        <div className="metric-label"><TrendingUp size={16} aria-hidden />活动增量利润</div>
        <div className="metric-value positive">{signed(profit)}{tenThousands(Math.abs(profit), 0)} <small>万元</small></div>
        <div className="metric-note">{activities.length} 个历史活动 · 对比常态基准</div>
      </article>
    </div>
  );
}

function FitPanel({ mode, setMode, scope, setScope }: { mode: FitMode; setMode: (mode: FitMode) => void; scope: Scope; setScope: (scope: Scope) => void }) {
  const data = useMemo(() => getPerformance(scope), [scope]);
  const series = data[mode];
  const chart = useMemo(() => series.map((point, index) => ({
    x: index, label: shortDate(point.date), primary: point.actual, secondary: point.predicted, low: point.lower, high: point.upper,
  })), [series]);
  const peak = useMemo(() => ({ index: series.findIndex((point) => point.date.endsWith("06-18")), label: "618 峰值" }), [series]);

  return (
    <section className="panel fit-panel" aria-labelledby="fit-heading">
      <div className="panel-header">
        <div><h2 id="fit-heading">每日销量走势</h2><p>{mode === "training" ? "训练样本 · 2025.04.01 – 06.30" : "固定回测节选 · 2026.04.01 – 06.30"}</p></div>
        <div className="chart-controls">
          <div className="segmented" role="group" aria-label="销量走势模式">
            <button type="button" aria-pressed={mode === "training"} onClick={() => setMode("training")}>训练拟合</button>
            <button type="button" aria-pressed={mode === "backtest"} onClick={() => setMode("backtest")}>固定回测</button>
          </div>
          <select aria-label="建模单元" value={scope} onChange={(event) => setScope(event.target.value as Scope)}>
            <option value="all">全店</option>
            {units.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
          </select>
        </div>
      </div>
      <div className="chart-topline">
        <span>净销量（件）</span>
        <div className="legend"><span><i className="actual-key" />实际</span><span><i className="predicted-key" />预测</span><span><i className="band-key" />80% 区间</span></div>
      </div>
      <Plot key={`${mode}-${scope}`} points={chart} primaryLabel="实际" secondaryLabel="预测" axisFormat="units" ariaLabel="每日净销量实际与预测对照" annotation={peak} />
    </section>
  );
}

function HealthPanel({ move }: { move: (tab: DashboardTab) => void }) {
  const items = [
    { label: "汇总数据接口", detail: "销量、投放、活动排期", status: "pass", tab: "data", icon: Database },
    { label: "训练输入校验", detail: `${dataPassCount} / ${dataChecks.length} 项数据检查通过`, status: "watch", tab: "data", icon: ShieldCheck },
    { label: "采样收敛", detail: `最大 R-hat ${model.maxRhat.toFixed(3)}`, status: "pass", tab: "diagnostics", icon: Waypoints },
    { label: "预测诊断", detail: "大促峰值误差、变量共线性", status: "watch", tab: "diagnostics", icon: ChartNoAxesCombined },
  ] as const;
  return (
    <section className="panel health-panel" aria-labelledby="health-heading">
      <div className="panel-header"><div><h2 id="health-heading">模型健康</h2><p>数据可用性与训练诊断</p></div></div>
      <div className="health-list">
        {items.map(({ label, detail, status, tab, icon: Icon }) => (
          <button className="health-item" key={label} type="button" onClick={() => move(tab)}>
            <span className="health-icon"><Icon size={17} aria-hidden /></span>
            <span className="health-copy"><strong>{label}</strong><small>{detail}</small></span>
            <Status status={status} />
            <ChevronRight size={13} className="health-arrow" aria-hidden />
          </button>
        ))}
      </div>
    </section>
  );
}

function Validation({ scope }: { scope: Scope }) {
  const { fixedMetrics, folds } = useMemo(() => getPerformance(scope), [scope]);
  const rows = [{ name: "固定模型 · V1", start: model.testStart, end: model.testEnd, cutoff: model.trainEnd, ...fixedMetrics }, ...folds];
  return (
    <section id="validation" className="panel" aria-labelledby="validation-heading">
      <div className="panel-header">
        <div><h2 id="validation-heading">固定与滚动回测</h2><p>{scope === "all" ? "全店" : units.find((unit) => unit.id === scope)?.name} · WAPE 越低，销量偏差越小</p></div>
      </div>
      <div className="table-scroll" role="region" aria-label="回测指标表" tabIndex={0}>
        <table>
          <thead><tr><th scope="col">模型</th><th scope="col">训练截止</th><th scope="col">测试窗口</th><th scope="col" className="num">WAPE</th><th scope="col" className="num">朴素基准 WAPE</th><th scope="col" className="num">活动窗 WAPE</th><th scope="col" className="num">80% 覆盖率</th></tr></thead>
          <tbody>{rows.map((row) => (
            <tr key={row.name}><th scope="row">{row.name}</th><td>{row.cutoff}</td><td>{row.start.slice(0, 4)}.{shortDate(row.start)} – {shortDate(row.end)}</td><td className="num">{percent(row.wape)}</td><td className="num">{percent(row.naiveWape)}</td><td className="num">{row.activityWape === null ? "无活动" : percent(row.activityWape)}</td><td className="num">{percent(row.coverage)}</td></tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}

function ActivityTable() {
  return (
    <section className="panel" id="activities" aria-labelledby="activity-heading">
      <div className="panel-header"><div><h2 id="activity-heading">历史活动增量</h2><p>同一活动窗口内，相对保留常态优惠的基准</p></div><Link className="text-link" href="/simulation">模拟新方案 <ArrowRight size={15} aria-hidden /></Link></div>
      <div className="table-scroll" role="region" aria-label="活动与单品增量表" tabIndex={0}>
        <table>
          <thead><tr><th scope="col">活动</th><th scope="col">建模单元</th><th scope="col">渠道</th><th scope="col">活动窗口</th><th scope="col" className="num">增量件数</th><th scope="col" className="num">增量利润</th></tr></thead>
          <tbody>{[...activities].sort((a, b) => b.profit - a.profit).map((item) => (
            <tr key={item.id}><th scope="row">{item.name}<small>{item.kind}</small></th><td>{item.unit}</td><td>{item.channel}</td><td>{item.period}</td><td className="num">+{integer(item.lift)}</td><td className={`num ${item.profit >= 0 ? "positive" : "negative"}`}>{money(item.profit)}</td></tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}

function Drivers() {
  return (
    <div className="panel-stack">
      <section className="panel drivers-panel" aria-labelledby="drivers-heading">
        <div className="panel-header"><div><h2 id="drivers-heading">模型销量分解</h2><p>全店 · 训练样本期净销量的归因构成</p></div></div>
        <div className="drivers-content">
          <div className="stack-bar" aria-hidden>{contributions.map((part) => <div key={part.name} style={{ flex: part.share, background: part.color }} />)}</div>
          <div className="driver-grid">{contributions.map((part) => (
            <div key={part.name} className="driver"><span><i style={{ backgroundColor: part.color }} />{part.name}</span><strong>{percent(part.share, 0)}</strong><small>{part.note}</small></div>
          ))}</div>
        </div>
      </section>
      <ActivityTable />
      <section className="panel" aria-labelledby="unit-heading">
        <div className="panel-header"><div><h2 id="unit-heading">单品表现</h2><p>样本期净销量与 R² 取 2025 年 4–6 月，固定回测取 2026 年 1–9 月</p></div></div>
        <div className="table-scroll" role="region" aria-label="单品表现表" tabIndex={0}>
          <table>
            <thead><tr><th scope="col">建模单元</th><th scope="col" className="num">样本期净销量（件）</th><th scope="col" className="num">训练拟合 R²</th><th scope="col" className="num">固定回测 WAPE</th></tr></thead>
            <tbody>{unitScores.map((unit) => <tr key={unit.name}><th scope="row">{unit.name}</th><td className="num">{integer(unit.volume)}</td><td className="num">{unit.r2.toFixed(3)}</td><td className="num">{percent(unit.wape)}</td></tr>)}</tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function CheckTable({ checks, title }: { checks: Check[]; title: string }) {
  return (
    <section className="panel" aria-labelledby="check-heading">
      <div className="panel-header">
        <div><h2 id="check-heading">{title}</h2><p>{checks.length} 项检查 · {checks.filter((check) => check.status === "watch").length} 项需关注</p></div>
      </div>
      <div className="table-scroll" role="region" aria-label={title} tabIndex={0}>
        <table>
          <thead><tr><th scope="col">检查项</th><th scope="col">结果</th><th scope="col">状态</th><th scope="col">说明</th></tr></thead>
          <tbody>{checks.map((item) => (
            <tr key={item.name}><th scope="row">{item.name}</th><td>{item.value}</td><td><Status status={item.status} /></td><td className="table-note">{item.detail}</td></tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  );
}

function DataPanel() {
  return (
    <div className="panel-stack">
      <CheckTable checks={dataChecks} title="数据接口与输入检查" />
      <section className="panel" aria-labelledby="channel-heading">
        <div className="panel-header"><div><h2 id="channel-heading">渠道销量与退款率</h2><p>训练样本月度汇总 · 净销量以件计，退款率按退款件数除以毛件数</p></div></div>
        <div className="table-scroll" role="region" aria-label="渠道销量与退款率表" tabIndex={0}>
          <table>
            <thead><tr><th scope="col">月份</th><th scope="col" className="num">天猫自营</th><th scope="col" className="num">达人直播</th><th scope="col" className="num">其他渠道</th><th scope="col" className="num">全店净销量</th><th scope="col" className="num">全店退款率</th></tr></thead>
            <tbody>{channelMonths.map((month) => <tr key={month.month}><th scope="row">{month.month}</th><td className="num">{integer(month.self)}</td><td className="num">{integer(month.live)}</td><td className="num">{integer(month.other)}</td><td className="num">{integer(month.volume)}</td><td className="num">{percent(month.refund)}</td></tr>)}</tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

function Diagnostics() {
  return (
    <div className="panel-stack">
      <CheckTable checks={diagnostics} title="Meridian 模型质量检查" />
      <section className="panel" aria-labelledby="coef-heading">
        <div className="panel-header"><div><h2 id="coef-heading">促销变量系数</h2><p>后验均值、90% 后验区间及标准差收缩程度</p></div></div>
        <div className="table-scroll" role="region" aria-label="促销变量系数表" tabIndex={0}>
          <table>
            <thead><tr><th scope="col">变量</th><th scope="col" className="num">后验均值</th><th scope="col" className="num">90% 区间</th><th scope="col" className="num">后验 / 先验标准差</th></tr></thead>
            <tbody>{coefficients.map((item) => <tr key={item.name}><th scope="row">{item.name}</th><td className="num">{item.mean.toFixed(2)}</td><td className="num">{item.low.toFixed(2)} 至 {item.high.toFixed(2)}</td><td className="num">{percent(item.priorRatio, 0)}</td></tr>)}</tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export function Dashboard({ initialTab }: { initialTab: DashboardTab }) {
  const [tab, setTab] = useState(initialTab);
  const [mode, setMode] = useState<FitMode>("training");
  const [scope, setScope] = useState<Scope>("all");
  return (
    <>
      <header className="page-heading" data-enter>
        <div>
          <p className="section-kicker">营销需求分析</p>
          <h1>促销需求模型看板</h1>
          <p className="page-subtitle">查看销量拟合、样本外预测与活动增量，定位数据和模型问题。</p>
        </div>
        <div className="run-meta">
          <div><span className="run-dot" />{model.version}</div>
          <div><CalendarDays size={14} aria-hidden />训练期 {model.trainStart} 至 {model.trainEnd}</div>
        </div>
      </header>
      <MetricCards />
      <nav className="dashboard-tabs" aria-label="看板主题">
        {dashboardTabs.map(({ id, label }) => <button type="button" key={id} aria-current={tab === id ? "true" : undefined} onClick={() => setTab(id)}>{label}</button>)}
      </nav>
      {tab === "fit" && (
        <div className="panel-stack">
          <div className="overview-grid">
            <FitPanel mode={mode} setMode={setMode} scope={scope} setScope={setScope} />
            <HealthPanel move={setTab} />
          </div>
          <Link className="insight-strip" href="/assistant?question=fit">
            <span className="insight-icon"><ArrowDownRight size={20} aria-hidden /></span>
            <span><strong>拟合分数高，回测也会好吗？</strong><small>用训练样本、固定回测和活动窗口的误差对照来看。</small></span>
            <b>查看模型简报 <ArrowRight size={16} aria-hidden /></b>
          </Link>
          <Validation scope={scope} />
        </div>
      )}
      {tab === "drivers" && <Drivers />}
      {tab === "diagnostics" && <Diagnostics />}
      {tab === "data" && <DataPanel />}
      <footer className="workspace-footer"><span>PROYA <i /> 营销分析工作台</span><span>模型结果演示</span></footer>
    </>
  );
}
