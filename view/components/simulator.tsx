"use client";

import { ArrowRight, CircleAlert, Download, FlaskConical, Info, SlidersHorizontal, X } from "lucide-react";
import { useMemo, useRef, useState, type FormEvent } from "react";
import { integer, money, percent, signed, tenThousands } from "@/lib/format";
import { isBusiness, matchingReportPlan, modelFields, parsePlan, planCsv, planHistory, referenceWindow, reportPresets, type Plan } from "@/lib/plan";
import type { SimulationResult } from "@/lib/simulation";
import { demoSkus, scopeTokens } from "@/lib/products";
import { Dropdown } from "./dropdown";
import { Plot } from "./plot";

const examplePlans = Object.values(reportPresets);
const exampleOptions = examplePlans.map((preset) => ({
  value: preset.plan_id,
  label: `${preset.plan_id} ${preset.plan_name}`,
  detail: `${preset.start} 至 ${preset.end.slice(5)}`,
}));

const skuOptions = demoSkus.map(({ code, skuName }) => ({ value: code, label: skuName, detail: code }));
const displayScope = (value: string) => value === "ALL" ? "全店商品" : value;

const businessFields = [
  { key: "std_price_ratio", label: "叠券前到手价", help: "例如填 75，表示按零售价的 75% 成交。" },
  { key: "peak_price_ratio", label: "叠券后最低到手价", help: "填写叠券后最低价占零售价的百分比。" },
  { key: "gift_ratio", label: "赠品成本占零售价", help: "留空时按平时的赠品成本算。" },
] as const;

function makeDraft(plan: Plan) {
  const asPercent = (value?: number) => value == null ? "" : String(Number((value * 100).toFixed(6)));
  const business = isBusiness(plan);
  return {
    plan_id: plan.plan_id, plan_name: plan.plan_name, scope: plan.scope, start: plan.start, end: plan.end,
    fixed_cost: String(plan.fixed_cost), mode: business ? "business" as const : "model" as const,
    std_price_ratio: asPercent(business ? plan.std_price_ratio : undefined),
    peak_price_ratio: asPercent(business ? plan.peak_price_ratio : undefined),
    gift_ratio: asPercent(business ? plan.gift_ratio : undefined),
    x_price: asPercent(business ? undefined : plan.x_price),
    x_order: asPercent(business ? undefined : plan.x_order),
    x_gift: asPercent(business ? undefined : plan.x_gift),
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
  const [isCustom, setIsCustom] = useState(false);
  const [referenceDraft, setReferenceDraft] = useState(() => makeDraft(initial.input));
  const [customDraft, setCustomDraft] = useState(() => ({
    ...makeDraft(initial.input), plan_id: "CUSTOM", plan_name: "", scope: "", fixed_cost: "0",
  }));
  const draft = isCustom ? customDraft : referenceDraft;
  const [submitted, setSubmitted] = useState(referenceDraft);
  const [result, setResult] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const resultArea = useRef<HTMLDivElement>(null);

  const plan = result.pending_plan_sim;
  const selectedCodes = scopeTokens(draft.scope);
  const resultCodes = scopeTokens(plan.scope).filter((code) => /^\d{10}$/.test(code));
  const fromReport = result.source === "report";
  const usesReference = result.input.start !== plan.start || result.input.end !== plan.end;
  const parsedDraft = parsePlan(payload(draft));
  const draftReport = "plan" in parsedDraft ? matchingReportPlan(parsedDraft.plan) : undefined;
  const draftReference = draftReport ?? referenceWindow(draft.start, draft.end);
  const csv = planCsv({ ...result.input, start: plan.start, end: plan.end });
  const warnings = result.pending_plan_extrapolation;
  const business = isBusiness(result.input);
  const stale = JSON.stringify(draft) !== JSON.stringify(submitted);
  const scanLabel = business ? "叠券后到手价占零售价" : "直降比日常多";
  const scanPoints = useMemo(() => [...result.depth_scan].sort((left, right) => left.value - right.value), [result.depth_scan]);
  const chart = useMemo(() => scanPoints.map((point) => ({
    x: point.value,
    label: business ? percent(point.value, 1) : `${Number((point.value * 100).toFixed(1))} 点`,
    primary: point.incr_profit_mean, low: point.incr_profit_p10, high: point.incr_profit_p90, flagged: point.extrapolated,
  })), [business, scanPoints]);
  const currentValue = isBusiness(result.input) ? result.input.peak_price_ratio : result.input.x_price;
  const currentPoint = chart.findIndex((point) => Math.abs(point.x - currentValue) < 0.000001);
  const parts = [
    { label: "销量变化带来的利润", value: plan.volume_contrib },
    { label: "成交价变化", value: -plan.price_giveaway_leak },
    { label: "赠品成本变化", value: -plan.gift_leak },
    { label: "佣金随售价变化", value: -plan.extra_commission },
    { label: "活动固定费用", value: -plan.fixed_cost },
  ];
  const maxPart = Math.max(1, ...parts.map(({ value }) => Math.abs(value)));

  function edit<K extends keyof Draft>(key: K, value: Draft[K]) {
    setError("");
    const updateDraft = isCustom ? setCustomDraft : setReferenceDraft;
    updateDraft((current) => ({ ...current, [key]: value }));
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
        throw new Error(body?.error ?? "预测失败，请再试一次。");
      }
      setResult(await response.json() as SimulationResult);
      setSubmitted(draft);
      if (window.matchMedia("(max-width: 800px)").matches) {
        requestAnimationFrame(() => resultArea.current?.scrollIntoView({ block: "start" }));
      }
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "预测失败，请再试一次。");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <header className="page-heading" data-enter>
        <div>
          <p className="section-kicker">活动计划</p>
          <h1>促销预测</h1>
        </div>
      </header>
      <div className="simulation-grid">
        <form className="panel parameter-panel" onSubmit={run} aria-labelledby="parameter-heading">
          <div className="panel-header">
            <div><h2 id="parameter-heading"><SlidersHorizontal size={17} aria-hidden />活动设置</h2></div>
          </div>
          <fieldset disabled={pending} className="plan-fields">
            <div className="segmented plan-source-switch" role="group" aria-label="方案类型">
              <button type="button" aria-pressed={!isCustom} onClick={() => { setIsCustom(false); setError(""); }}>参考方案</button>
              <button type="button" aria-pressed={isCustom} onClick={() => { setIsCustom(true); setError(""); }}>自定义方案</button>
            </div>
            <div className={isCustom ? undefined : "plan-identity-grid"}>
              {!isCustom && (
                <div className="plan-field">
                  <label className="field-label" htmlFor="plan-example">报告方案</label>
                  <Dropdown id="plan-example" label="报告方案" value={draft.plan_id}
                    options={exampleOptions} onChange={(id) => {
                      const preset = examplePlans.find((option) => option.plan_id === id);
                      if (preset) { setReferenceDraft(makeDraft(preset)); setError(""); }
                    }} />
                </div>
              )}
              <div className="plan-field">
                <label className="field-label" htmlFor="plan_name">方案名称</label>
                <input id="plan_name" required maxLength={100} value={draft.plan_name} onChange={(event) => edit("plan_name", event.target.value)} />
              </div>
            </div>
            <div className="plan-field">
              {isCustom ? (
                <>
                  <label className="field-label" htmlFor="scope">参与商品（10 码）</label>
                  <Dropdown id="scope" label="参与商品" multiple value={selectedCodes} options={skuOptions}
                    placeholder="选择参与商品" searchPlaceholder="搜索 10 码或商品名称"
                    onChange={(value) => edit("scope", value.join("、"))} />
                  {selectedCodes.length > 0 && (
                    <ul className="sku-chips" aria-label="已选商品编码">
                      {selectedCodes.map((code) => (
                        <li key={code}>
                          <button type="button" aria-label={`移除商品 ${code}`}
                            onClick={() => edit("scope", selectedCodes.filter((selected) => selected !== code).join("、"))}>
                            {code}<X size={12} aria-hidden />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              ) : (
                <><p className="field-label">报告商品范围</p><p className="plan-scope-display">{displayScope(draft.scope)}</p></>
              )}
            </div>
            <div className="plan-date-grid">
              <div className="plan-field">
                <label className="field-label" htmlFor="start">活动开始日期</label>
                <input id="start" type="date" min={planHistory.start} required aria-describedby="activity-date-note" value={draft.start} onChange={(event) => edit("start", event.target.value)} />
              </div>
              <div className="plan-field">
                <label className="field-label" htmlFor="end">活动结束日期</label>
                <input id="end" type="date" min={draft.start || planHistory.start} required aria-describedby="activity-date-note" value={draft.end} onChange={(event) => edit("end", event.target.value)} />
              </div>
            </div>
            <small id="activity-date-note" className="date-bounds">
              {draftReport ? `报告参照 ${draftReport.start} 至 ${draftReport.end}。`
                : draftReference && draftReference.start !== draft.start
                ? `预测将参照 ${draftReference.start} 至 ${draftReference.end}。`
                : "可填未来日期，预测参照往年同期。"}
            </small>
            <div className="plan-mode">
              <span className="field-label">优惠填写方式</span>
              <div className="segmented" role="group" aria-label="优惠填写方式">
                <button type="button" aria-pressed={draft.mode === "business"} onClick={() => edit("mode", "business")}>按到手价填</button>
                <button type="button" aria-pressed={draft.mode === "model"} onClick={() => edit("mode", "model")}>按平日优惠调整</button>
              </div>
            </div>
            {draft.mode === "business" ? businessFields.map(({ key, label, help }) => (
              <div className="plan-field plan-field-inline" key={key}>
                <div><label htmlFor={key}>{label}</label><small id={`${key}-help`}>{help}</small></div>
                <div className="number-unit"><input id={key} type="number" inputMode="decimal" min={0} max={100} step="any" required={key !== "gift_ratio"} aria-describedby={`${key}-help`} value={draft[key]} onChange={(event) => edit(key, event.target.value)} /><span>%</span></div>
              </div>
            )) : (
              <>
                <small className="date-bounds">比平时多填正数，比平时少填负数，留空沿用平时。</small>
                {modelFields.map(({ key, label }) => (
                  <div className="plan-field plan-field-inline" key={key}>
                    <div><label htmlFor={key}>{label}</label></div>
                    <div className="number-unit"><input id={key} type="number" inputMode="decimal" min={-100} max={100} step="any" value={draft[key]} onChange={(event) => edit(key, event.target.value)} /><span>点</span></div>
                  </div>
                ))}
              </>
            )}
            <div className="plan-field plan-field-inline">
              <div><label htmlFor="fixed_cost">活动固定费用</label><small id="fixed-cost-help">例如报名费，留空按 0 元算。</small></div>
              <div className="number-unit"><input id="fixed_cost" aria-describedby="fixed-cost-help" type="number" inputMode="decimal" min={0} step="any" value={draft.fixed_cost} onChange={(event) => edit("fixed_cost", event.target.value)} /><span>元</span></div>
            </div>
            {error && <p className="inline-note warning" role="alert"><CircleAlert size={15} aria-hidden />{error}</p>}
            <button type="submit" className="button primary run-button"><FlaskConical size={17} aria-hidden />{pending ? "正在预测…" : "开始预测"}<ArrowRight size={16} className="push-right" aria-hidden /></button>
          </fieldset>
        </form>

        <div className="panel-stack result-area" aria-busy={pending} ref={resultArea}>
          <section className="panel outcome" aria-labelledby="outcome-heading">
            <div className="panel-header">
              <div>
                <h2 id="outcome-heading">这场活动预计表现</h2>
                <p>{plan.plan_name} · {resultCodes.length > 0 ? `${resultCodes.length} 个商品编码` : `${displayScope(plan.scope)} · ${plan.n_units} 个商品`}</p>
                <p>活动日期 {result.input.start} 至 {result.input.end}</p>
                {usesReference && <p>预测参照 {plan.start} 至 {plan.end}</p>}
                <p>{fromReport ? "历史方案报告 · 货架与店铺自播" : "演示预测"}</p>
              </div>
              {stale && <span className="status watch"><CircleAlert size={14} aria-hidden />有改动待预测</span>}
            </div>
            {resultCodes.length > 0 && (
              <ul className="sku-chips outcome-codes" aria-label="预测商品编码">
                {resultCodes.map((code) => <li key={code}><span>{code}</span></li>)}
              </ul>
            )}
            <div className="outcome-grid" aria-live="polite">
              <div><span>预计销量变化</span><strong>{signed(plan.incr_units_mean)}{integer(Math.abs(plan.incr_units_mean))} <small>件</small></strong><small>预计范围 {integer(plan.incr_units_p10)} 至 {integer(plan.incr_units_p90)} 件</small></div>
              <div><span>预计利润变化</span><strong className={plan.incr_profit_mean < 0 ? "negative" : "positive"}>{signed(plan.incr_profit_mean)}{tenThousands(Math.abs(plan.incr_profit_mean))} <small>万元</small></strong><small>预计范围 {tenThousands(plan.incr_profit_p10)} 至 {tenThousands(plan.incr_profit_p90)} 万元</small></div>
              <div><span>比平时多赚的机会</span><strong>{percent(plan.p_profit_positive)}</strong><small>多次预测中，比平时多赚的比例</small></div>
            </div>
            <div className="plan-summary">
              <span>平均到手价（叠券前 / 后） <b>{percent(plan.implied_std_price_ratio)} / {percent(plan.implied_peak_price_ratio)}</b></span>
              <span>与平时优惠相比 <b>直降 {pp(plan.avg_x_price)} · 叠券 {pp(plan.avg_x_order)} · 赠品 {pp(plan.avg_x_gift)}</b></span>
              <a className="text-link" href={`data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`} download="pending_plans.csv"><Download size={15} aria-hidden />{usesReference ? "下载参照日期的方案表" : "下载方案表"}</a>
            </div>
          </section>
          {warnings.length > 0 && (
            <section className="panel warning-panel" aria-labelledby="warning-heading">
              <div className="panel-header"><h2 id="warning-heading"><CircleAlert size={16} aria-hidden />哪些优惠以往较少见</h2></div>
              <ul>{warnings.map((warning) => <li key={`${warning.unit}-${warning.variable}`}><strong>{warning.unit} · {modelFields.find(({ key }) => key === warning.variable)?.label}</strong> {pp(warning.plan)} · 过去 95% 的日期最多 {pp(warning.hist_p95)} · 过去最多 {pp(warning.hist_max)} · {warning.plan > warning.hist_max ? "超过以往优惠，预测参考性较低" : "接近以往最大优惠"}</li>)}</ul>
            </section>
          )}
          <section className="panel curve-panel" aria-labelledby="curve-heading">
            <div className="panel-header">
              <div><h2 id="curve-heading">不同优惠下能赚多少</h2><p>{business ? "保持叠券前价格和赠品不变，每档多给 2 点券优惠，比较 11 档利润。" : "保持券和赠品不变，每档多降 2.5 点，比较 11 档利润。"}</p></div>
              <span className="label-chip">{business ? "叠券后到手价" : "比平时多降"}</span>
            </div>
            <div className="chart-topline"><span>比平时多赚（万元）</span><div className="legend"><span><i className="band-key" />预计范围</span><span><i className="scan-flag-key" />优惠超过以往最大</span></div></div>
            <Plot key={JSON.stringify(result.input)} points={chart} primaryLabel="利润变化" axisFormat="money" ariaLabel={`${scanLabel}与利润变化`} highlight={currentPoint >= 0 ? currentPoint : undefined} />
            <p className="scan-axis-label">{scanLabel}</p>
          </section>
          <section className="panel" aria-labelledby="breakdown-heading">
            <div className="panel-header"><div><h2 id="breakdown-heading">利润为什么会变</h2><p>和同一时期保持平日优惠相比</p></div></div>
            <div className="breakdown">
              {parts.map((part) => <div className="break-part" key={part.label}><span>{part.label}</span><div aria-hidden><i className={part.value < 0 ? "loss-bar" : ""} style={{ width: `${Math.abs(part.value) / maxPart * 100}%` }} /></div><strong className={part.value < 0 ? "negative" : "positive"}>{money(part.value)}</strong></div>)}
              <div className="break-total"><strong>合计利润变化</strong><strong className={plan.incr_profit_mean < 0 ? "negative" : "positive"}>{money(plan.incr_profit_mean)}</strong></div>
            </div>
          </section>
        </div>
      </div>
      <p className="method-note"><Info size={16} aria-hidden /><span>{fromReport
        ? "以上为报告保存的结果。相同设置可沿用报告参照日期。修改优惠或费用后，页面会重新做演示预测。"
        : "预测按所选商品的优惠计算。平台大促、广告和达人直播按参照时期保留，销量和利润会计入活动前后及同类商品的变化。"}</span></p>
    </>
  );
}
