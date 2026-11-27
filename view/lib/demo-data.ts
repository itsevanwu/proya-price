export const model = {
  version: "Meridian v10.1",
  trainStart: "2024-01-01",
  trainEnd: "2025-12-31",
  testStart: "2026-01-01",
  testEnd: "2026-09-30",
  maxRhat: 1.018,
};

export const units = [
  { id: "ruby", name: "红宝石面霜" },
  { id: "double", name: "双抗精华" },
  { id: "sunscreen", name: "轻享防晒" },
] as const;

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
  const profiles = [
    { level: 1800, scale: 1.00, phase: 0.2, peak: 1.0 },
    { level: 1490, scale: 0.83, phase: 1.2, peak: 0.8 },
    { level: 960, scale: 0.60, phase: 2.1, peak: 0.56 },
  ];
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
      name: `第 ${index + 1} 折 · V${index + 1}`, start, end, cutoff,
      ...metrics(buildSeries("backtest", scope, start, end, index)),
    })),
  };
}

export const activities = [
  { id: "summer", name: "618 夏日焕新", kind: "排期活动", unit: "双抗精华", channel: "天猫自营", period: "06.12 – 06.20", lift: 38_640, profit: 1_286_000 },
  { id: "brand", name: "品牌会员日", kind: "排期活动", unit: "红宝石面霜", channel: "天猫自营", period: "05.16 – 05.22", lift: 24_850, profit: 763_000 },
  { id: "live", name: "夏季达人专场", kind: "达人直播", unit: "轻享防晒", channel: "达人直播", period: "06.18 – 06.20", lift: 29_360, profit: -186_000 },
] as const;

export const contributions = [
  { name: "基础销量", share: 0.69, color: "#274d62", note: "趋势、季节、星期和平台节点" },
  { name: "促销力度", share: 0.16, color: "#168b83", note: "直降、叠券及赠品超额力度" },
  { name: "广告", share: 0.09, color: "#87a7cc", note: "含滞后效应与边际递减" },
  { name: "达播", share: 0.06, color: "#a6d2c7", note: "价格因素之外的达人效应" },
];

export type CheckStatus = "pass" | "watch";
export type Check = { name: string; value: string; status: CheckStatus; detail: string };

export const dataChecks: Check[] = [
  { name: "汇总数据接口", value: "3 / 3", status: "pass", detail: "样本销量、投放和活动排期的模拟输入均可读取。" },
  { name: "单品 × 日主键唯一性", value: "0 条重复", status: "pass", detail: "同一单品同一天仅保留一行。" },
  { name: "销量与退款对账", value: "0 件差异", status: "pass", detail: "毛件数减去退款件数与净件数一致。" },
  { name: "SKU 单品映射", value: "100%", status: "pass", detail: "样本中的 SKU 均映射到建模单元。" },
  { name: "单元日销量缺口", value: "4 个单元日", status: "watch", detail: "区分真实零销量与源表缺行，避免把缺失直接记为零。" },
  { name: "赠品单位成本覆盖", value: "97.8%", status: "watch", detail: "有赠品的订单行中，2.2% 的赠品单位成本待补齐。" },
  { name: "训练与测试日期隔离", value: "0 天重叠", status: "pass", detail: "固定回测测试窗口从训练截止日之后开始。" },
];

export const diagnostics: Check[] = [
  { name: "最大 R-hat", value: model.maxRhat.toFixed(3), status: "pass", detail: "按演示阈值 ≤ 1.05 判定。链间一致性检查通过。" },
  { name: "后验预测检查", value: "均值通过", status: "watch", detail: "整体均值稳定，部分大促尖峰仍低于日销量观测。" },
  { name: "共线性 VIF", value: "最高 5.8", status: "watch", detail: "直降与大促节点同步变化，活动效应需结合敏感性分析解读。" },
  { name: "面板回归对照", value: "3 / 4 同向", status: "watch", detail: "赠品系数方向不一致，可比较两套时间控制口径。" },
];

export const coefficients = [
  { name: "直降", mean: 1.42, low: 1.12, high: 1.75, priorRatio: 0.19 },
  { name: "叠券", mean: 0.88, low: 0.51, high: 1.24, priorRatio: 0.22 },
  { name: "赠品", mean: 0.29, low: -0.12, high: 0.71, priorRatio: 0.26 },
  { name: "达播", mean: 0.63, low: 0.37, high: 0.90, priorRatio: 0.16 },
];
