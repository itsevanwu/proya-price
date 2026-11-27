import Link from "next/link";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { integer, money, percent } from "@/lib/format";
import { reportPresets } from "@/lib/plan";
import { simulate } from "@/lib/simulation";

export function PlanComparison() {
  const plans = [reportPresets.P1, reportPresets.P2].map((plan) => ({
    plan, metrics: simulate(plan)!.pending_plan_sim,
  }));
  const [higher, lower] = [...plans].sort((a, b) => b.metrics.incr_profit_mean - a.metrics.incr_profit_mean);
  const gain = higher.metrics.incr_profit_mean - lower.metrics.incr_profit_mean;

  return (
    <>
      <p>按红宝石精华 618 的报告预设，<strong>{higher.plan.plan_id} 的预计增量利润比 {lower.plan.plan_id} 高 {money(gain).replace("+", "")}</strong>。</p>
      <p>两套方案用的是同一商品、同一档期（2025 年 6 月 1–3 日），固定活动费用均为 0 元。</p>
      <details className="chat-details">
        <summary><ChevronRight size={15} aria-hidden />查看两档折扣的销量与利润<span>v10.1 报告</span></summary>
        <div className="chat-plan-grid">{plans.map(({ plan, metrics }) => (
          <section key={plan.plan_id}>
            <h3>{plan.plan_id} · {plan.plan_id === "P1" ? "中等力度" : "加深力度"}</h3>
            <dl>
              <dt>规范 / 极限到手价占零售价</dt><dd>{percent(plan.std_price_ratio, 0)} / {percent(plan.peak_price_ratio, 0)}</dd>
              <dt>预计增量销量</dt><dd>{integer(metrics.incr_units_mean)} 件</dd>
              <dt>预计增量利润</dt><dd>{money(metrics.incr_profit_mean)}</dd>
              <dt>利润区间 P10–P90</dt><dd>{money(metrics.incr_profit_p10)} 至 {money(metrics.incr_profit_p90)}</dd>
            </dl>
            <Link className="text-link" href={`/simulation?plan=${plan.plan_id}`}>调整 {plan.plan_id} 方案<ArrowUpRight size={14} aria-hidden /></Link>
          </section>
        ))}</div>
      </details>
    </>
  );
}
