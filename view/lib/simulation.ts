import { isBusiness, matchingReportPlan, modelFields, referenceWindow, type Depth, type Plan, type Pricing, type ProductPlan, type Treatment } from "./plan";
import { scopeTokens } from "./products";
import { reportResults } from "./report-simulation-results";
import { dates, demoDraws, historicalFeatures, historicalPath, lagDays, logEffect, makeFeatures, observedUnits, panel, passThrough, profiles, zeroDepth } from "./synthetic-scenario-panel";

export type Extrapolation = {
  plan_id: string;
  variable: Treatment;
  unit: string;
  plan: number;
  hist_max: number;
  hist_p95: number;
  level: "超出历史最大值，结论不可靠" | "接近历史上限，样本少";
};

export type Summary = {
  incr_units_mean: number;
  incr_units_p10: number;
  incr_units_p90: number;
  incr_profit_mean: number;
  incr_profit_p10: number;
  incr_profit_p90: number;
  p_profit_positive: number;
  volume_contrib: number;
  price_giveaway_leak: number;
  gift_leak: number;
  extra_commission: number;
  fixed_cost: number;
};

type Implied = {
  implied_std_price_ratio: number;
  implied_peak_price_ratio: number;
  avg_x_price: number;
  avg_x_order: number;
  avg_x_gift: number;
};

type ScanRow = Summary & Implied & { plan_id: string; scan: "peak_price_ratio" | "x_price"; value: number; extrapolated: boolean };
export type SimulationResult<T extends Plan | ProductPlan = Plan> = {
  input: T;
  source: "report" | "demo";
  pending_plan_sim: Summary & Implied & { plan_id: string; plan_name: string; scope: string; start: string; end: string; n_units: number; std_price_ratio: number | null; peak_price_ratio: number | null };
  pending_plan_extrapolation: Extrapolation[];
  depth_scan: ScanRow[];
};

function quantile(sorted: number[], p: number): number {
  const index = (sorted.length - 1) * p;
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (index - lower);
}

const stats = historicalPath.map((row) => Object.fromEntries(modelFields.map(({ key }) => {
  const ordered = row.map((day) => day[key]).sort((left, right) => left - right);
  return [key, { max: ordered[ordered.length - 1], p95: quantile(ordered, 0.95) }];
})) as Record<Treatment, { max: number; p95: number }>);

function subjectUnits(scope: string): number[] {
  const all = ["ALL", "NAN"].includes(scope.toUpperCase());
  const tokens = scopeTokens(scope);
  const codes = tokens.filter((part) => /^\d+$/.test(part));
  if (codes.some((code) => !profiles.some((profile) => profile.code === code))) return [];
  const names = tokens.filter((part) => !/^\d+$/.test(part));
  return profiles.flatMap(({ code, unit, series }, index) =>
    all || codes.includes(code) || names.some((part) => unit.includes(part) || series.includes(part)) ? [index] : [],
  );
}

function replacePath(units: number[], start: number, end: number, prices?: ReadonlyMap<number, Pricing>): Depth[][] {
  return historicalPath.map((row, unit) => {
    if (!units.includes(unit)) return row;
    const plan = prices?.get(unit);
    const next = row.slice();
    for (let day = start; day <= end; day += 1) {
      if (plan && isBusiness(plan)) {
        const base = panel[unit][day];
        next[day] = {
          x_price: base.std - plan.std_price_ratio,
          x_order: plan.std_price_ratio - plan.peak_price_ratio - base.coupon,
          x_gift: plan.gift_ratio === undefined ? 0 : plan.gift_ratio - base.giftRatio,
        };
      } else {
        next[day] = plan ?? zeroDepth;
      }
    }
    return next;
  });
}

function implied(path: Depth[][], units: number[], start: number, end: number): Implied {
  let std = 0;
  let peak = 0;
  let price = 0;
  let order = 0;
  let gift = 0;
  for (const unit of units) {
    for (let day = start; day <= end; day += 1) {
      const point = path[unit][day];
      const base = panel[unit][day];
      const stdAtDay = base.std - point.x_price;
      std += stdAtDay;
      peak += stdAtDay - base.coupon - point.x_order;
      price += point.x_price;
      order += point.x_order;
      gift += point.x_gift;
    }
  }
  const count = units.length * (end - start + 1);
  return { implied_std_price_ratio: std / count, implied_peak_price_ratio: peak / count, avg_x_price: price / count, avg_x_order: order / count, avg_x_gift: gift / count };
}

function highest(path: Depth[][], unit: number, key: Treatment, start: number, end: number): number {
  return Math.max(...path[unit].slice(start, end + 1).map((day) => day[key]));
}

function extrapolation(planId: string, path: Depth[][], units: number[], start: number, end: number): Extrapolation[] {
  return modelFields.flatMap(({ key }) => units.flatMap((unit) => {
    const value = highest(path, unit, key, start, end);
    const { max, p95 } = stats[unit][key];
    if (value <= p95) return [];
    return [{
      plan_id: planId, variable: key, unit: `${profiles[unit].skuName} · ${profiles[unit].code}`, plan: value, hist_max: max, hist_p95: p95,
      level: value > max ? "超出历史最大值，结论不可靠" : "接近历史上限，样本少",
    }];
  }));
}

function evaluator(units: number[], start: number, end: number) {
  // Derived treatments change before/after the window and can affect unselected peer units.
  const from = Math.max(0, start - lagDays);
  const to = Math.min(dates.length - 1, end + lagDays);
  const control = makeFeatures(replacePath(units, start, end), from, to);

  return (path: Depth[][], fixedCost: number): Summary => {
    const treatment = makeFeatures(path, from, to);
    const cells = profiles.flatMap((profile, unit) => treatment[unit].map((features, index) => {
      const day = from + index;
      const base = panel[unit][day];
      const depth = path[unit][day];
      const affected = units.includes(unit) && day >= start && day <= end;
      const paidDelta = profile.rsp * passThrough * (depth.x_price + depth.x_order);
      const giftDelta = profile.rsp * depth.x_gift;
      const paid = base.baselinePaid - paidDelta;
      const gift = base.baselineGift + giftDelta;
      return {
        features,
        control: control[unit][index],
        actual: historicalFeatures[unit][day],
        observed: observedUnits[unit][day],
        margin: paid * (1 - profile.fee - profile.commission) - profile.cogs - gift - 4.1,
        priceLeak: affected ? paidDelta * (1 - profile.fee) : 0,
        giftLeak: affected ? giftDelta : 0,
        commission: affected ? -paidDelta * profile.commission : 0,
      };
    }));

    const draws = demoDraws.map((coefficients) => {
      let delta = 0;
      let volume = 0;
      let price = 0;
      let gift = 0;
      let commission = 0;
      for (const cell of cells) {
        const actual = logEffect(cell.actual, coefficients);
        const baseUnits = cell.observed * Math.exp(logEffect(cell.control, coefficients) - actual);
        const planUnits = cell.observed * Math.exp(logEffect(cell.features, coefficients) - actual);
        const diff = planUnits - baseUnits;
        delta += diff;
        volume += diff * cell.margin;
        price += baseUnits * cell.priceLeak;
        gift += baseUnits * cell.giftLeak;
        commission += baseUnits * cell.commission;
      }
      return { delta, volume, price, gift, commission, profit: volume - price - gift - commission - fixedCost };
    });

    const average = (key: keyof (typeof draws)[number]) => draws.reduce((sum, row) => sum + row[key], 0) / draws.length;
    const ordered = (key: "delta" | "profit") => draws.map((row) => row[key]).sort((left, right) => left - right);
    const qty = ordered("delta");
    const profit = ordered("profit");
    return {
      incr_units_mean: average("delta"), incr_units_p10: quantile(qty, 0.1), incr_units_p90: quantile(qty, 0.9),
      incr_profit_mean: average("profit"), incr_profit_p10: quantile(profit, 0.1), incr_profit_p90: quantile(profit, 0.9),
      p_profit_positive: draws.filter((row) => row.profit > 0).length / draws.length,
      volume_contrib: average("volume"), price_giveaway_leak: average("price"), gift_leak: average("gift"),
      extra_commission: average("commission"), fixed_cost: fixedCost,
    };
  };
}

export function simulate(plan: Plan): SimulationResult | null {
  const archived = matchingReportPlan(plan);
  if (archived) {
    const snapshot = reportResults[archived.plan_id];
    return {
      input: plan, source: "report", ...snapshot,
      pending_plan_sim: { ...snapshot.pending_plan_sim, plan_name: plan.plan_name },
    };
  }
  const units = subjectUnits(plan.scope);
  const prices = new Map(units.map((unit) => [unit, plan]));
  return forecast(plan, prices, units, plan);
}

export function simulateProductPlan(plan: ProductPlan): SimulationResult<ProductPlan> | null {
  const prices = new Map<number, Pricing>();
  for (const { code, pricing } of plan.product_prices) {
    const index = profiles.findIndex((profile) => profile.code === code);
    if (index < 0 || prices.has(index)) return null;
    prices.set(index, pricing);
  }
  const scanUnit = profiles.findIndex(({ code }) => code === plan.scan_code);
  const scanPrice = prices.get(scanUnit);
  return scanPrice ? forecast(plan, prices, [scanUnit], scanPrice) : null;
}

function forecast<T extends Plan | ProductPlan>(plan: T, prices: ReadonlyMap<number, Pricing>, scanUnits: number[], scanPrice: Pricing): SimulationResult<T> | null {
  const units = [...prices.keys()];
  const reference = referenceWindow(plan.start, plan.end);
  if (!units.length || !reference) return null;
  const start = dates.indexOf(reference.start);
  const end = dates.indexOf(reference.end);

  const evaluate = evaluator(units, start, end);
  const draft = replacePath(units, start, end, prices);
  const business = isBusiness(scanPrice);
  const swept = business ? "x_order" : "x_price";
  const max = Math.max(...scanUnits.map((unit) => stats[unit][swept].max));
  const depth_scan = Array.from({ length: 11 }, (_, index): ScanRow => {
    const depth = business ? index / 50 : index / 40;
    const scan = business ? "peak_price_ratio" : "x_price";
    const value = business ? scanPrice.std_price_ratio - depth : depth;
    const edited = business ? { ...scanPrice, peak_price_ratio: value } : { ...scanPrice, x_price: value };
    const scanPrices = new Map(prices);
    for (const unit of scanUnits) scanPrices.set(unit, edited);
    const path = replacePath(units, start, end, scanPrices);
    return {
      plan_id: plan.plan_id, scan, value: Number(value.toFixed(3)),
      extrapolated: (business ? Math.max(...scanUnits.map((unit) => highest(path, unit, swept, start, end))) : depth) > max,
      ...implied(path, units, start, end), ...evaluate(path, plan.fixed_cost),
    };
  });

  return {
    input: plan,
    source: "demo",
    pending_plan_sim: {
      plan_id: plan.plan_id, plan_name: plan.plan_name, scope: plan.scope, ...reference, n_units: units.length,
      std_price_ratio: "std_price_ratio" in plan ? plan.std_price_ratio : null,
      peak_price_ratio: "peak_price_ratio" in plan ? plan.peak_price_ratio : null,
      ...implied(draft, units, start, end), ...evaluate(draft, plan.fixed_cost),
    },
    pending_plan_extrapolation: extrapolation(plan.plan_id, draft, units, start, end),
    depth_scan,
  };
}
