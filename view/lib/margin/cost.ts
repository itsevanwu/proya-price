/**
 * 成本聚合：玩法组合 + SKU 输入 → (F, v′)（对应 demo/core/cost.py）。
 *
 * - 满赠/挑战（有门槛 T）：Δv＝min(g×p₀÷T, g)
 * - 锁权（无门槛）：Δv＝g
 * - 达播：Δv＝a×p₀，ΔF＝K（佣金不进 K）
 * - 价格类玩法：Δv＝ΔF＝0（其成本规则列仅作参考）
 * - g/a 未填按 0 计并警告；K 未填按 0 计不警告
 * - 互斥：同「叠加互斥组」的玩法在同一个组合内只能出现一条
 */
import { Frac, fr } from "./fraction";
import {
  GIFT_FIXED,
  GIFT_THRESHOLD,
  INFLUENCER,
  PlaySelection,
  SkuInputs,
  skuFractions,
} from "./params";

export class ExclusionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExclusionError";
  }
}

export interface PlayCostRow {
  playId: string;
  name: string;
  playType: string;
  deltaFixed: Frac;
  deltaVar: Frac;
  ruleText: string;
}

export interface CostResult {
  fixed: Frac;
  variable: Frac;
  rows: PlayCostRow[];
  warnings: string[];
}

/** 同组互斥校验；冲突抛 ExclusionError。 */
export function checkExclusive(selections: PlaySelection[]): void {
  const seen: Record<string, string> = {};
  for (const sel of selections) {
    const group = sel.play.group;
    if (!group) continue;
    if (group in seen) {
      throw new ExclusionError(
        `「${seen[group]}」与「${sel.play.name}」同属互斥组「${group}」，只能选择其一；不同互斥组的玩法可任意叠加`,
      );
    }
    seen[group] = sel.play.name;
  }
}

/** 组合 → (F, v′)。成本变化量直算。 */
export function aggregate(sku: SkuInputs, selections: PlaySelection[]): CostResult {
  checkExclusive(selections);
  const warnings: string[] = [];
  const p0 = fr(sku.baselinePrice);
  const rows: PlayCostRow[] = [];

  for (const sel of selections) {
    const spec = sel.play;
    let dv = fr(0);
    let df = fr(0);
    let text = "";

    if (
      (spec.costChannel === GIFT_THRESHOLD || spec.costChannel === GIFT_FIXED) &&
      spec.affectsVar
    ) {
      let g: Frac;
      if (sel.g === null || sel.g === undefined) {
        warnings.push(`${spec.name}：赠品真实成本 g 未填写，暂按 0 计`);
        g = fr(0);
      } else {
        g = fr(sel.g);
      }
      if (spec.costChannel === GIFT_FIXED || spec.threshold === null) {
        dv = g;
        text = `g＝${g.fmt()}`;
      } else {
        const t = fr(spec.threshold);
        dv = g.mul(p0).div(t).min(g);
        text = `min(g×p₀÷T, g)＝min(${g.fmt()}×${p0.fmt()}÷${t.fmt()}, ${g.fmt()})`;
      }
    } else if (spec.costChannel === INFLUENCER) {
      let a: Frac;
      if (sel.a === null || sel.a === undefined) {
        warnings.push(`${spec.name}：佣金率 a 未填写，暂按 0 计`);
        a = fr(0);
      } else {
        a = fr(sel.a);
      }
      const k = sel.k === null || sel.k === undefined ? fr(0) : fr(sel.k);
      dv = a.mul(p0);
      df = k;
      text = `a×p₀＝${a.fmt()}×${p0.fmt()}；ΔF＝K＝${k.fmt()}`;
    } else {
      text = "价格类玩法，不影响成本";
    }
    rows.push({
      playId: spec.playId,
      name: spec.name,
      playType: spec.playType,
      deltaFixed: df,
      deltaVar: dv,
      ruleText: text,
    });
  }

  const base = skuFractions(sku);
  const fixed = rows.reduce((acc, r) => acc.add(r.deltaFixed), base.fixedCost);
  const variable = rows.reduce((acc, r) => acc.add(r.deltaVar), base.baseVar);
  return { fixed, variable, rows, warnings };
}
