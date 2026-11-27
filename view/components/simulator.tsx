"use client";

import { ArrowRight, CircleAlert, Download, FlaskConical, Info, SlidersHorizontal } from "lucide-react";
import { useMemo, useRef, useState, type FormEvent } from "react";
import { integer, money, percent, signed, tenThousands } from "@/lib/format";
import { defaultPlan, isBusiness, modelFields, planCsv, planHistory, presets, type BusinessPlan } from "@/lib/plan";
import type { SimulationResult } from "@/lib/simulation";
import { Plot } from "./plot";

const businessFields = [
  { key: "std_price_ratio", label: "规范到手价 / 零售价", help: "单品优惠后的规范价格占零售价的比例。" },
  { key: "peak_price_ratio", label: "极限到手价 / 零售价", help: "叠加玩法券后的价格占零售价的比例。" },
  { key: "gift_ratio", label: "赠品成本 / 零售价", help: "选填，留空沿用常态赠品成本率。" },
] as const;

function makeDraft(plan: BusinessPlan) {
  const asPercent = (value?: number) => value == null ? "" : String(Number((value * 100).toFixed(6)));
  return {
    plan_id: plan.plan_id, plan_name: plan.plan_name, scope: plan.scope, start: plan.start, end: plan.end,
    fixed_cost: String(plan.fixed_cost), mode: "business" as "business" | "model",
    std_price_ratio: asPercent(plan.std_price_ratio), peak_price_ratio: asPercent(plan.peak_price_ratio), gift_ratio: asPercent(plan.gift_ratio),
    x_price: "", x_order: "", x_gift: "",
  };
}

type Draft = ReturnType<typeof makeDraft>;

function payload(draft: Draft) {
  const { plan_id, plan_name, scope, start, end } = draft;
  const shared = { plan_id, plan_name, scope, start, end, fixed_cost: Number(draft.fixed_cost) };
  const fields = draft.mode === "business" ? businessFields : modelFields;
  const rates = Object.fromEntries(fields.map(({ key }) => [key, draft[key] === "" ? undefined : Number(draft[key]) / 100]));
  return { ...shared, ...rates };
}

const pp = (value: number) => `${signed(value)}${(Math.abs(value) * 100).toFixed(1)} 点`;

export function Simulator({ initial }: { initial: SimulationResult }) {
  const [draft, setDraft] = useState(() => makeDraft(defaultPlan));
  const [submitted, setSubmitted] = useState(draft);
  const [result, setResult] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const resultArea = useRef<HTMLDivElement>(null);

  const plan = result.pending_plan_sim;
  const warnings = result.pending_plan_extrapolation;
  const business = isBusiness(result.input);
  const stale = JSON.stringify(draft) !== JSON.stringify(submitted);
  const scanLabel = business ? "极限到手价 / 零售价" : "超额直降";
  const scanPoints = useMemo(() => [...result.depth_scan].sort((left, right) => left.value - right.value), [result.depth_scan]);
  const chart = useMemo(() => scanPoints.map((point) => ({
    x: point.value,
    label: business ? percent(point.value, 1) : `${Number((point.value * 100).toFixed(1))} 点`,
    primary: point.incr_profit_mean, low: point.incr_profit_p10, high: point.incr_profit_p90, flagged: point.extrapolated,
  })), [business, scanPoints]);
  const currentValue = isBusiness(result.input) ? result.input.peak_price_ratio : result.input.x_price;
  const currentPoint = chart.findIndex((point) => Math.abs(point.x - currentValue) < 0.000001);
  const parts = [
    { label: "增量件数贡献", value: plan.volume_contrib },
    { label: "价格让利", value: -plan.price_giveaway_leak },
    { label: "赠品成本变动", value: -plan.gift_leak },
    { label: "佣金随实收变动", value: -plan.extra_commission },
    { label: "方案固定投入", value: -plan.fixed_cost },
  ];
  const maxPart = Math.max(1, ...parts.map(({ value }) => Math.abs(value)));

  function edit<K extends keyof Draft>(key: K, value: Draft[K]) {
    setError("");
    setDraft((current) => ({ ...current, [key]: value }));
  }

  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload(draft)),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error ?? "模拟请求失败，请再试一次。");
      }
      setResult(await response.json() as SimulationResult);
      setSubmitted(draft);
      if (window.matchMedia("(max-width: 800px)").matches) {
        requestAnimationFrame(() => resultArea.current?.scrollIntoView({ block: "start" }));
      }
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "模拟请求失败，请再试一次。");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <header className="page-heading" data-enter>
        <div>
          <p className="section-kicker">待审批方案测算</p>
          <h1>反事实模拟</h1>
          <p className="page-subtitle">把方案放入可比的历史窗口，比较相对常态优惠的增量件数和利润。</p>
        </div>
      </header>
      <div className="simulation-grid">
        <form className="panel parameter-panel" onSubmit={run} aria-labelledby="parameter-heading">
          <div className="panel-header">
            <div><h2 id="parameter-heading"><SlidersHorizontal size={17} aria-hidden />方案参数</h2><p>参考正式 V1 的方案输入字段</p></div>
          </div>
          <fieldset disabled={pending} className="plan-fields">
            <div className="plan-identity-grid">
              <div className="plan-field">
                <label className="field-label" htmlFor="plan-example">加载示例方案</label>
                <select id="plan-example" value="" onChange={(event) => {
                  const preset = presets.find((option) => option.plan_id === event.target.value);
                  if (preset) { setDraft(makeDraft(preset)); setError(""); }
                }}>
                  <option value="">选择示例</option>
                  {presets.map((preset) => <option value={preset.plan_id} key={preset.plan_id}>{preset.plan_name}</option>)}
                </select>
              </div>
              <div className="plan-field">
                <label className="field-label" htmlFor="plan_name">方案名称</label>
                <input id="plan_name" required maxLength={100} value={draft.plan_name} onChange={(event) => edit("plan_name", event.target.value)} />
              </div>
            </div>
            <div className="plan-field">
              <label className="field-label" htmlFor="scope">建模范围</label>
              <input id="scope" list="scope-examples" required maxLength={150} value={draft.scope} onChange={(event) => edit("scope", event.target.value)} aria-describedby="scope-help" />
              <datalist id="scope-examples">{["ALL", "双抗", "源力", "红宝石", "防晒"].map((option) => <option key={option} value={option} />)}</datalist>
              <small id="scope-help">全店填 ALL。多个系列或 SKU 关键词用顿号分隔。</small>
            </div>
            <div className="plan-date-grid">
              <div className="plan-field">
                <label className="field-label" htmlFor="start">历史窗口开始</label>
                <input id="start" type="date" min={planHistory.start} max={draft.end || planHistory.end} required value={draft.start} onChange={(event) => edit("start", event.target.value)} />
              </div>
              <div className="plan-field">
                <label className="field-label" htmlFor="end">历史窗口结束</label>
                <input id="end" type="date" min={draft.start || planHistory.start} max={planHistory.end} required value={draft.end} onChange={(event) => edit("end", event.target.value)} />
              </div>
            </div>
            <small className="date-bounds">V1 窗口范围 {planHistory.start} 至 {planHistory.end}</small>
            <div className="plan-mode">
              <span className="field-label">力度口径</span>
              <div className="segmented" role="group" aria-label="力度口径">
                <button type="button" aria-pressed={draft.mode === "business"} onClick={() => edit("mode", "business")}>业务口径</button>
                <button type="button" aria-pressed={draft.mode === "model"} onClick={() => edit("mode", "model")}>模型口径</button>
              </div>
            </div>
            {draft.mode === "business" ? businessFields.map(({ key, label, help }) => (
              <div className="plan-field plan-field-inline" key={key}>
                <div><label htmlFor={key}>{label}</label><small id={`${key}-help`}>{help}</small></div>
                <div className="number-unit"><input id={key} type="number" inputMode="decimal" min={0} max={100} step="any" required={key !== "gift_ratio"} aria-describedby={`${key}-help`} value={draft[key]} onChange={(event) => edit(key, event.target.value)} /><span>%</span></div>
              </div>
            )) : (
              <>
                <small className="date-bounds">以百分点填写，空值按 0。低于常态可填负值。</small>
                {modelFields.map(({ key, label }) => (
                  <div className="plan-field plan-field-inline" key={key}>
                    <div><label htmlFor={key}>{label}</label><small>{key}</small></div>
                    <div className="number-unit"><input id={key} type="number" inputMode="decimal" min={-100} max={100} step="any" value={draft[key]} onChange={(event) => edit(key, event.target.value)} /><span>点</span></div>
                  </div>
                ))}
              </>
            )}
            <div className="plan-field plan-field-inline">
              <div><label htmlFor="fixed_cost">方案固定投入</label><small id="fixed-cost-help">直接计入方案成本，留空按 0。</small></div>
              <div className="number-unit"><input id="fixed_cost" aria-describedby="fixed-cost-help" type="number" inputMode="decimal" min={0} step="any" value={draft.fixed_cost} onChange={(event) => edit("fixed_cost", event.target.value)} /><span>元</span></div>
            </div>
            {error && <p className="inline-note warning" role="alert"><CircleAlert size={15} aria-hidden />{error}</p>}
            <button type="submit" className="button primary run-button"><FlaskConical size={17} aria-hidden />{pending ? "正在模拟…" : "运行模拟"}<ArrowRight size={16} className="push-right" aria-hidden /></button>
          </fieldset>
        </form>

        <div className="panel-stack result-area" aria-busy={pending} ref={resultArea}>
          <section className="panel outcome" aria-labelledby="outcome-heading">
            <div className="panel-header">
              <div><h2 id="outcome-heading">方案结果</h2><p>{plan.plan_name} · {plan.scope} · {plan.n_units} 个建模单元</p><p>{plan.start} 至 {plan.end} · 构造样本</p></div>
              {stale && <span className="status watch"><CircleAlert size={14} aria-hidden />有参数待运行</span>}
            </div>
            <div className="outcome-grid" aria-live="polite">
              <div><span>增量件数均值</span><strong>{signed(plan.incr_units_mean)}{integer(Math.abs(plan.incr_units_mean))} <small>件</small></strong><small>80% 区间 {integer(plan.incr_units_p10)} 至 {integer(plan.incr_units_p90)} 件</small></div>
              <div><span>增量利润均值</span><strong className={plan.incr_profit_mean < 0 ? "negative" : "positive"}>{signed(plan.incr_profit_mean)}{tenThousands(Math.abs(plan.incr_profit_mean))} <small>万元</small></strong><small>80% 区间 {tenThousands(plan.incr_profit_p10)} 至 {tenThousands(plan.incr_profit_p90)} 万元</small></div>
              <div><span>增量利润为正概率</span><strong>{percent(plan.p_profit_positive)}</strong><small>构造系数样本中利润大于 0 的比例</small></div>
            </div>
            <div className="plan-summary">
              <span>窗口平均规范 / 极限价格 <b>{percent(plan.implied_std_price_ratio)} / {percent(plan.implied_peak_price_ratio)}</b></span>
              <span>平均超额力度 <b>直降 {pp(plan.avg_x_price)} · 叠券 {pp(plan.avg_x_order)} · 赠品 {pp(plan.avg_x_gift)}</b></span>
              <a className="text-link" href={`data:text/csv;charset=utf-8,${encodeURIComponent(planCsv(result.input))}`} download="pending_plans.csv"><Download size={15} aria-hidden />下载已运行方案 CSV</a>
            </div>
          </section>
          {warnings.length > 0 && (
            <section className="panel warning-panel" aria-labelledby="warning-heading">
              <div className="panel-header"><h2 id="warning-heading"><CircleAlert size={16} aria-hidden />历史力度提示</h2></div>
              <ul>{warnings.map((warning) => <li key={`${warning.unit}-${warning.variable}`}><strong>{warning.unit} · {modelFields.find(({ key }) => key === warning.variable)?.label}</strong> {pp(warning.plan)} · 历史 P95 {pp(warning.hist_p95)} · 最大 {pp(warning.hist_max)} · {warning.level}</li>)}</ul>
            </section>
          )}
          <section className="panel curve-panel" aria-labelledby="curve-heading">
            <div className="panel-header">
              <div><h2 id="curve-heading">方案力度扫描</h2><p>{business ? "固定规范到手价与赠品设置，叠券深度按 0–20 点扫描，每 2 点一档。" : "固定超额叠券与赠品力度，超额直降按 0–25 点扫描，每 2.5 点一档。"}</p></div>
              <span className="label-chip">{business ? "极限到手价" : "超额直降"}</span>
            </div>
            <div className="chart-topline"><span>增量利润（万元）</span><div className="legend"><span><i className="band-key" />80% 区间</span><span><i className="scan-flag-key" />扫描项超历史最大</span></div></div>
            <Plot key={JSON.stringify(result.input)} points={chart} primaryLabel="增量利润" axisFormat="money" ariaLabel={`${scanLabel}与增量利润`} highlight={currentPoint >= 0 ? currentPoint : undefined} />
            <p className="scan-axis-label">{scanLabel}</p>
          </section>
          <section className="panel" aria-labelledby="breakdown-heading">
            <div className="panel-header"><div><h2 id="breakdown-heading">增量利润分解</h2><p>相对窗口内保留常态优惠的基准</p></div></div>
            <div className="breakdown">
              {parts.map((part) => <div className="break-part" key={part.label}><span>{part.label}</span><div aria-hidden><i className={part.value < 0 ? "loss-bar" : ""} style={{ width: `${Math.abs(part.value) / maxPart * 100}%` }} /></div><strong className={part.value < 0 ? "negative" : "positive"}>{money(part.value)}</strong></div>)}
              <div className="break-total"><strong>合计增量利润</strong><strong className={plan.incr_profit_mean < 0 ? "negative" : "positive"}>{money(plan.incr_profit_mean)}</strong></div>
            </div>
          </section>
        </div>
      </div>
      <p className="method-note"><Info size={16} aria-hidden /><span>演示基于构造历史面板和系数样本。方案只替换窗口内的促销变量，平台节点、投放与达播沿用历史窗口。结果汇总包含活动前后变化与同品类影响。</span></p>
    </>
  );
}
