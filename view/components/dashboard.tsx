"use client";

import { Activity, ArrowDownRight, ArrowRight, CalendarDays, ChartNoAxesCombined, ChevronRight, Database, Gauge, ShieldCheck, TrendingUp, Waypoints } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { activities, contributions, dataChecks, diagnostics, getPerformance, model, promotionSignals, units, type Check, type FitMode, type Scope } from "@/lib/demo-data";
import { integer, money, percent, shortDate, signed, tenThousands } from "@/lib/format";
import { dashboardTabs, type DashboardTab } from "@/lib/navigation";
import { Dropdown } from "./dropdown";
import { Plot } from "./plot";
import { Status } from "./status";

const performance = getPerformance("all");
const productOptions = [{ value: "all" as const, label: "全店商品" }, ...units.map(({ id, name }) => ({ value: id, label: name }))];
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
        <div className="metric-label"><Activity size={16} aria-hidden />历史销量还原度</div>
        <div className="metric-value">{percent(performance.trainingMetrics.r2)}</div>
        <div className="metric-note">全店 · 2025 年 4–6 月</div>
        <div className="metric-lines" aria-hidden />
      </article>
      <article className="metric">
        <div className="metric-label"><Gauge size={16} aria-hidden />后续销量预测误差</div>
        <div className="metric-value">{percent(performance.fixedMetrics.wape)}</div>
        <div className="metric-note">2026 年 1–9 月</div>
      </article>
      <article className="metric">
        <div className="metric-label"><ShieldCheck size={16} aria-hidden />实际销量落在预估范围内</div>
        <div className="metric-value">{percent(performance.fixedMetrics.coverage)}</div>
        <div className="metric-note">全店 · 按天统计</div>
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
        <div><h2 id="fit-heading">每日销量走势</h2><p>{mode === "training" ? "对照历史销量 · 2025.04.01 – 06.30" : "对照后续预测 · 2026.04.01 – 06.30"}</p></div>
        <div className="chart-controls">
          <div className="segmented" role="group" aria-label="销量走势模式">
            <button type="button" aria-pressed={mode === "training"} onClick={() => setMode("training")}>历史销量对照</button>
            <button type="button" aria-pressed={mode === "backtest"} onClick={() => setMode("backtest")}>后续预测对照</button>
          </div>
          <Dropdown label="筛选商品" value={scope} options={productOptions} onChange={setScope} searchPlaceholder="搜索商品" />
        </div>
      </div>
      <div className="chart-topline">
        <span>净销量（件）</span>
        <div className="legend"><span><i className="actual-key" />实际</span><span><i className="predicted-key" />预测</span><span><i className="band-key" />预计范围</span></div>
      </div>
      <Plot key={`${mode}-${scope}`} points={chart} primaryLabel="实际" secondaryLabel="预测" axisFormat="units" ariaLabel="每日净销量实际与预测对照" annotation={peak} />
    </section>
  );
}

function HealthPanel({ move }: { move: (tab: DashboardTab) => void }) {
  const items = [
    { label: "销售与活动记录", detail: "销量、投放、活动排期", status: "pass", tab: "data", icon: Database },
    { label: "数据完整性", detail: `${dataPassCount} / ${dataChecks.length} 项数据检查通过`, status: "watch", tab: "data", icon: ShieldCheck },
    { label: "多次计算是否一致", detail: "同一批数据得到相近结果", status: "pass", tab: "diagnostics", icon: Waypoints },
    { label: "大促预测表现", detail: "部分大促日销量估得偏低", status: "watch", tab: "diagnostics", icon: ChartNoAxesCombined },
  ] as const;
  return (
    <section className="panel health-panel" aria-labelledby="health-heading">
      <div className="panel-header"><div><h2 id="health-heading">数据与结果检查</h2><p>哪些结果可用，哪些需要留意</p></div></div>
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
  const rows = [{ name: "整段核对", start: model.testStart, end: model.testEnd, cutoff: model.trainEnd, ...fixedMetrics }, ...folds];
  return (
    <section id="validation" className="panel" aria-labelledby="validation-heading">
      <div className="panel-header">
        <div><h2 id="validation-heading">预测与实际差多少</h2><p>{scope === "all" ? "全店" : units.find((unit) => unit.id === scope)?.name} · 预测误差越低，销量越接近实际</p></div>
      </div>
      <div className="table-scroll" role="region" aria-label="销量预测对照表" tabIndex={0}>
        <table>
          <thead><tr><th scope="col">核对方式</th><th scope="col">参考数据截至</th><th scope="col">核对日期</th><th scope="col" className="num">预测误差</th><th scope="col" className="num">简单估算的误差</th><th scope="col" className="num">活动期间误差</th><th scope="col" className="num">落在预计范围内</th></tr></thead>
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
      <div className="panel-header"><div><h2 id="activity-heading">历史活动增量</h2><p>和同一时期保持平日优惠相比，多卖多少件、多赚多少钱</p></div><Link className="text-link" href="/simulation">试算新方案 <ArrowRight size={15} aria-hidden /></Link></div>
      <div className="table-scroll" role="region" aria-label="活动与单品增量表" tabIndex={0}>
        <table>
          <thead><tr><th scope="col">活动</th><th scope="col">商品</th><th scope="col">渠道</th><th scope="col">活动日期</th><th scope="col" className="num">增量件数</th><th scope="col" className="num">增量利润</th></tr></thead>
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
        <div className="panel-header"><div><h2 id="drivers-heading">销量来自哪里</h2><p>全店 · 2025 年 4–6 月净销量拆分</p></div></div>
        <div className="drivers-content">
          <div className="stack-bar" aria-hidden>{contributions.map((part) => <div key={part.name} style={{ flex: part.share, background: part.color }} />)}</div>
          <div className="driver-grid">{contributions.map((part) => (
            <div key={part.name} className="driver"><span><i style={{ backgroundColor: part.color }} />{part.name}</span><strong>{percent(part.share, 0)}</strong><small>{part.note}</small></div>
          ))}</div>
        </div>
      </section>
      <ActivityTable />
      <section className="panel" aria-labelledby="unit-heading">
        <div className="panel-header"><div><h2 id="unit-heading">单品表现</h2><p>净销量和历史还原度取 2025 年 4–6 月，后续预测取 2026 年 1–9 月</p></div></div>
        <div className="table-scroll" role="region" aria-label="单品表现表" tabIndex={0}>
          <table>
            <thead><tr><th scope="col">商品</th><th scope="col" className="num">历史净销量（件）</th><th scope="col" className="num">历史销量还原度</th><th scope="col" className="num">后续销量预测误差</th></tr></thead>
            <tbody>{unitScores.map((unit) => <tr key={unit.name}><th scope="row">{unit.name}</th><td className="num">{integer(unit.volume)}</td><td className="num">{percent(unit.r2)}</td><td className="num">{percent(unit.wape)}</td></tr>)}</tbody>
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
      <CheckTable checks={dataChecks} title="销售数据检查" />
      <section className="panel" aria-labelledby="channel-heading">
        <div className="panel-header"><div><h2 id="channel-heading">渠道销量与退款率</h2><p>退款率按退款件数除以售出件数计算</p></div></div>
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
      <CheckTable checks={diagnostics} title="分析结果有什么需要留意" />
      <section className="panel" aria-labelledby="promotion-heading">
        <div className="panel-header"><div><h2 id="promotion-heading">不同促销做法对销量的影响</h2><p>结合这批活动记录看方向和把握程度</p></div></div>
        <div className="table-scroll" role="region" aria-label="各类促销做法和销量的关系" tabIndex={0}>
          <table>
            <thead><tr><th scope="col">做法</th><th scope="col">常见销量变化</th><th scope="col">解读时留意</th></tr></thead>
            <tbody>{promotionSignals.map((item) => <tr key={item.name}><th scope="row">{item.name}</th><td>{item.direction}</td><td className="table-note">{item.note}</td></tr>)}</tbody>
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
          <h1>销售分析</h1>
          <p className="page-subtitle">看销量预测准不准，哪些促销多卖了商品、带来了利润。</p>
        </div>
        <div className="run-meta">
          <div><span className="run-dot" />{model.version}</div>
          <div><CalendarDays size={14} aria-hidden />参考数据 {model.trainStart} 至 {model.trainEnd}</div>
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
            <span><strong>过去销量对得上，后面的预测就准吗？</strong><small>对照后续实际销量，尤其看看大促几天差多少。</small></span>
            <b>查看经营简报 <ArrowRight size={16} aria-hidden /></b>
          </Link>
          <Validation scope={scope} />
        </div>
      )}
      {tab === "drivers" && <Drivers />}
      {tab === "diagnostics" && <Diagnostics />}
      {tab === "data" && <DataPanel />}
      <footer className="workspace-footer"><span>PROYA <i /> 营销分析工作台</span><span>经营分析演示</span></footer>
    </>
  );
}
