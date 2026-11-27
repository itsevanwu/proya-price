import Link from "next/link";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { Plot, type PlotPoint } from "@/components/plot";
import { integer, money, percent } from "@/lib/format";
import { reportPresets } from "@/lib/plan";
import { simulate } from "@/lib/simulation";

export function PlanComparison() {
  const plans = [reportPresets.P1, reportPresets.P2].map((plan) => {
    const result = simulate(plan)!;
    const profitByDepth = new Map(result.depth_scan.map((point) => {
      const depth = Number(((plan.std_price_ratio - point.value) * 100).toFixed(4));
      return [depth, point.incr_profit_mean] as const;
    }));
    return { plan, metrics: result.pending_plan_sim, profitByDepth };
  });
  const [p1, p2] = plans;
  const points: PlotPoint[] = [];
  for (const [depth, primary] of p1.profitByDepth) {
    const secondary = p2.profitByDepth.get(depth);
    if (secondary !== undefined) points.push({ x: depth, label: `${depth} 点`, primary, secondary });
  }
  points.sort((a, b) => a.x - b.x);
  const [higher, lower] = [...plans].sort((a, b) => b.metrics.incr_profit_mean - a.metrics.incr_profit_mean);
  const gain = higher.metrics.incr_profit_mean - lower.metrics.incr_profit_mean;

  return (
    <>
      <p>在红宝石精华 618 的两套方案中，<strong>{higher.plan.plan_id} 的预计增量利润比 {lower.plan.plan_id} 高 {money(gain, 2).replace("+", "")}</strong>。</p>
      <p>两套方案用的是同一商品、同一档期（2025 年 6 月 1–3 日），固定活动费用均为 0 元。</p>
      {points.length > 0 && (
        <figure className="panel chat-profit-curve">
          <figcaption>折扣力度与预计增量利润</figcaption>
          <div className="chart-topline">
            <span>预计增量利润（万元）</span>
            <div className="legend">
              <span><i className="actual-key" />P1 · 规范价 {percent(p1.plan.std_price_ratio, 0)}</span>
              <span><i className="predicted-key" />P2 · 规范价 {percent(p2.plan.std_price_ratio, 0)}</span>
            </div>
          </div>
          <Plot points={points} primaryLabel="P1 增量利润" secondaryLabel="P2 增量利润" axisFormat="money"
            markers={plans.map(({ plan, metrics }) => ({
              x: (plan.std_price_ratio - plan.peak_price_ratio) * 100, value: metrics.incr_profit_mean,
              label: plan.plan_id, series: plan.plan_id === "P1" ? "primary" : "secondary",
            }))}
            ariaLabel="红宝石精华 618 两套方案的叠券深度与预计增量利润" />
          <p className="scan-axis-label">叠券深度（占零售价的百分点）</p>
          <div className="chat-curve-presets">{plans.map(({ plan, metrics }) => (
            <span key={plan.plan_id}><b>{plan.plan_id}</b> 到手价 {percent(plan.std_price_ratio, 0)} → {percent(plan.peak_price_ratio, 0)}，预计增量利润 <b>{money(metrics.incr_profit_mean, 2)}</b></span>
          ))}</div>
        </figure>
      )}
      <details className="chat-details">
        <summary><ChevronRight size={15} aria-hidden />查看两档折扣的销量与利润</summary>
        <div className="chat-plan-grid">{plans.map(({ plan, metrics }) => (
          <section key={plan.plan_id}>
            <h3>{plan.plan_id} · {plan.plan_id === "P1" ? "中等力度" : "加深力度"}</h3>
            <dl>
              <dt>规范 / 极限到手价占零售价</dt><dd>{percent(plan.std_price_ratio, 0)} / {percent(plan.peak_price_ratio, 0)}</dd>
              <dt>预计增量销量</dt><dd>{integer(metrics.incr_units_mean)} 件</dd>
              <dt>预计增量利润</dt><dd>{money(metrics.incr_profit_mean, 2)}</dd>
              <dt>利润区间 P10–P90</dt><dd>{money(metrics.incr_profit_p10)} 至 {money(metrics.incr_profit_p90)}</dd>
            </dl>
            <Link className="text-link" href={`/simulation?plan=${plan.plan_id}`}>调整 {plan.plan_id} 方案<ArrowUpRight size={14} aria-hidden /></Link>
          </section>
        ))}</div>
      </details>
    </>
  );
}
