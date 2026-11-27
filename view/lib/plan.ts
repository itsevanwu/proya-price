import { model } from "./demo-data";
import { demoSkus } from "./products";

export const planHistory = { start: model.trainStart, end: model.trainEnd };
export const modelFields = [
  { key: "x_price", label: "直降比日常多" },
  { key: "x_order", label: "券优惠比日常多" },
  { key: "x_gift", label: "赠品成本占比比日常多" },
] as const;

export type Treatment = (typeof modelFields)[number]["key"];
export type Depth = Record<Treatment, number>;
type PlanMeta = { plan_id: string; plan_name: string; scope: string; start: string; end: string; fixed_cost: number };
type BusinessPricing = { std_price_ratio: number; peak_price_ratio: number; gift_ratio?: number };
export type Pricing = BusinessPricing | Depth;
export type BusinessPlan = PlanMeta & BusinessPricing;
export type ModelPlan = PlanMeta & Depth;
export type Plan = BusinessPlan | ModelPlan;
export type ProductPlan = PlanMeta & { product_prices: { code: string; pricing: Pricing }[]; scan_code: string };

export const reportPresets = {
  P1: { plan_id: "P1", plan_name: "红宝石精华 618 · 75 折 / 68 折", scope: "红宝石精华", start: "2025-06-01", end: "2025-06-03", std_price_ratio: 0.75, peak_price_ratio: 0.68, fixed_cost: 0 },
  P2: { plan_id: "P2", plan_name: "红宝石精华 618 · 70 折 / 60 折", scope: "红宝石精华", start: "2025-06-01", end: "2025-06-03", std_price_ratio: 0.70, peak_price_ratio: 0.60, fixed_cost: 0 },
  P3: { plan_id: "P3", plan_name: "双抗精华品牌日 · 固定费用 5 万元", scope: "双抗精华", start: "2026-04-10", end: "2026-04-12", std_price_ratio: 0.72, peak_price_ratio: 0.65, fixed_cost: 50_000 },
  P4: { plan_id: "P4", plan_name: "全店会员日 · 比平日多降 6 点", scope: "ALL", start: "2026-07-28", end: "2026-07-28", x_price: 0.06, x_order: 0, x_gift: 0, fixed_cost: 0 },
} as const satisfies Record<string, Plan>;

export type ReportPlanId = keyof typeof reportPresets;
export const reportDataEnd = "2026-09-30";

export const isBusiness = (pricing: Pricing): pricing is BusinessPricing => "std_price_ratio" in pricing;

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

function parseMeta(fields: Record<string, unknown>): PlanMeta | { error: string } {
  const { plan_id, plan_name, scope, start, end, fixed_cost = 0 } = fields;

  if (typeof plan_id !== "string" || !plan_id.trim() || plan_id.length > 40 || typeof plan_name !== "string" || !plan_name.trim() || plan_name.length > 100) {
    return { error: "请填写方案名称。" };
  }
  if (typeof scope !== "string" || !scope.trim() || scope.length > 1000) return { error: "请选择参加活动的商品。" };
  if (!isoDate(start) || !isoDate(end) || end < start) return { error: "请填写有效的活动日期，结束日期要在开始日期当天或之后。" };
  if (start < planHistory.start) return { error: `活动开始日期须在 ${planHistory.start} 当天或之后。` };
  if (!referenceWindow(start, end)) return { error: "当前日期范围无法预测，请尝试缩短活动时间。" };
  if (!between(fixed_cost, 0, Number.MAX_SAFE_INTEGER)) return { error: "固定投入须为非负金额，未设置时填 0。" };

  return { plan_id: plan_id.trim(), plan_name: plan_name.trim(), scope: scope.trim(), start, end, fixed_cost };
}

function parsePricing(fields: Record<string, unknown>, requireBusiness = false): Pricing | { error: string } {
  const { std_price_ratio: std, peak_price_ratio: peak, gift_ratio: gift } = fields;
  if (requireBusiness || std != null || peak != null || gift != null) {
    if (!between(std, 0, 1) || !between(peak, 0, std)) return { error: "请填写两种到手价，各为零售价的 0% 至 100%。叠券后的价格要低于或等于叠券前的价格。" };
    if (gift != null && !between(gift, 0, 1)) return { error: "赠品成本率须介于 0% 和 100%，留空表示常态水平。" };
    return { std_price_ratio: std, peak_price_ratio: peak, ...(gift == null ? {} : { gift_ratio: gift }) };
  }

  const x_price = fields.x_price ?? 0;
  const x_order = fields.x_order ?? 0;
  const x_gift = fields.x_gift ?? 0;
  if (!between(x_price, -1, 1) || !between(x_order, -1, 1) || !between(x_gift, -1, 1)) {
    return { error: "比日常多出的优惠请填 −100 到 100 点。比日常少时填负数。" };
  }
  return { x_price, x_order, x_gift };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parsePlan(value: unknown): ParsedPlan {
  if (!isRecord(value)) return { error: "请输入方案参数。" };
  const meta = parseMeta(value);
  if ("error" in meta) return meta;
  const pricing = parsePricing(value);
  return "error" in pricing ? pricing : { plan: { ...meta, ...pricing } };
}

export function hasProductPrices(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && "product_prices" in value;
}

export function parseProductPlan(fields: Record<string, unknown>): { plan: ProductPlan } | { error: string } {
  const { product_prices: prices, scan_code } = fields;
  if (!Array.isArray(prices) || !prices.length) return { error: "请选择参加活动的商品。" };
  const codes = new Set<string>();
  const product_prices: ProductPlan["product_prices"] = [];
  for (const item of prices) {
    if (!isRecord(item) || typeof item.code !== "string" || !isRecord(item.pricing)) return { error: "请填写每件商品的优惠。" };
    const sku = demoSkus.find(({ code }) => code === item.code);
    if (!sku) return { error: `未找到商品 ${item.code}，请重新选择。` };
    if (codes.has(sku.code)) return { error: `商品 ${sku.code} 重复，请每件商品只填写一组优惠。` };
    const pricing = parsePricing(item.pricing, "std_price_ratio" in item.pricing || "peak_price_ratio" in item.pricing);
    if ("error" in pricing) return { error: `${sku.skuName}（${sku.code}）的优惠有误。${pricing.error}` };
    codes.add(sku.code);
    product_prices.push({ code: sku.code, pricing });
  }
  if (scan_code !== undefined && (typeof scan_code !== "string" || !codes.has(scan_code))) return { error: "请选择参加活动的商品进行力度扫描。" };
  const meta = parseMeta({ ...fields, scope: [...codes].join("、") });
  if ("error" in meta) return meta;
  return { plan: { ...meta, product_prices, scan_code: scan_code ?? product_prices[0].code } };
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
