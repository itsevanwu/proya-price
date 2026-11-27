export const knobs = [
  { key: "price", label: "额外直降", max: 20, help: "规范到手价相对常态多降的百分点" },
  { key: "coupon", label: "额外叠券", max: 15, help: "在规范到手价上额外增加的叠券力度" },
  { key: "gift", label: "额外赠品成本率", max: 10, help: "赠品单位成本占零售价的额外比例" },
] as const;

export type Lever = (typeof knobs)[number]["key"];
export type Depth = Record<Lever, number>;

export const scenarios = [
  { id: "summer", name: "618 夏日焕新", unit: "双抗精华", channel: "天猫自营", period: "06.12 – 06.20", volume: 24500, price: 259, retail: 299, unitCost: 115, fee: 0.08, commission: 0, fixed: 48_000, passThrough: 0.72, historicalMax: 22, depth: { price: 7, coupon: 3, gift: 1 } },
  { id: "brand", name: "品牌会员日", unit: "红宝石面霜", channel: "天猫自营", period: "05.16 – 05.22", volume: 18600, price: 289, retail: 329, unitCost: 134, fee: 0.08, commission: 0, fixed: 31_000, passThrough: 0.68, historicalMax: 20, depth: { price: 6, coupon: 4, gift: 3 } },
  { id: "live", name: "夏季达人专场", unit: "轻享防晒", channel: "达人直播", period: "06.18 – 06.20", volume: 9200, price: 159, retail: 189, unitCost: 64, fee: 0.08, commission: 0.11, fixed: 46_000, passThrough: 0.76, historicalMax: 26, depth: { price: 10, coupon: 6, gift: 4 } },
] as const;

export type Scenario = (typeof scenarios)[number];
export type ScenarioInput = Depth & { scenarioId: Scenario["id"] };
export const defaultInput: ScenarioInput = { scenarioId: scenarios[0].id, ...scenarios[0].depth };

export function findScenario(id: unknown) {
  return scenarios.find((scenario) => scenario.id === id);
}

export function parseScenarioInput(value: unknown): ScenarioInput | null {
  if (typeof value !== "object" || value === null) return null;
  const { scenarioId, price, coupon, gift } = value as Record<string, unknown>;
  const scenario = findScenario(scenarioId);
  if (!scenario || typeof price !== "number" || typeof coupon !== "number" || typeof gift !== "number") return null;
  const depth = { price, coupon, gift };
  if (knobs.some(({ key, max }) => !Number.isFinite(depth[key]) || depth[key] < 0 || depth[key] > max)) return null;
  return { scenarioId: scenario.id, ...depth };
}

function totalDepth(depth: Depth) {
  return depth.price + depth.coupon + depth.gift;
}

function evaluate(scenario: Scenario, depth: Depth) {
  const active = totalDepth(depth) > 0;
  const priceDrop = scenario.retail * (depth.price + depth.coupon) / 100 * scenario.passThrough;
  const giftCost = scenario.retail * depth.gift / 100;
  const averagePrice = scenario.price - priceDrop;
  const rate = scenario.commission * Number(active);
  const extraCommission = averagePrice * rate;
  const response = 0.73 * (1 - Math.exp(-(5 * depth.price + 3.8 * depth.coupon + 2.8 * depth.gift) / 100));
  const extraUnits = Math.round(scenario.volume * (response + (rate > 0 ? 0.13 : 0)));
  const activityMargin = averagePrice * (1 - scenario.fee) - scenario.unitCost - giftCost - extraCommission;
  const parts = [
    { label: "增量销量贡献", value: Math.round(extraUnits * activityMargin) },
    { label: "价格让利", value: -Math.round(scenario.volume * priceDrop * (1 - scenario.fee)) },
    { label: "额外赠品成本", value: -Math.round(scenario.volume * giftCost) },
    { label: "额外达人佣金", value: -Math.round(scenario.volume * extraCommission) },
    { label: "活动固定投入", value: active ? -scenario.fixed : 0 },
  ];
  const profit = parts.reduce((sum, part) => sum + part.value, 0);
  return { extraUnits, units: scenario.volume + extraUnits, averagePrice, profit, parts };
}

export function simulate(scenario: Scenario, input: ScenarioInput) {
  const result = evaluate(scenario, input);
  const mix = totalDepth(input) > 0 ? input : scenario.depth;
  const mixTotal = totalDepth(mix);
  const lastPoint = Math.min(1.75, ...knobs.map(({ key, max }) => mix[key] ? max / mix[key] : Infinity));
  const steps = Array.from({ length: 15 }, (_, index) => lastPoint * index / 14);
  const factors = [...new Set([...steps, 1])].sort((a, b) => a - b);
  const curve = factors.map((factor) => {
    const depth = { price: mix.price * factor, coupon: mix.coupon * factor, gift: mix.gift * factor };
    return { depth: mixTotal * factor, profit: evaluate(scenario, depth).profit };
  });
  return {
    ...result,
    input,
    baseline: { units: scenario.volume, averagePrice: scenario.price },
    lift: result.extraUnits / scenario.volume,
    totalDepth: totalDepth(input),
    outsideHistory: totalDepth(input) > scenario.historicalMax,
    curve,
  };
}

export type SimulationResult = ReturnType<typeof simulate>;
export const initialSimulation = simulate(scenarios[0], defaultInput);
