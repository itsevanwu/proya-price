import { model } from "./demo-data";

export const planHistory = { start: model.trainStart, end: model.trainEnd };
export const modelFields = [
  { key: "x_price", label: "直降比日常多" },
  { key: "x_order", label: "券优惠比日常多" },
  { key: "x_gift", label: "赠品成本占比比日常多" },
] as const;

export type Treatment = (typeof modelFields)[number]["key"];
export type Depth = Record<Treatment, number>;
type PlanMeta = { plan_id: string; plan_name: string; scope: string; start: string; end: string; fixed_cost: number };
export type BusinessPlan = PlanMeta & { std_price_ratio: number; peak_price_ratio: number; gift_ratio?: number };
export type ModelPlan = PlanMeta & Depth;
export type Plan = BusinessPlan | ModelPlan;

export const reportPresets = {
  P1: { plan_id: "P1", plan_name: "红宝石精华 618 · 75 折 / 68 折", scope: "红宝石精华", start: "2025-06-01", end: "2025-06-03", std_price_ratio: 0.75, peak_price_ratio: 0.68, fixed_cost: 0 },
  P2: { plan_id: "P2", plan_name: "红宝石精华 618 · 70 折 / 60 折", scope: "红宝石精华", start: "2025-06-01", end: "2025-06-03", std_price_ratio: 0.70, peak_price_ratio: 0.60, fixed_cost: 0 },
  P3: { plan_id: "P3", plan_name: "双抗精华品牌日 · 固定费用 5 万元", scope: "双抗精华", start: "2026-04-10", end: "2026-04-12", std_price_ratio: 0.72, peak_price_ratio: 0.65, fixed_cost: 50_000 },
  P4: { plan_id: "P4", plan_name: "全店会员日 · 比平日多降 6 点", scope: "ALL", start: "2026-07-28", end: "2026-07-28", x_price: 0.06, x_order: 0, x_gift: 0, fixed_cost: 0 },
} as const satisfies Record<string, Plan>;

export type ReportPlanId = keyof typeof reportPresets;
export const reportDataEnd = "2026-09-30";

export const presets: BusinessPlan[] = [
  { plan_id: "D1", plan_name: "双抗 618 促销方案", scope: "双抗精华", start: "2025-06-12", end: "2025-06-20", std_price_ratio: 0.75, peak_price_ratio: 0.67, fixed_cost: 48_000 },
  { plan_id: "D2", plan_name: "红宝石会员日方案", scope: "红宝石", start: "2025-05-16", end: "2025-05-22", std_price_ratio: 0.78, peak_price_ratio: 0.70, gift_ratio: 0.04, fixed_cost: 31_000 },
  { plan_id: "D3", plan_name: "全店品牌日方案", scope: "ALL", start: "2025-03-07", end: "2025-03-10", std_price_ratio: 0.77, peak_price_ratio: 0.71, fixed_cost: 50_000 },
  { plan_id: "D5", plan_name: "防晒夏季特惠", scope: "盾护防晒", start: "2025-07-10", end: "2025-07-15", std_price_ratio: 0.80, peak_price_ratio: 0.73, fixed_cost: 24_000 },
  { plan_id: "D6", plan_name: "源力秋日修护", scope: "源力", start: "2025-09-08", end: "2025-09-14", std_price_ratio: 0.82, peak_price_ratio: 0.74, gift_ratio: 0.036, fixed_cost: 30_000 },
  { plan_id: "D7", plan_name: "红宝石双 11 预热", scope: "红宝石", start: "2025-10-23", end: "2025-10-29", std_price_ratio: 0.77, peak_price_ratio: 0.68, fixed_cost: 72_000 },
  { plan_id: "D8", plan_name: "双抗精华双 11 主推", scope: "双抗精华", start: "2025-11-04", end: "2025-11-11", std_price_ratio: 0.72, peak_price_ratio: 0.63, gift_ratio: 0.035, fixed_cost: 65_000 },
  { plan_id: "D9", plan_name: "能量面霜冬季礼赠", scope: "能量面霜", start: "2025-12-10", end: "2025-12-14", std_price_ratio: 0.86, peak_price_ratio: 0.81, gift_ratio: 0.044, fixed_cost: 18_000 },
  { plan_id: "D10", plan_name: "双抗水乳 88 会员节", scope: "双抗水、双抗乳", start: "2025-08-16", end: "2025-08-20", std_price_ratio: 0.76, peak_price_ratio: 0.69, fixed_cost: 38_000 },
  { plan_id: "D11", plan_name: "红宝石春节礼盒", scope: "红宝石精华、红宝石面霜", start: "2024-01-16", end: "2024-01-21", std_price_ratio: 0.83, peak_price_ratio: 0.77, gift_ratio: 0.045, fixed_cost: 35_000 },
  { plan_id: "D12", plan_name: "双抗面膜春季囤货", scope: "双抗面膜", start: "2024-04-18", end: "2024-04-21", std_price_ratio: 0.74, peak_price_ratio: 0.63, fixed_cost: 19_000 },
  { plan_id: "D13", plan_name: "全店年终感谢季", scope: "ALL", start: "2024-12-10", end: "2024-12-15", std_price_ratio: 0.82, peak_price_ratio: 0.74, gift_ratio: 0.03, fixed_cost: 80_000 },
];

export const defaultPlan = presets[0];
export const deeperCouponPlan = { ...defaultPlan, plan_id: "D4", peak_price_ratio: 0.57 };
export const isBusiness = (plan: Plan): plan is BusinessPlan => "std_price_ratio" in plan;

export function matchingReportPlan(plan: Plan) {
  for (const example of Object.values(reportPresets)) {
    if (example.plan_id !== plan.plan_id || example.scope !== plan.scope || example.fixed_cost !== plan.fixed_cost) continue;
    const sameDates = example.start === plan.start && example.end === plan.end;
    const laterPeriod = plan.start > reportDataEnd && example.start.slice(5) === plan.start.slice(5)
      && Date.parse(example.end) - Date.parse(example.start) === Date.parse(plan.end) - Date.parse(plan.start);
    if (!sameDates && !laterPeriod) continue;
    if ("std_price_ratio" in example) {
      if (isBusiness(plan) && example.std_price_ratio === plan.std_price_ratio && example.peak_price_ratio === plan.peak_price_ratio && plan.gift_ratio === undefined) return example;
    } else if (!isBusiness(plan) && modelFields.every(({ key }) => example[key] === plan[key])) {
      return example;
    }
  }
  return undefined;
}

function isoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function referenceWindow(start: string, end: string) {
  if (!isoDate(start) || !isoDate(end) || end < start || start < planHistory.start) return null;
  if (end <= planHistory.end) return { start, end };

  const duration = Date.parse(end) - Date.parse(start);
  const lastDate = Date.parse(planHistory.end);
  if (duration > lastDate - Date.parse(planHistory.start)) return null;

  const [year, month, day] = start.split("-").map(Number);
  const firstYear = Number(planHistory.start.slice(0, 4));
  const lastYear = Math.min(year, Number(planHistory.end.slice(0, 4)));
  for (let candidate = lastYear; candidate >= firstYear; candidate -= 1) {
    const lastDayOfMonth = new Date(Date.UTC(candidate, month, 0)).getUTCDate();
    const from = new Date(Date.UTC(candidate, month - 1, Math.min(day, lastDayOfMonth)));
    const referenceStart = from.toISOString().slice(0, 10);
    if (referenceStart >= planHistory.start && from.getTime() + duration <= lastDate) {
      const referenceEnd = new Date(from.getTime() + duration);
      return { start: referenceStart, end: referenceEnd.toISOString().slice(0, 10) };
    }
  }
  return null;
}

function between(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

export type ParsedPlan = { plan: Plan } | { error: string };

export function parsePlan(value: unknown): ParsedPlan {
  if (typeof value !== "object" || value === null) return { error: "请输入方案参数。" };
  const fields = value as Record<string, unknown>;
  const { plan_id, plan_name, scope, start, end, fixed_cost = 0, std_price_ratio: std, peak_price_ratio: peak, gift_ratio: gift } = fields;

  if (typeof plan_id !== "string" || !plan_id.trim() || plan_id.length > 40 || typeof plan_name !== "string" || !plan_name.trim() || plan_name.length > 100) {
    return { error: "请填写方案名称。" };
  }
  if (typeof scope !== "string" || !scope.trim() || scope.length > 150) return { error: "请选择参加活动的商品或系列。" };
  if (!isoDate(start) || !isoDate(end) || end < start) return { error: "请填写有效的活动日期，结束日期要在开始日期当天或之后。" };
  if (start < planHistory.start) return { error: `活动开始日期须在 ${planHistory.start} 当天或之后。` };
  if (!referenceWindow(start, end)) return { error: "未找到天数相同的往年同期，请缩短活动时间。" };
  if (!between(fixed_cost, 0, Number.MAX_SAFE_INTEGER)) return { error: "固定投入须为非负金额，未设置时填 0。" };

  const meta = { plan_id: plan_id.trim(), plan_name: plan_name.trim(), scope: scope.trim(), start, end, fixed_cost };
  if (std != null || peak != null || gift != null) {
    if (!between(std, 0, 1) || !between(peak, 0, std)) return { error: "请填写两种到手价，各为零售价的 0% 至 100%。叠券后的价格要低于或等于叠券前的价格。" };
    if (gift != null && !between(gift, 0, 1)) return { error: "赠品成本率须介于 0% 和 100%，留空表示常态水平。" };
    return { plan: { ...meta, std_price_ratio: std, peak_price_ratio: peak, ...(gift == null ? {} : { gift_ratio: gift }) } };
  }

  const x_price = fields.x_price ?? 0;
  const x_order = fields.x_order ?? 0;
  const x_gift = fields.x_gift ?? 0;
  if (!between(x_price, -1, 1) || !between(x_order, -1, 1) || !between(x_gift, -1, 1)) {
    return { error: "比日常多出的优惠请填 −100 到 100 点。比日常少时填负数。" };
  }
  return { plan: { ...meta, x_price, x_order, x_gift } };
}

export function planCsv(plan: Plan): string {
  const columns = ["plan_id", "plan_name", "scope", "start", "end", "std_price_ratio", "peak_price_ratio", "gift_ratio", "x_price", "x_order", "x_gift", "fixed_cost"] as const;
  const fields: Partial<Record<(typeof columns)[number], string | number>> = plan;
  const values = columns.map((column) => {
    const value = fields[column];
    if (value == null) return "";
    if (typeof value === "number") return String(value);
    return `"${value.replaceAll('"', '""')}"`;
  });
  return `\uFEFF${columns.join(",")}\r\n${values.join(",")}\r\n`;
}
