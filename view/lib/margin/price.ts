/**
 * 组合极限到手价：价格类玩法作用 p₀（呼应飞书文档「红面+已知玩法的组合极限到手价」）。
 *
 * demo 的成本引擎中价格类玩法 Δv＝ΔF＝0，但会改变到手价 p：
 * - 门槛满减（threshold+rebate）：当前 p ≥ 门槛时 p −= 折扣额
 * - 折扣率（rate）：p ×＝ (1 − rate)
 * - 券（fixedAmount）：p −= 固定金额
 * 按勾选顺序依次作用；结果不低于 0。
 */
import { Frac, fr } from "./fraction";
import { PlaySelection, SkuInputs } from "./params";

export interface PriceRow {
  playId: string;
  name: string;
  before: Frac;
  after: Frac;
  ruleText: string;
}

export interface PriceResult {
  price: Frac;
  rows: PriceRow[];
}

export function comboPrice(sku: SkuInputs, selections: PlaySelection[]): PriceResult {
  let p = fr(sku.baselinePrice);
  const rows: PriceRow[] = [];
  for (const sel of selections) {
    const spec = sel.play;
    if (spec.costChannel !== "price") continue;
    const before = p;
    let after = p;
    let rule = "";
    if (spec.threshold !== null && spec.rebate !== null) {
      const t = fr(spec.threshold);
      if (p.cmp(t) >= 0) {
        after = p.sub(fr(spec.rebate));
        rule = `满${t.fmt()}减${fr(spec.rebate).fmt()}：${p.fmt()}−${fr(spec.rebate).fmt()}`;
      } else {
        rule = `未达门槛 ${t.fmt()}，不生效`;
      }
    } else if (spec.rate !== null) {
      const one = Frac.ONE;
      after = p.mul(one.sub(fr(spec.rate)));
      rule = `折扣 ${p.fmt()}×(1−${fr(spec.rate).fmt()})`;
    } else if (spec.fixedAmount !== null) {
      after = p.sub(fr(spec.fixedAmount));
      rule = `券减 ${p.fmt()}−${fr(spec.fixedAmount).fmt()}`;
    }
    if (after.cmp(fr(0)) < 0) after = fr(0);
    rows.push({ playId: spec.playId, name: spec.name, before, after, ruleText: rule });
    p = after;
  }
  return { price: p, rows };
}
