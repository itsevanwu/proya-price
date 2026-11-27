import { model } from "./demo-data";

export const planHistory = { start: model.trainStart, end: model.trainEnd };
export const modelFields = [
  { key: "x_price", label: "超额直降" },
  { key: "x_order", label: "超额叠券" },
  { key: "x_gift", label: "超额赠品成本率" },
] as const;

export type Treatment = (typeof modelFields)[number]["key"];
export type Depth = Record<Treatment, number>;
type PlanMeta = { plan_id: string; plan_name: string; scope: string; start: string; end: string; fixed_cost: number };
export type BusinessPlan = PlanMeta & { std_price_ratio: number; peak_price_ratio: number; gift_ratio?: number };
export type ModelPlan = PlanMeta & Depth;
export type Plan = BusinessPlan | ModelPlan;

export const presets: BusinessPlan[] = [
  { plan_id: "P1", plan_name: "双抗 618 促销方案", scope: "双抗", start: "2025-06-12", end: "2025-06-20", std_price_ratio: 0.75, peak_price_ratio: 0.67, fixed_cost: 48_000 },
  { plan_id: "P2", plan_name: "红宝石会员日方案", scope: "红宝石", start: "2025-05-16", end: "2025-05-22", std_price_ratio: 0.78, peak_price_ratio: 0.70, gift_ratio: 0.04, fixed_cost: 31_000 },
  { plan_id: "P3", plan_name: "全店品牌日方案", scope: "ALL", start: "2025-03-07", end: "2025-03-10", std_price_ratio: 0.77, peak_price_ratio: 0.71, fixed_cost: 50_000 },
];

export const defaultPlan = presets[0];
export const deeperCouponPlan = { ...defaultPlan, plan_id: "P4", peak_price_ratio: 0.57 };
export const isBusiness = (plan: Plan): plan is BusinessPlan => "std_price_ratio" in plan;

function isoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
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
    return { error: "请填写方案名称及编号。" };
  }
  if (typeof scope !== "string" || !scope.trim() || scope.length > 150) return { error: "请填写系列或 SKU 关键词。全店使用 ALL。" };
  if (!isoDate(start) || !isoDate(end) || end < start || start < planHistory.start || end > planHistory.end) {
    return { error: `请选择 ${planHistory.start} 至 ${planHistory.end} 内的历史窗口，结束日期须不早于开始日期。` };
  }
  if (!between(fixed_cost, 0, Number.MAX_SAFE_INTEGER)) return { error: "固定投入须为非负金额，未设置时填 0。" };

  const meta = { plan_id: plan_id.trim(), plan_name: plan_name.trim(), scope: scope.trim(), start, end, fixed_cost };
  if (std != null || peak != null || gift != null) {
    if (!between(std, 0, 1) || !between(peak, 0, std)) return { error: "两阶段到手价均填写为零售价的比例，极限到手价须不高于规范到手价。" };
    if (gift != null && !between(gift, 0, 1)) return { error: "赠品成本率须介于 0% 和 100%，留空表示常态水平。" };
    return { plan: { ...meta, std_price_ratio: std, peak_price_ratio: peak, ...(gift == null ? {} : { gift_ratio: gift }) } };
  }

  const x_price = fields.x_price ?? 0;
  const x_order = fields.x_order ?? 0;
  const x_gift = fields.x_gift ?? 0;
  if (!between(x_price, -1, 1) || !between(x_order, -1, 1) || !between(x_gift, -1, 1)) {
    return { error: "超额力度须介于 −100 和 100 个百分点，低于常态可填负值。" };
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
