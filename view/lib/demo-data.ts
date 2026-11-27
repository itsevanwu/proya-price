import { products } from "./products";

export const model = {
  version: "分析版本 V1",
  trainStart: "2024-01-01",
  trainEnd: "2025-12-31",
  testStart: "2026-01-01",
  testEnd: "2026-09-30",
  maxRhat: 1.018,
};

export const units = products.map(({ id, name }) => ({ id, name }));

export type Scope = "all" | (typeof units)[number]["id"];
export type FitMode = "training" | "backtest";
export type FitPoint = {
  date: string;
  actual: number;
  predicted: number;
  lower: number;
  upper: number;
  naive: number;
  activity: boolean;
};

const dailyMs = 86_400_000;

function buildSeries(mode: FitMode, scope: Scope, start: string, end: string, fold = 0): FitPoint[] {
  const periodStart = Date.parse(start);
  const totalDays = Math.round((Date.parse(end) - periodStart) / dailyMs) + 1;
  const profiles = products.map(({ volume }, index) => ({
    level: Math.round(volume * 0.86),
    scale: 0.26 + volume / 2800,
    phase: 0.2 + index * 0.62,
    peak: Math.max(0.45, 1.04 - index * 0.05),
  }));
  const peaks = [[2, 9, 0.85], [3, 8, 0.50], [5, 18, 0.46], [5, 28, 2.55], [6, 18, 3.65], [6, 23, 1.60], [8, 18, 0.9]];
  const sample = scope === "all" ? profiles : [profiles[units.findIndex((unit) => unit.id === scope)]];

  return Array.from({ length: totalDays }, (_, index) => {
    const date = new Date(periodStart + index * dailyMs);
    const day = Math.round((date.getTime() - Date.UTC(date.getUTCFullYear(), 0, 1)) / dailyMs);
    const uplift = peaks.reduce((sum, [month, dayOfMonth, strength]) => {
      const distance = (date.getTime() - Date.UTC(date.getUTCFullYear(), month - 1, dayOfMonth)) / dailyMs;
      return sum + strength * Math.exp(-((distance / 2.65) ** 2));
    }, 0);
    const activity = peaks.some(([month, dayOfMonth]) =>
      Math.abs(date.getTime() - Date.UTC(date.getUTCFullYear(), month - 1, dayOfMonth)) <= 2 * dailyMs);
    const totals = sample.reduce((total, profile) => {
      const trend = profile.level * (1 + day / 570) + profile.scale * 350 * Math.sin(day / 22 + profile.phase);
      const weekly = Math.sin(day * 2 * Math.PI / 7 + profile.phase);
      const wave = Math.sin(day * 2.22 + profile.phase) * profile.scale * 360;
      const actual = Math.round(trend * (1 + 0.17 * weekly + uplift * profile.peak) + wave);
      const bias = mode === "training" ? 0.99 : 0.93 + fold * 0.016;
      const noise = mode === "training" ? 0.148 : 0.275;
      const predicted = Math.round(trend * (bias + 0.12 * weekly + uplift * profile.peak * (mode === "training" ? 0.88 : 0.66 + fold * 0.045)) + profile.level * noise * Math.cos(day * 1.81 + profile.phase));
      const interval = trend * (mode === "training" ? 0.205 : 0.34) + profile.peak * uplift * trend * 0.085;
      return {
        actual: total.actual + actual,
        predicted: total.predicted + predicted,
        lower: total.lower + Math.max(0, Math.round(predicted - interval)),
        upper: total.upper + Math.round(predicted + interval),
        naive: total.naive + Math.round(trend * (1 + 0.04 * weekly)),
      };
    }, { actual: 0, predicted: 0, lower: 0, upper: 0, naive: 0 });
    return { date: date.toISOString().slice(0, 10), activity, ...totals };
  });
}

export function metrics(points: FitPoint[]) {
  const actual = points.reduce((sum, point) => sum + point.actual, 0);
  const mean = actual / points.length;
  const error = points.reduce((sum, point) => sum + Math.abs(point.predicted - point.actual), 0);
  const totalVariance = points.reduce((sum, point) => sum + (point.actual - mean) ** 2, 0);
  const residual = points.reduce((sum, point) => sum + (point.actual - point.predicted) ** 2, 0);
  const covered = points.filter((point) => point.actual >= point.lower && point.actual <= point.upper);
  const naiveError = points.reduce((sum, point) => sum + Math.abs(point.naive - point.actual), 0);
  const activity = points.filter((point) => point.activity);
  const activityError = activity.reduce((sum, point) => sum + Math.abs(point.actual - point.predicted), 0);
  const activityActual = activity.reduce((sum, point) => sum + point.actual, 0);
  return {
    r2: 1 - residual / totalVariance,
    wape: error / actual,
    coverage: covered.length / points.length,
    naiveWape: naiveError / actual,
    activityWape: activityActual > 0 ? activityError / activityActual : null,
  };
}

export function getPerformance(scope: Scope) {
  const training = buildSeries("training", scope, "2025-04-01", "2025-06-30");
  const fixed = buildSeries("backtest", scope, model.testStart, model.testEnd);
  const backtest = fixed.filter((point) => point.date >= "2026-04-01" && point.date <= "2026-06-30");
  const foldWindows = [
    ["2026-01-01", "2026-02-28", "2025-12-31"],
    ["2026-03-01", "2026-04-30", "2026-02-28"],
    ["2026-05-01", "2026-06-30", "2026-04-30"],
    ["2026-07-01", "2026-08-31", "2026-06-30"],
  ];
  return {
    training,
    backtest,
    trainingMetrics: metrics(training),
    fixedMetrics: metrics(fixed),
    folds: foldWindows.map(([start, end, cutoff], index) => ({
      name: `分段核对 ${index + 1}`, start, end, cutoff,
      ...metrics(buildSeries("backtest", scope, start, end, index)),
    })),
  };
}

export const activities = [
  { id: "summer", name: "618 夏日焕新", kind: "店铺活动", unit: "双抗精华", channel: "天猫自营", period: "2025.06.12 – 06.20", lift: 38_640, profit: 1_286_000 },
  { id: "brand", name: "品牌会员日", kind: "店铺活动", unit: "红宝石面霜", channel: "天猫自营", period: "2025.05.16 – 05.22", lift: 24_850, profit: 763_000 },
  { id: "live", name: "夏季达人专场", kind: "达人直播", unit: "盾护防晒", channel: "达人直播", period: "2025.06.18 – 06.20", lift: 29_360, profit: -186_000 },
  { id: "spring", name: "春日囤货节", kind: "店铺活动", unit: "双抗面膜", channel: "天猫自营", period: "2024.04.18 – 04.21", lift: 9_410, profit: 165_000 },
  { id: "newyear", name: "新春礼赠", kind: "店铺活动", unit: "红宝石精华", channel: "天猫自营", period: "2024.01.16 – 01.21", lift: 8_760, profit: 244_000 },
  { id: "repair", name: "秋日修护季", kind: "店铺活动", unit: "源力精华", channel: "天猫自营", period: "2025.09.08 – 09.14", lift: 16_120, profit: 312_000 },
  { id: "warmup", name: "双 11 预热", kind: "店铺活动", unit: "红宝石精华", channel: "天猫自营", period: "2025.10.23 – 10.29", lift: 19_870, profit: 506_000 },
  { id: "essence", name: "双 11 精华专场", kind: "达人直播", unit: "双抗精华", channel: "达人直播", period: "2025.11.04 – 11.11", lift: 35_720, profit: 928_000 },
  { id: "gifts", name: "冬季礼赠", kind: "店铺活动", unit: "能量面霜", channel: "天猫自营", period: "2025.12.10 – 12.14", lift: 6_270, profit: 148_500 },
  { id: "membership", name: "88 水乳会员节", kind: "店铺活动", unit: "双抗水", channel: "天猫自营", period: "2025.08.16 – 08.20", lift: 11_830, profit: 208_000 },
  { id: "winter", name: "年终感谢季", kind: "店铺活动", unit: "红宝石乳", channel: "天猫自营", period: "2024.12.10 – 12.15", lift: 6_910, profit: 101_400 },
  { id: "care", name: "换季修护直播", kind: "达人直播", unit: "源力面霜", channel: "达人直播", period: "2025.03.07 – 03.09", lift: 5_520, profit: -87_400 },
  { id: "toner", name: "入秋保湿周", kind: "店铺活动", unit: "红宝石水", channel: "天猫自营", period: "2024.09.06 – 09.12", lift: 8_720, profit: 123_500 },
  { id: "lotion", name: "夏日水乳专享", kind: "店铺活动", unit: "双抗乳", channel: "天猫自营", period: "2025.07.10 – 07.15", lift: 7_540, profit: 110_900 },
] as const;

export const contributions = [
  { name: "基础销量", share: 0.69, color: "#274d62", note: "日常需求，也会随季节和平台大促变化" },
  { name: "商品优惠", share: 0.16, color: "#168b83", note: "直降、用券和赠品带来的销量" },
  { name: "广告", share: 0.09, color: "#87a7cc", note: "广告投放当日及后续带来的销量" },
  { name: "达人直播", share: 0.06, color: "#a6d2c7", note: "达人直播流量带来的销量" },
];

export type CheckStatus = "pass" | "watch";
export type Check = { name: string; value: string; status: CheckStatus; detail: string };

export const dataChecks: Check[] = [
  { name: "销售、投放和活动记录", value: "3 项齐全", status: "pass", detail: "销量、广告投放和活动排期都可以读取。" },
  { name: "同一商品的每日记录", value: "0 条重复", status: "pass", detail: "每个商品每天只有一条汇总记录。" },
  { name: "销量与退款对账", value: "0 件差异", status: "pass", detail: "售出件数减去退款件数，与净销量一致。" },
  { name: "商品货号归属", value: "100%", status: "pass", detail: "所有货号都可以归到对应商品。" },
  { name: "缺少销量记录", value: "4 条", status: "watch", detail: "先确认这 4 个商品日期是真的没卖出，还是销售记录漏传。" },
  { name: "赠品成本记录", value: "97.8% 已填写", status: "watch", detail: "含赠品的订单中，还有 2.2% 没有填赠品成本。" },
  { name: "预测检查日期", value: "0 天重叠", status: "pass", detail: "用较早的数据制定预测，再用后续日期的销量核对。" },
];

export const diagnostics: Check[] = [
  { name: "多次计算是否一致", value: "结果接近", status: "pass", detail: "用同一批数据多次计算，销量和利润判断基本一致。" },
  { name: "大促销量高点", value: "部分偏低", status: "watch", detail: "平时的预测接近实际，部分大促日比实际少估了。" },
  { name: "降价和大促同时发生", value: "较常同时出现", status: "watch", detail: "活动日往往也降价，单靠这批记录较难区分两者各自带来的销量。" },
  { name: "换一种算法对照", value: "4 项中 3 项同方向", status: "watch", detail: "两种算法对赠品效果的判断不同，建议结合活动记录核对。" },
];

export const promotionSignals = [
  { name: "商品直接降价", direction: "销量往往上升", note: "大促往往也会降价，最好对照相似活动的实销。" },
  { name: "发券再优惠", direction: "销量往往上升", note: "销量增加时，还要算上每单少收的钱。" },
  { name: "加赠品", direction: "暂时看不出固定方向", note: "优先核对赠品确实发出多少、每件成本是多少。" },
  { name: "达人直播", direction: "销量往往上升", note: "判断赚不赚钱时，要把达人佣金和费用一起算进去。" },
];
