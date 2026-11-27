import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { integer, money, percent } from "@/lib/format";
import { reportPresets } from "@/lib/plan";
import { simulate } from "@/lib/simulation";

export function PlanComparison() {
  const plans = [reportPresets.P1, reportPresets.P2].map((plan) => {
    const result = simulate(plan)!;
    return { plan, metrics: result.pending_plan_sim };
  });
  const [higher, lower] = [...plans].sort((a, b) => b.metrics.incr_profit_mean - a.metrics.incr_profit_mean);

  return (
    <section className="panel comparison" aria-labelledby="compare-title">
      <div className="panel-header">
        <div><h2 id="compare-title">红宝石精华 · 618 方案对比</h2>
          <p>2025 年 6 月 1–3 日 · 同一商品、同一档期 · v10.1 报告预设</p></div>
      </div>
      <p className="comparison-summary">以预计增量利润为目标，<b>{higher.plan.plan_id}</b> 比 {lower.plan.plan_id} 高 <b>{money(higher.metrics.incr_profit_mean - lower.metrics.incr_profit_mean).replace("+", "")}</b>。</p>
      <div className="table-scroll" tabIndex={0} aria-label="促销方案对比表">
        <table>
          <thead><tr><th>方案</th><th className="num">规范 / 极限到手价¹</th><th className="num">预计增量销量</th><th className="num">预计增量利润</th><th className="num">利润区间 P10–P90</th><th>调整方案</th></tr></thead>
          <tbody>{plans.map(({ plan, metrics }) => (
            <tr key={plan.plan_id}>
              <th>{plan.plan_id} · {plan.plan_id === "P1" ? "中等力度" : "加深力度"}</th>
              <td className="num">{percent(plan.std_price_ratio, 0)} / {percent(plan.peak_price_ratio, 0)}</td>
              <td className="num">{integer(metrics.incr_units_mean)} 件</td>
              <td className="num">{money(metrics.incr_profit_mean)}</td>
              <td className="num">{money(metrics.incr_profit_p10)} 至 {money(metrics.incr_profit_p90)}</td>
              <td><Link className="text-link" href={`/simulation?plan=${plan.plan_id}`}>模拟 {plan.plan_id}<ArrowRight size={14} aria-hidden /></Link></td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p className="comparison-foot">¹ 到手价占零售价的比例。两套方案的固定活动费用均为 0 元。</p>
    </section>
  );
}
