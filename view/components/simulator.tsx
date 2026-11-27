"use client";

import { ArrowRight, CalendarDays, CircleAlert, FlaskConical, Info, RotateCcw, SlidersHorizontal } from "lucide-react";
import { useMemo, useState, type FormEvent } from "react";
import { integer, money, percent, signed, tenThousands } from "@/lib/format";
import { defaultInput, findScenario, initialSimulation, knobs, scenarios, type Depth, type ScenarioInput, type SimulationResult } from "@/lib/simulation";
import { Plot } from "./plot";

export function Simulator() {
  const [input, setInput] = useState<ScenarioInput>(defaultInput);
  const [result, setResult] = useState(initialSimulation);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  const scenario = findScenario(input.scenarioId)!;
  const resultScenario = findScenario(result.input.scenarioId)!;
  const stale = result.input.scenarioId !== input.scenarioId || knobs.some(({ key }) => input[key] !== result.input[key]);
  const chart = useMemo(() => result.curve.map((point) => ({
    x: point.depth, label: `${Number(point.depth.toFixed(1))}点`, primary: point.profit,
  })), [result.curve]);
  const currentPoint = chart.findIndex((point) => Math.abs(point.x - result.totalDepth) < 0.01);
  const draftDepth = input.price + input.coupon + input.gift;
  const scale = Math.max(...result.parts.map((part) => Math.abs(part.value)), 1);

  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error ?? "运行失败，请再试一次。");
      }
      setResult(await response.json() as SimulationResult);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "运行失败，请再试一次。");
    } finally {
      setPending(false);
    }
  }

  function applyDepth(depth: Depth) {
    setError("");
    setInput({ scenarioId: scenario.id, ...depth });
  }

  return (
    <>
      <header className="page-heading" data-enter>
        <div>
          <p className="section-kicker">活动方案测算</p>
          <h1>反事实模拟</h1>
          <p className="page-subtitle">调整直降、叠券和赠品力度，比较方案相对常态的销量与利润变化。</p>
        </div>
      </header>
      <div className="simulation-grid">
        <form className="panel parameter-panel" onSubmit={run} aria-labelledby="parameter-heading">
          <div className="panel-header">
            <div><h2 id="parameter-heading"><SlidersHorizontal size={17} aria-hidden />方案参数</h2><p>选择活动模板和额外优惠力度。</p></div>
            <button type="button" className="icon-button" aria-label="恢复推荐参数" title="恢复推荐参数" onClick={() => applyDepth(scenario.depth)} disabled={pending}><RotateCcw size={16} aria-hidden /></button>
          </div>
          <fieldset disabled={pending}>
            <label className="field-label" htmlFor="scenario">活动模板</label>
            <select id="scenario" value={input.scenarioId} onChange={(event) => {
              const next = findScenario(event.target.value)!;
              setError("");
              setInput({ scenarioId: next.id, ...next.depth });
            }}>
              {scenarios.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
            </select>
            <div className="scenario-context"><CalendarDays size={14} aria-hidden />{scenario.period} · {scenario.unit} · {scenario.channel}</div>
            <div className="preset-row" aria-label="力度快捷档位">
              <button type="button" onClick={() => applyDepth({ price: 0, coupon: 0, gift: 0 })}>常态基准</button>
              <button type="button" onClick={() => applyDepth(scenario.depth)}>推荐档</button>
              <button type="button" onClick={() => applyDepth({ price: 13, coupon: 7, gift: 4 })}>加码档</button>
            </div>
            {knobs.map(({ key, label, max, help }) => (
              <div className="range-field" key={key}>
                <div className="range-label"><label htmlFor={key}>{label}</label><output htmlFor={key}>{input[key]} <small>点</small></output></div>
                <input id={key} type="range" min={0} max={max} value={input[key]} aria-describedby={`${key}-help`} onChange={(event) => setInput({ ...input, [key]: Number(event.target.value) })} style={{ "--fill": `${input[key] / max * 100}%` } as React.CSSProperties} />
                <small id={`${key}-help`}>{help}</small>
              </div>
            ))}
            {draftDepth > scenario.historicalMax && <p className="inline-note warning"><CircleAlert size={15} aria-hidden />总力度 {draftDepth} 点超过演示历史上限 {scenario.historicalMax} 点。</p>}
            <button type="submit" className="button primary run-button"><FlaskConical size={17} aria-hidden />{pending ? "正在模拟…" : "运行模拟"}<ArrowRight size={16} className="push-right" aria-hidden /></button>
            {error && <p className="inline-note warning" role="alert">{error}</p>}
          </fieldset>
        </form>

        <div className="panel-stack result-area" aria-busy={pending}>
          <section className="panel outcome" aria-labelledby="outcome-heading">
            <div className="panel-header">
              <div><h2 id="outcome-heading">方案结果</h2><p>{resultScenario.name} · 已计算力度 {result.totalDepth} 点</p></div>
              {stale && <span className="status watch"><CircleAlert size={14} aria-hidden />有参数待运行</span>}
              {!stale && result.outsideHistory && <span className="status watch"><CircleAlert size={14} aria-hidden />历史范围外</span>}
            </div>
            <div className="outcome-grid" aria-live="polite">
              <div><span>增量销量</span><strong>{signed(result.extraUnits)}{integer(result.extraUnits)} <small>件</small></strong><small>较常态 {signed(result.lift)}{percent(result.lift)}</small></div>
              <div><span>增量利润</span><strong className={result.profit < 0 ? "negative" : "positive"}>{signed(result.profit)}{tenThousands(Math.abs(result.profit))} <small>万元</small></strong><small>扣除额外成本与投入</small></div>
              <div><span>方案平均实收</span><strong>{result.averagePrice.toFixed(2)} <small>元/件</small></strong><small>常态 {result.baseline.averagePrice.toFixed(2)} 元/件</small></div>
            </div>
          </section>
          <section className="panel curve-panel" aria-labelledby="curve-heading">
            <div className="panel-header"><div><h2 id="curve-heading">力度与增量利润</h2><p>按已计算方案的优惠组合等比例缩放{result.totalDepth === 0 ? "（采用模板配比）" : ""}</p></div><span className="label-chip">当前 {result.totalDepth} 点</span></div>
            <div className="chart-topline"><span>增量利润（万元）</span></div>
            <Plot key={JSON.stringify(result.input)} points={chart} primaryLabel="增量利润" axisFormat="money" ariaLabel="折扣力度与增量利润响应曲线" highlight={currentPoint} />
          </section>
        </div>
      </div>
      <section className="panel breakdown-panel" aria-labelledby="breakdown-heading">
        <div className="panel-header"><div><h2 id="breakdown-heading">增量利润分解</h2><p>{resultScenario.name} · 方案销量 {integer(result.units)} 件，常态基准 {integer(result.baseline.units)} 件</p></div></div>
        <div className="breakdown">
          {result.parts.map((part) => <div className="break-part" key={part.label}><span>{part.label}</span><div aria-hidden><i className={part.value < 0 ? "loss-bar" : ""} style={{ width: `${Math.abs(part.value) / scale * 100}%` }} /></div><strong className={part.value < 0 ? "negative" : "positive"}>{money(part.value)}</strong></div>)}
          <div className="break-total"><strong>合计增量利润</strong><strong className={result.profit < 0 ? "negative" : "positive"}>{money(result.profit)}</strong></div>
        </div>
      </section>
      <p className="method-note"><Info size={16} aria-hidden /><span>0 点代表保留日常优惠、不执行活动。演示用饱和响应和固定成本参数计算，达人专场还包含达人流量与额外佣金。</span></p>
    </>
  );
}
