import { activities, dataChecks, getPerformance, model } from "./demo-data";
import { integer, money, percent } from "./format";
import { defaultInput, findScenario, initialSimulation, scenarios, simulate } from "./simulation";

export const questions = [
  { id: "fit", category: "拟合与回测", question: "拟合 R² 很高，为什么还要看回测？" },
  { id: "checks", category: "数据检查", question: "哪些数据检查项需要优先处理？" },
  { id: "activity", category: "活动增量", question: "哪个活动的增量利润最高？" },
  { id: "simulation", category: "反事实模拟", question: "加大优惠力度，利润会更高吗？" },
  { id: "diagnostics", category: "模型诊断", question: "最大 R-hat 代表什么？" },
] as const;

export type Topic = (typeof questions)[number]["id"];
export type Answer = {
  topic: Topic | null;
  category: string;
  title: string;
  takeaway: string;
  metrics?: { label: string; value: string }[];
  points?: string[];
  source?: { label: string; href: string };
};

export function findQuestion(id: unknown) {
  return questions.find((question) => question.id === id);
}

function matchQuestion(text: string) {
  if (/r[\s-]?hat|收敛|方差膨胀|共线|vif|后验|先验/i.test(text)) return "diagnostics";
  if (/缺失|缺口|数据检查|数据校验|接口|对账|映射|成本覆盖/.test(text)) return "checks";
  if (/反事实|力度|折扣|降价|让利|[叠增]券|加[大深]|模拟|促销方案/.test(text)) return "simulation";
  if (/哪个活动|活动排名|增量利润|活动增量|达人专场|活动.{0,5}最[赚好高]/.test(text)) return "activity";
  if (/拟合|回测|wape|r[²2]|预测|误差|覆盖率/i.test(text)) return "fit";
  return null;
}

export function respond(message: string, requested?: Topic, previous?: Topic): Answer {
  const isFollowup = /^(那|所以|继续|能|可以)?(再)?(具体说说|展开说说|有什么依据|为什么|怎么理解|这是什么意思|举个例子)[？?。！!]*$/.test(message);
  const topic = requested ?? matchQuestion(message) ?? (isFollowup ? previous : undefined);
  const category = findQuestion(topic)?.category ?? "模型问答";

  switch (topic) {
    case "fit": {
      const { trainingMetrics, fixedMetrics } = getPerformance("all");
      return {
        topic, category,
        title: isFollowup ? "用活动窗口定位预测误差" : "先看回测，再判断模型能否预测",
        takeaway: "训练拟合衡量模型还原已见数据的能力。固定回测用训练截止日之后的数据，衡量预测新日期的误差。",
        metrics: [
          { label: "训练样本 R²", value: trainingMetrics.r2.toFixed(3) },
          { label: "固定回测 WAPE", value: percent(fixedMetrics.wape) },
          { label: "活动窗口 WAPE", value: fixedMetrics.activityWape === null ? "无活动" : percent(fixedMetrics.activityWape) },
        ],
        points: ["看整体 WAPE 时同时看朴素基准，判断模型增加了多少预测价值。", "大促尖峰容易被低估，排期和备货可单独参考活动窗误差及区间覆盖率。"],
        source: { label: "查看固定与滚动回测", href: "/?tab=fit#validation" },
      };
    }
    case "checks": {
      const open = dataChecks.filter((check) => check.status === "watch");
      return {
        topic, category,
        title: isFollowup ? "先核对源表，再补齐赠品成本" : "优先核对销量缺口和赠品成本",
        takeaway: "销量缺口会影响拟合与常态基准。赠品成本缺失会影响活动增量利润的估算。",
        metrics: open.map((check) => ({ label: check.name, value: check.value })),
        points: open.map((check) => check.detail),
        source: { label: "查看数据检查项", href: "/?tab=data" },
      };
    }
    case "activity": {
      const best = [...activities].sort((left, right) => right.profit - left.profit)[0];
      const live = activities.find((activity) => activity.id === "live")!;
      return {
        topic, category,
        title: `${best.name}的增量利润最高`,
        takeaway: `在看板的 ${activities.length} 个演示活动中，${best.name}相对常态基准增加 ${money(best.profit).slice(1)}利润。`,
        metrics: [
          { label: `${best.name}增量销量`, value: `+${integer(best.lift)} 件` },
          { label: `${live.name}增量利润`, value: money(live.profit) },
        ],
        points: ["活动排序采用扣除价格让利、赠品、额外佣金和固定投入后的增量利润。", "达人专场存在增量销量，利润仍可能为负。"],
        source: { label: "查看活动增量表", href: "/?tab=drivers#activities" },
      };
    }
    case "simulation": {
      const example = simulate(scenarios[0], { ...defaultInput, price: 13, coupon: 7, gift: 4 });
      const scenario = findScenario(defaultInput.scenarioId)!;
      return {
        topic, category,
        title: "更深的优惠可能压低增量利润",
        takeaway: `以${scenario.name}为例，额外力度提高到 ${example.totalDepth} 点后，增量销量上升，价格让利和赠品支出也增加。`,
        metrics: [
          { label: `推荐档 · ${initialSimulation.totalDepth} 点`, value: money(initialSimulation.profit) },
          { label: `加码档 · ${example.totalDepth} 点`, value: money(example.profit) },
        ],
        points: ["常态基准保留日常优惠，模拟扣除常态会购买的顾客获得的额外优惠。", `该活动的历史力度上限在演示中设为 ${scenario.historicalMax} 点，加码档属于外推。`],
        source: { label: "打开模拟并比较力度", href: "/simulation" },
      };
    }
    case "diagnostics":
      return {
        topic, category,
        title: isFollowup ? "同时核对预测和促销变量稳定性" : "R-hat 衡量采样链之间的一致性",
        takeaway: "R-hat 越接近 1，采样链的结果越一致。业务使用还要结合回测误差、后验预测和变量共线性。",
        metrics: [{ label: "演示最大 R-hat", value: model.maxRhat.toFixed(3) }, { label: "演示检查阈值", value: "≤ 1.05" }],
        points: ["在模型诊断中查看 VIF，识别直降和大促节点同步变化的变量。", "当两种回归设定下的系数方向不一致时，可以先做敏感性分析。"],
        source: { label: "查看模型诊断", href: "/?tab=diagnostics" },
      };
    default:
      return {
        topic: null, category,
        title: "可以从这次模型演示的问题入手",
        takeaway: "问答当前覆盖拟合与回测、数据检查、活动增量、反事实模拟和收敛诊断。可以点击左侧问题，或者输入包含这些主题的问法。",
      };
  }
}
