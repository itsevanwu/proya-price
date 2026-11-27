/**
 * 推荐组合枚举（对应飞书文档「推荐组合」两行）：
 * - 给销量 + 目标净利率：枚举候选组合，r组合 ≥ r目标 即推荐
 * - 给净利率 + 目标销量：枚举候选组合，Q需 ≤ Q目标 即推荐
 *
 * 候选池按互斥组约束生成子集（含空集＝裸价基准）；
 * 玩法参数用规格里的默认值（defaultG/defaultA/defaultK）。
 */
import { Frac } from "./fraction";
import { PlaySelection, PlaySpec, SkuInputs } from "./params";
import { TARGET_RATE_LABELS } from "./curve";
import { computeSku, ScenarioMode } from "./compute";

export type RecommendMode = "margin" | "volume";

export interface ComboCandidate {
  playIds: string[];
}

export interface EnumeratedCombo {
  label: string;
  playIds: string[];
  playNames: string[];
  /** 每条玩法对 v′/p 的作用说明 */
  detail: string[];
  fixed: number;
  variable: number;
  price: number;
  /** margin 模式：组合净利率；volume 模式：最低整件所需销量（无解为 null） */
  value: number | null;
  valueCont: number | null;
  valueLabel: string;
  pass: boolean;
  noSolution: boolean;
}

export interface EnumerateResult {
  combos: EnumeratedCombo[];
  totalEnumerated: number;
  truncated: boolean;
  poolSize: number;
  groupRules: string[];
}

function subsets(pool: PlaySpec[], maxComboSize: number, maxCombos: number): PlaySpec[][] {
  const results: PlaySpec[][] = [[]];
  const index: number[] = [];
  const usedGroups: (string | null)[] = [];

  const walk = (start: number) => {
    if (results.length >= maxCombos) return;
    for (let i = start; i < pool.length; i++) {
      const spec = pool[i];
      if (spec.group && usedGroups.includes(spec.group)) continue;
      if (index.length + 1 > maxComboSize) return;
      index.push(i);
      usedGroups.push(spec.group || null);
      results.push(index.map((j) => pool[j]));
      walk(i + 1);
      index.pop();
      usedGroups.pop();
      if (results.length >= maxCombos) return;
    }
  };
  walk(0);
  return results;
}

export function enumerateCombos(
  sku: SkuInputs,
  pool: PlaySpec[],
  mode: RecommendMode,
  params: { quantity?: number; targetRate?: number; targetQuantity?: number },
  options: { maxComboSize?: number; maxCombos?: number } = {},
): EnumerateResult {
  const maxComboSize = options.maxComboSize ?? 4;
  const maxCombos = options.maxCombos ?? 200;

  const groupRules = Array.from(
    new Set(pool.filter((p) => p.group).map((p) => `「${p.group}」组：${pool.filter((q) => q.group === p.group).map((q) => q.name).join(" / ")}（同组只能选其一）`)),
  );

  const combos = subsets(pool, maxComboSize, maxCombos);
  const truncated = combos.length >= maxCombos;
  const enumerated: EnumeratedCombo[] = [];

  for (const combo of combos) {
    const selections: PlaySelection[] = combo.map((spec) => ({
      play: spec,
      g: spec.defaultG,
      a: spec.defaultA,
      k: spec.defaultK,
    }));
    // 复用 computeSku 的单 SKU管线（mode 映射：margin → A；volume → B）
    const computeMode: ScenarioMode = mode === "margin" ? "A" : "B";
    const result = computeSku(
      sku,
      selections,
      computeMode,
      mode === "margin" ? params.quantity ?? null : null,
      mode === "volume" ? params.targetRate ?? null : null,
    );
    if (result.error) continue;

    const label = combo.length ? combo.map((s) => s.name).join("＋") : "无玩法（裸价 p₀）";
    let value: number | null = null;
    let valueCont: number | null = null;
    let valueLabel = "";
    let pass = false;
    let noSolution = false;

    if (mode === "margin") {
      value = result.modeA?.r ?? null;
      if (value !== null) {
        valueLabel = `净利率 ${(value * 100).toFixed(1)}%`;
        pass = value >= (params.targetRate ?? 0);
      } else {
        valueLabel = "销量无效";
      }
    } else {
      noSolution = result.modeB?.noSolution ?? true;
      valueCont = result.modeB?.qCont ?? null;
      const qWhole = result.modeB?.qCont !== null && result.modeB?.qCont !== undefined
        ? Math.ceil(result.modeB.qCont)
        : null;
      value = qWhole;
      if (noSolution) {
        valueLabel = "无有限解";
      } else if (qWhole !== null) {
        valueLabel = `Q需 ${qWhole.toLocaleString("en-US")} 件`;
        pass = qWhole <= (params.targetQuantity ?? 0);
      }
    }

    enumerated.push({
      label,
      playIds: combo.map((s) => s.playId),
      playNames: combo.map((s) => s.name),
      detail: [
        ...result.rows.map((r) => `${r.name}：${r.ruleText}${r.priceRule ? `；${r.priceRule}` : ""}`),
      ],
      fixed: result.fixed,
      variable: result.variable,
      price: result.price,
      value,
      valueCont,
      valueLabel,
      pass,
      noSolution,
    });
  }

  // margin：r 降序（达标在前）；volume：Q需 升序（无解排最后）
  enumerated.sort((a, b) => {
    if (a.pass !== b.pass) return a.pass ? -1 : 1;
    if (mode === "margin") {
      return (b.value ?? -Infinity) - (a.value ?? -Infinity);
    }
    const av = a.value ?? Infinity;
    const bv = b.value ?? Infinity;
    return av - bv;
  });

  return { combos: enumerated, totalEnumerated: enumerated.length, truncated, poolSize: pool.length, groupRules };
}
