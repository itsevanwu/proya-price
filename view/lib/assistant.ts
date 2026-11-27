import { activities, dataChecks, diagnostics, getPerformance } from "./demo-data";
import { integer, money, percent, tenThousands } from "./format";
import { defaultPlan, deeperCouponPlan } from "./plan";
import { findQuestion, type Answer, type Topic } from "./questions";
import { simulate } from "./simulation";

function matchQuestion(text: string) {
  if (/r[\s-]?hat|收敛|方差膨胀|共线|vif|后验|先验|可靠|谨慎|信得过|结果稳定/i.test(text)) return "diagnostics";
  if (/缺失|缺口|数据检查|数据校验|接口|对账|映射|成本覆盖|补齐|漏记|漏传/.test(text)) return "checks";
  if (/反事实|力度|折扣|降价|让利|[叠增用]券|多.*券|加[大深]|模拟|试算|促销方案|历史窗口|未来日期/.test(text)) return "simulation";
  if (/[哪比]场活动|哪个活动|活动排名|增量利润|活动增量|达人专场|活动.{0,5}最[赚好高]|额外利润|多赚/.test(text)) return "activity";
  if (/拟合|回测|wape|r[²2]|预测|误差|覆盖率|销量.{0,4}准/i.test(text)) return "fit";
  return null;
}

export function respond(message: string, requested?: Topic, previous?: Topic): Answer {
  const isFollowup = /^(那|所以|继续|能|可以)?(再)?(具体说说|展开说说|有什么依据|为什么|怎么理解|这是什么意思|举个例子)[？?。！!]*$/.test(message);
  const topic = requested ?? matchQuestion(message) ?? (isFollowup ? previous : undefined);
  const category = findQuestion(topic)?.category ?? "经营问答";

  switch (topic) {
    case "fit": {
      const { trainingMetrics, fixedMetrics } = getPerformance("all");
      return {
        topic, category,
        title: isFollowup ? "大促几天的误差要单独看" : "看后来的销量，才能判断预测准不准",
        takeaway: "过去销量还原得好，说明当时的走势能解释得通。要判断未来几天的预测是否有用，需要用后来发生的销量核对。",
        metrics: [
          { label: "历史销量还原度", value: percent(trainingMetrics.r2) },
          { label: "后续销量预测误差", value: percent(fixedMetrics.wape) },
          { label: "活动期间预测误差", value: fixedMetrics.activityWape === null ? "无活动" : percent(fixedMetrics.activityWape) },
        ],
        points: ["把每天多估或少估的件数加起来，再除以实际销量，可以看出总共差了多少。", "备货时单独看大促几天的误差和预计范围，平日的平均数字容易掩盖大促少估的情况。"],
        source: { label: "看预测和实际差多少", href: "/?tab=fit#validation" },
      };
    }
    case "checks": {
      const open = dataChecks.filter((check) => check.status === "watch");
      return {
        topic, category,
        title: isFollowup ? "先查销量漏记，再补赠品成本" : "优先补齐销量和赠品成本",
        takeaway: "漏记销量会让平日的销量看起来偏低。赠品成本漏填，会让活动利润看起来偏高。",
        metrics: open.map((check) => ({ label: check.name, value: check.value })),
        points: open.map((check) => check.detail),
        source: { label: "查看数据检查", href: "/?tab=data" },
      };
    }
    case "activity": {
      const best = [...activities].sort((left, right) => right.profit - left.profit)[0];
      const live = activities.find((activity) => activity.id === "live")!;
      return {
        topic, category,
        title: `${best.name}带来的额外利润最多`,
        takeaway: `在看板的 ${activities.length} 场演示活动中，${best.name}比保持平日优惠多赚 ${tenThousands(best.profit)} 万元。`,
        metrics: [
          { label: `${best.name}多卖`, value: `${integer(best.lift)} 件` },
          { label: `${live.name}利润变化`, value: money(live.profit) },
        ],
        points: ["这里的利润扣除了降价少收的钱、赠品成本、额外佣金和活动费用。", "夏季达人专场虽然多卖了商品，收费和让利合计也把利润拉低了。"],
        source: { label: "比较各场活动的销售与利润", href: "/?tab=drivers#activities" },
      };
    }
    case "simulation": {
      const standard = simulate(defaultPlan)!.pending_plan_sim;
      const deeper = simulate(deeperCouponPlan)!.pending_plan_sim;
      return {
        topic, category,
        title: "多给券可能多卖，利润也可能更少",
        takeaway: `在演示的 618 活动中，叠券前价格保持 ${percent(defaultPlan.std_price_ratio, 0)}。把叠券后到手价从零售价的 ${percent(defaultPlan.peak_price_ratio, 0)} 降到 ${percent(deeperCouponPlan.peak_price_ratio, 0)}，销量增加，降价少收的钱也变多。`,
        metrics: [
          { label: `叠券后 ${percent(defaultPlan.peak_price_ratio, 0)} · 利润变化`, value: money(standard.incr_profit_mean) },
          { label: `叠券后 ${percent(deeperCouponPlan.peak_price_ratio, 0)} · 利润变化`, value: money(deeper.incr_profit_mean) },
        ],
        points: ["两档用同一段活动日期和同一份费用。赠品、平台大促、广告和达人直播都按当时的情况。", "第二档的券优惠超过过去最高水平，试算结果的参考性较低。"],
        source: { label: "试算不同优惠", href: "/simulation" },
      };
    }
    case "diagnostics":
      return {
        topic, category,
        title: isFollowup ? "看大促日和赠品的判断是否一致" : "大促高点和赠品效果要多核对",
        takeaway: "同一批数据多算几次，整体判断比较一致。部分大促日的销量估得偏低，对赠品的判断也会随计算方式变化。",
        metrics: [
          { label: "多次计算是否一致", value: diagnostics[0].value },
          { label: "两种算法对照", value: diagnostics[3].value },
        ],
        points: [diagnostics[2].detail, "如果用这些结果做备货或估赠品费用，可以再对一遍同类活动的实销和成本。"],
        source: { label: "查看结果可靠性", href: "/?tab=diagnostics" },
      };
    default:
      return {
        topic: null, category,
        title: "可以问一个销售或促销问题",
        takeaway: "试试问哪场活动多赚了多少钱、预测销量差多少，或者多发一张券会怎样影响利润。",
      };
  }
}
