/**
 * 计算编排器：SKU + 玩法组合 → 两种场景的统一出口。
 *
 * 场景 A「给销量求净利率」：r ＝ 1 − v′/p − F/(p×Q)
 * 场景 B「给净利率求销量」：Q需 ＝ F ÷ [(1−r)×p − v′]（向上取整；分母≤0 无有限解）
 */
import { Frac, fr } from "./fraction";
import { aggregate, CostResult, ExclusionError } from "./cost";
import { comboPrice, PriceResult } from "./price";
import { PlaySelection, SkuInputs, skuFractions } from "./params";
import {
  TARGET_RATES,
  TARGET_RATE_LABELS,
  curvePoints,
  profitMargin,
  requiredQuantity,
  volumeMaxHint,
} from "./curve";

export type ScenarioMode = "A" | "B";

export interface CurveSeries {
  rate: number;
  label: string;
  points: [number, number][];
  /** 目标 r 曲线（场景 B），前端用绿色加粗高亮 */
  highlight?: boolean;
}

export interface TierBaseline {
  rate: string;
  qCont: number | null;
  qWhole: string;
}

export interface ComboRow {
  playId: string;
  name: string;
  playType: string;
  deltaFixed: number;
  deltaVar: number;
  ruleText: string;
  priceRule: string;
}

export interface ModeAResult {
  q: number;
  r: number | null; // 净利率（可为负）
  rLabel: string;
}

export interface ModeBResult {
  r: number;
  rLabel: string;
  qCont: number | null;
  qWhole: string;
  noSolution: boolean;
}

export interface SkuComputeResult {
  skuId: string;
  skuName: string;
  channel: string;
  p0: number;
  /** 组合极限到手价 */
  price: number;
  fixed: number;
  variable: number;
  /** 总 Δv */
  deltaVar: number;
  /** 总 ΔF */
  deltaFixed: number;
  warnings: string[];
  rows: ComboRow[];
  curves: CurveSeries[];
  pMin: number;
  pMax: number;
  yMax: number;
  /** 组合极限到手价处的五档达标销量表 */
  tierBaselines: TierBaseline[];
  formulaLines: string[];
  modeA: ModeAResult | null;
  modeB: ModeBResult | null;
  error: string | null;
}

export interface ComputeOutcome {
  cost: CostResult;
  price: PriceResult;
}

export function computeSku(
  sku: SkuInputs,
  selections: PlaySelection[],
  mode: ScenarioMode,
  quantity?: number | null,
  targetRate?: number | null,
): SkuComputeResult {
  const base = {
    skuId: sku.id,
    skuName: sku.name,
    channel: sku.channel,
    p0: sku.baselinePrice,
  };

  let cost: CostResult;
  let priceRes: PriceResult;
  try {
    cost = aggregate(sku, selections);
    priceRes = comboPrice(sku, selections);
  } catch (e) {
    if (e instanceof ExclusionError) {
      return {
        ...base,
        price: sku.baselinePrice,
        fixed: sku.fixedCost,
        variable: sku.baseVar,
        deltaVar: 0,
        deltaFixed: 0,
        warnings: [],
        rows: [],
        curves: [],
        pMin: sku.priceMin,
        pMax: sku.priceMax,
        yMax: 1000,
        tierBaselines: [],
        formulaLines: [],
        modeA: null,
        modeB: null,
        error: e.message,
      };
    }
    throw e;
  }

  const f = cost.fixed;
  const vv = cost.variable;
  const p = priceRes.price;
  const skuF = skuFractions(sku);

  // 曲线族（五档 + 场景 B 的目标 r 曲线）
  const curves: CurveSeries[] = TARGET_RATES.map((rate, i) => {
    const { xs, ys } = curvePoints(rate, f, vv, sku.priceMin, sku.priceMax);
    const points: [number, number][] = xs.map((x, j) => [x, ys[j]]);
    return { rate: rate.toNumber(), label: TARGET_RATE_LABELS[i], points };
  });

  if (mode === "B" && targetRate !== null && targetRate !== undefined) {
    const isTier = TARGET_RATES.some((t) => Math.abs(t.toNumber() - targetRate) < 1e-9);
    if (!isTier) {
      const rF = fr(targetRate);
      const { xs, ys } = curvePoints(rF, f, vv, sku.priceMin, sku.priceMax);
      curves.push({
        rate: targetRate,
        label: `目标 ${(targetRate * 100).toFixed(0)}%`,
        points: xs.map((x, j) => [x, ys[j]] as [number, number]),
        highlight: true,
      });
    }
  }

  const yMax = volumeMaxHint(f, vv, skuF.baselinePrice, skuF.priceMax);

  // 组合极限到手价处的五档达标销量
  const tierBaselines: TierBaseline[] = TARGET_RATES.map((rate, i) => {
    const q = requiredQuantity(rate, p, f, vv);
    return {
      rate: TARGET_RATE_LABELS[i],
      qCont: q === null ? null : q.toNumber(),
      qWhole:
        q === null ? "无有限解" : q.isZero() ? "任意正销量" : `${q.ceil().toLocaleString("en-US")} 件`,
    };
  });

  // 玩法明细行（成本 + 价格作用）
  const priceRuleMap = new Map(priceRes.rows.map((r) => [r.playId, r.ruleText]));
  const rows: ComboRow[] = cost.rows.map((r) => ({
    playId: r.playId,
    name: r.name,
    playType: r.playType,
    deltaFixed: r.deltaFixed.toNumber(),
    deltaVar: r.deltaVar.toNumber(),
    ruleText: r.ruleText,
    priceRule: priceRuleMap.get(r.playId) ?? "",
  }));

  // 公式逐行推导
  const formulaLines: string[] = [];
  const dvTotal = vv.sub(skuF.baseVar);
  formulaLines.push(`v′ ＝ v ＋ ΣΔv ＝ ${skuF.baseVar.fmt()} ＋ ${dvTotal.fmt()} ＝ ${vv.fmt()}`);
  formulaLines.push(`F ＝ FC ＋ ΣΔF ＝ ${skuF.fixedCost.fmt()} ＋ ${f.sub(skuF.fixedCost).fmt()} ＝ ${f.fmt()}`);
  formulaLines.push(
    priceRes.rows.length
      ? `p ＝ 组合极限到手价 ＝ ${p.fmt()}（p₀ ${skuF.baselinePrice.fmt()} 经价格类玩法调整）`
      : `p ＝ p₀ ＝ ${p.fmt()}`,
  );

  let modeA: ModeAResult | null = null;
  let modeB: ModeBResult | null = null;

  if (mode === "A" && p.isPositive() && quantity !== null && quantity !== undefined && quantity > 0) {
    const qF = fr(quantity);
    const r = Frac.ONE.sub(vv.div(p)).sub(f.div(p.mul(qF)));
    modeA = {
      q: quantity,
      r: r.toNumber(),
      rLabel: `${(r.toNumber() * 100).toFixed(1)}%`,
    };
    formulaLines.push(
      `r ＝ 1 − v′/p − F/(p×Q) ＝ 1 − ${vv.div(p).fmt()} − ${f.div(p.mul(qF)).fmt()} ＝ ${r.fmt()}（${(r.toNumber() * 100).toFixed(1)}%）`,
    );
    const back = profitMargin(p, qF, f, vv);
    if (!back.sub(r).isZero()) {
      cost.warnings.push(`反算校验偏差：${back.fmt()} ≠ ${r.fmt()}`);
    }
  }

  if (mode === "B" && targetRate !== null && targetRate !== undefined) {
    const rF = fr(targetRate);
    const denom = Frac.ONE.sub(rF).mul(p).sub(vv);
    const q = requiredQuantity(rF, p, f, vv);
    const noSolution = q === null;
    modeB = {
      r: targetRate,
      rLabel: `${(targetRate * 100).toFixed(0)}%`,
      qCont: q === null ? null : q.toNumber(),
      qWhole:
        q === null
          ? "无有限解"
          : q.isZero()
            ? "任意正销量"
            : `${q.ceil().toLocaleString("en-US")} 件`,
      noSolution,
    };
    formulaLines.push(
      noSolution
        ? `Q需 ＝ F ÷ [(1−r)p − v′] ＝ ${f.fmt()} ÷ (${denom.fmt()})：分母≤0，无有限解`
        : `Q需 ＝ F ÷ [(1−r)p − v′] ＝ ${f.fmt()} ÷ ${denom.fmt()} ＝ ${q!.fmt()} → 最低整件 ${q!.ceil().toLocaleString("en-US")} 件`,
    );
  }

  return {
    ...base,
    price: p.toNumber(),
    fixed: f.toNumber(),
    variable: vv.toNumber(),
    deltaVar: dvTotal.toNumber(),
    deltaFixed: f.sub(skuF.fixedCost).toNumber(),
    warnings: cost.warnings,
    rows,
    curves,
    pMin: sku.priceMin,
    pMax: sku.priceMax,
    yMax,
    tierBaselines,
    formulaLines,
    modeA,
    modeB,
    error: p.isZero() ? "组合到手价为 0，无法计算净利率。" : null,
  };
}
