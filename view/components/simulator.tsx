"use client";

import { ArrowRight, CircleAlert, FlaskConical, SlidersHorizontal, X } from "lucide-react";
import { useMemo, useRef, useState, type FormEvent } from "react";
import { integer, percent } from "@/lib/format";
import { isBusiness, modelFields, planHistory, reportPresets, type Plan } from "@/lib/plan";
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
type Prediction = { result: SimulationResult; draft: Draft };

function payload(draft: Draft) {
  const { plan_id, plan_name, scope, start, end } = draft;
  const shared = { plan_id, plan_name, scope, start, end, fixed_cost: Number(draft.fixed_cost) };
  const fields = draft.mode === "business" ? businessFields : modelFields;
  const rates = Object.fromEntries(fields.map(({ key }) => [key, draft[key] === "" ? undefined : Number(draft[key]) / 100]));
  return { ...shared, ...rates };
}

function planLabel(id: string) {
  return id === "CUSTOM" ? "自定义" : id;
}

function ScanChart({ result }: { result: SimulationResult }) {
  const { input, depth_scan: scan } = result;
  const business = isBusiness(input);
  const axisLabel = business ? "叠券后到手价占零售价" : "比平时多降（百分点）";
  const chart = useMemo(() => [...scan]
    .sort((left, right) => business ? right.value - left.value : left.value - right.value)
    .map((point) => ({
      x: point.value,
      label: business ? percent(point.value) : `${Number((point.value * 100).toFixed(1))} 点`,
      primary: point.incr_profit_mean,
      low: point.incr_profit_p10,
      high: point.incr_profit_p90,
      flagged: point.extrapolated,
    })), [scan, business]);
  const current = business ? input.peak_price_ratio : input.x_price;
  const highlight = chart.findIndex((point) => Math.abs(point.x - current) < 0.000001);
  const title = `${planLabel(input.plan_id)} · ${input.plan_name}`;

  return (
    <article className="panel scan-chart">
      <div className="panel-header"><h3>{title}</h3></div>
      <div className="chart-topline">利润变化（万元）</div>
      <Plot key={JSON.stringify(input)} points={chart} primaryLabel="利润变化" axisFormat="money"
        ariaLabel={`${title}，${axisLabel}与利润变化`} showPoints highlight={highlight >= 0 ? highlight : undefined} />
      <p className="scan-axis-label">{axisLabel}</p>
    </article>
  );
}

function ResultsTable({ predictions }: { predictions: Prediction[] }) {
  return (
    <div className="table-scroll" role="region" aria-label="方案预测结果表，可横向滚动" tabIndex={0}>
      <table className="forecast-table" aria-labelledby="outcome-heading">
        <thead>
          <tr>
            <th scope="col">方案</th><th scope="col">名称</th><th scope="col">参与商品</th>
            <th scope="col">活动开始</th><th scope="col">活动结束</th><th scope="col" className="num">商品数</th>
            <th scope="col" className="num">叠券前到手价<small>占零售价</small></th>
            <th scope="col" className="num">叠券后到手价<small>占零售价</small></th>
            <th scope="col" className="num">销量变化<small>件</small></th>
            <th scope="col" className="num">利润变化<small>元</small></th>
            <th scope="col" className="num">利润区间下限<small>元</small></th>
            <th scope="col" className="num">利润区间上限<small>元</small></th>
            <th scope="col" className="num">多赚概率</th>
            <th scope="col" className="num">价格让利<small>元</small></th>
            <th scope="col" className="num">固定费用<small>元</small></th>
          </tr>
        </thead>
        <tbody>
          {predictions.map(({ result: { input, pending_plan_sim: plan } }) => (
            <tr key={input.plan_id}>
              <th scope="row">{planLabel(input.plan_id)}</th>
              <td className="forecast-name">{plan.plan_name}</td>
              <td className="forecast-scope">{displayScope(plan.scope)}</td>
              <td><time dateTime={input.start}>{input.start}</time></td>
              <td><time dateTime={input.end}>{input.end}</time></td>
              <td className="num">{integer(plan.n_units)}</td>
              <td className="num">{percent(plan.implied_std_price_ratio)}</td>
              <td className="num">{percent(plan.implied_peak_price_ratio)}</td>
              <td className={`num ${plan.incr_units_mean < 0 ? "negative" : ""}`}>{integer(plan.incr_units_mean)}</td>
              <td className={`num ${plan.incr_profit_mean < 0 ? "negative" : ""}`}>{integer(plan.incr_profit_mean)}</td>
              <td className="num">{integer(plan.incr_profit_p10)}</td>
              <td className="num">{integer(plan.incr_profit_p90)}</td>
              <td className="num">{percent(plan.p_profit_positive, 0)}</td>
              <td className="num">{integer(plan.price_giveaway_leak)}</td>
              <td className="num">{integer(plan.fixed_cost)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Simulator({ presets }: { presets: SimulationResult[] }) {
  const [isCustom, setIsCustom] = useState(false);
  const [presetRuns, setPresetRuns] = useState(() => presets.map((result) => ({ result, draft: makeDraft(result.input) })));
  const [referenceDraft, setReferenceDraft] = useState(() => makeDraft(presets[0].input));
  const [customDraft, setCustomDraft] = useState(() => ({
    ...makeDraft(presets[0].input), plan_id: "CUSTOM", plan_name: "", scope: "", fixed_cost: "0",
  }));
  const draft = isCustom ? customDraft : referenceDraft;
  const [customRun, setCustomRun] = useState<Prediction | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const resultArea = useRef<HTMLDivElement>(null);

  const selectedCodes = scopeTokens(draft.scope);
  const predictions = isCustom ? (customRun ? [customRun] : []) : presetRuns;
  const submitted = predictions.find((prediction) => prediction.draft.plan_id === draft.plan_id)?.draft;
  const stale = submitted && JSON.stringify(draft) !== JSON.stringify(submitted);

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
      const prediction = { result: await response.json() as SimulationResult, draft };
      if (isCustom) setCustomRun(prediction);
      else setPresetRuns((current) => current.map((saved) => saved.draft.plan_id === draft.plan_id ? prediction : saved));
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
              <button type="button" aria-pressed={!isCustom} onClick={() => { setIsCustom(false); setError(""); }}>预设方案</button>
              <button type="button" aria-pressed={isCustom} onClick={() => { setIsCustom(true); setError(""); }}>自定义方案</button>
            </div>
            <div className={isCustom ? undefined : "plan-identity-grid"}>
              {!isCustom && (
                <div className="plan-field">
                  <label className="field-label" htmlFor="plan-example">选择方案</label>
                  <Dropdown id="plan-example" label="选择方案" value={draft.plan_id}
                    options={exampleOptions} onChange={(id) => {
                      const saved = presetRuns.find((prediction) => prediction.draft.plan_id === id);
                      if (saved) { setReferenceDraft(saved.draft); setError(""); }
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
                <><p className="field-label">参与商品</p><p className="plan-scope-display">{displayScope(draft.scope)}</p></>
              )}
            </div>
            <div className="plan-date-grid">
              <div className="plan-field">
                <label className="field-label" htmlFor="start">活动开始日期</label>
                <input id="start" type="date" min={planHistory.start} required value={draft.start} onChange={(event) => edit("start", event.target.value)} />
              </div>
              <div className="plan-field">
                <label className="field-label" htmlFor="end">活动结束日期</label>
                <input id="end" type="date" min={draft.start || planHistory.start} required value={draft.end} onChange={(event) => edit("end", event.target.value)} />
              </div>
            </div>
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

        {predictions.length > 0 && (
          <div className="panel-stack" aria-busy={pending} ref={resultArea}>
            <section className="panel" aria-labelledby="outcome-heading">
              <div className="panel-header">
                <h2 id="outcome-heading">预测结果</h2>
                {stale && <span className="status watch"><CircleAlert size={14} aria-hidden />有改动待预测</span>}
              </div>
              <ResultsTable predictions={predictions} />
            </section>
            <section aria-labelledby="curve-heading">
              <div className="panel-header scan-heading">
                <div><h2 id="curve-heading">力度扫描</h2><p>每次只调整一项优惠，比较不同力度下的利润变化。</p></div>
                <div className="legend"><span><i className="band-key" />预计利润区间</span><span><i className="scan-flag-key" />优惠超过以往最大</span></div>
              </div>
              <div className="scan-grid">
                {predictions.map(({ result }) => <ScanChart key={result.input.plan_id} result={result} />)}
              </div>
            </section>
          </div>
        )}
      </div>
    </>
  );
}
