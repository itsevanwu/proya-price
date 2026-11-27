/**
 * 等净利率曲线：Q = F ÷ [(1−r)×p − v′]（对应 demo/core/curve.py）。
 *
 * - 分母非正且非 (F=0 恰好达标) 情形时无有限正销量解，该段不画
 * - 全程 Fraction 精确分数；最低整件销量由连续销量向上取整
 * - profitMargin 反算净利率用于结果校验
 */
import { Frac, fr } from "./fraction";

/** 固定五档目标净利率（业务已确认）：10 / 20 / 30 / 40 / 50%。 */
export const TARGET_RATES: Frac[] = [
  new Frac(1n, 10n),
  new Frac(1n, 5n),
  new Frac(3n, 10n),
  new Frac(2n, 5n),
  new Frac(1n, 2n),
];

export const TARGET_RATE_LABELS = ["10%", "20%", "30%", "40%", "50%"];

/** 连续达标销量；无有限正销量解返回 null。 */
export function requiredQuantity(
  rate: Frac | number | string,
  price: Frac | number | string,
  fixed: Frac | number | string,
  variable: Frac | number | string,
): Frac | null {
  const r = fr(rate);
  const p = fr(price);
  const f = fr(fixed);
  const vv = fr(variable);
  const denominator = Frac.ONE.sub(r).mul(p).sub(vv);
  if (denominator.isPositive()) {
    return f.div(denominator);
  }
  if (denominator.isZero() && f.isZero()) {
    return Frac.ZERO;
  }
  return null;
}

/** 反算净利率，用于结果校验：r = [(p−v′)Q − F] ÷ (pQ)。 */
export function profitMargin(
  price: Frac | number | string,
  quantity: Frac | number | string,
  fixed: Frac | number | string,
  variable: Frac | number | string,
): Frac {
  const p = fr(price);
  const q = fr(quantity);
  return p.sub(fr(variable)).mul(q).sub(fr(fixed)).div(p.mul(q));
}

/** 最低整件销量展示值；无解显示提示。 */
export function wholeUnitsLabel(q: Frac | null): string {
  if (q === null) return "无有限解";
  if (q.isZero()) return "任意正销量";
  return `${q.ceil().toLocaleString("en-US")}`;
}

/** 绘图采样点：仅返回分母为正的区间（xs, ys 均为 float）。 */
export function curvePoints(
  rate: Frac,
  fixed: Frac,
  variable: Frac,
  pMin: number,
  pMax: number,
  samples = 400,
): { xs: number[]; ys: number[] } {
  const step = samples > 1 ? (pMax - pMin) / (samples - 1) : 0;
  const xs: number[] = [];
  const ys: number[] = [];
  let p = pMin;
  const rNum = rate.toNumber();
  const vvNum = variable.toNumber();
  for (let i = 0; i < samples; i++) {
    if ((1 - rNum) * p - vvNum > 0) {
      const q = requiredQuantity(rate, p, fixed, variable);
      if (q !== null && q.isPositive()) {
        xs.push(p);
        ys.push(q.toNumber());
      }
    }
    p += step;
  }
  return { xs, ys };
}

/** 纵轴范围建议：基准点与价格轴上限处曲线的最大销量，上浮 5%。 */
export function volumeMaxHint(fixed: Frac, variable: Frac, baseline: Frac, pMax: Frac): number {
  let best = 0;
  for (const rate of TARGET_RATES) {
    for (const price of [baseline, pMax]) {
      const q = requiredQuantity(rate, price, fixed, variable);
      if (q !== null) {
        best = Math.max(best, q.toNumber());
      }
    }
  }
  if (best <= 0) return 1000;
  return best * 1.05;
}
