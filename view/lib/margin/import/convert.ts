/**
 * 校对后的机制表/玩法表行 → 看板可用的 SkuInputs / PlaySpec。
 * 玩法类型由关键词归类（对应 demo 的 TYPE_TO_CHANNEL 口径）。
 */
import { MechRow, PlayRow } from "./recognize";
import { CostChannel, PlaySpec, SkuInputs, TYPE_TO_CHANNEL } from "../params";

function parseNum(v: string, fallback: number, allowZero = false): number {
  const n = parseFloat(v);
  return Number.isFinite(n) && (n > 0 || (allowZero && n === 0)) ? n : fallback;
}

function parseNullable(v: string): number | null {
  const n = parseFloat(v);
  return Number.isFinite(n) && n !== 0 ? n : null;
}

/** 玩法名称/分类关键词 → 玩法类型（成本通道判定的依据）。 */
function classifyPlay(row: PlayRow): string {
  const text = `${row.playName} ${row.playCategory} ${row.playNature}`;
  if (/达播|直播|达人/.test(text)) return "达播";
  if (/锁权/.test(text)) return "锁权";
  if (/满赠|赠品|赠/.test(text) || /挑战计划/.test(text)) {
    return "店铺满赠";
  }
  return row.playCategory || "满减";
}

/** 玩法类型 → 成本通道；再决定互斥组（同 mock 口径）。 */
function channelOf(playType: string): CostChannel {
  return TYPE_TO_CHANNEL[playType] ?? "price";
}

function groupOf(playType: string): string {
  const ch = channelOf(playType);
  if (ch === "gift_threshold" || ch === "gift_fixed") return "满赠";
  if (ch === "influencer") return "达播";
  if (ch === "price") return "价格优惠";
  return "";
}

/** 比例列兼容 15（%）与 0.15（小数）两种写法。 */
function parseRate(v: string): number | null {
  const n = parseFloat(v);
  if (!Number.isFinite(n) || n === 0) return null;
  return n > 1 ? n / 100 : n;
}

export function mechToSkus(mechRows: MechRow[]): SkuInputs[] {
  return mechRows
    .filter((r) => r.productName)
    .map((r, i) => {
      const p0 = parseNum(r.baselinePrice, 100);
      return {
        id: `imp-sku-${i + 1}`,
        name: r.productName,
        channel: r.channel || "天猫",
        fixedCost: parseNum(r.fixedCost, 10000, true),
        baseVar: parseNum(r.baseVar, 40, true),
        baselinePrice: p0,
        priceMin: Math.round(p0 * 0.4),
        priceMax: Math.round(p0 * 1.2),
      };
    });
}

export function playsFromRows(playRows: PlayRow[]): PlaySpec[] {
  return playRows
    .filter((r) => r.joined && (r.playName || r.playCategory))
    .map((r, i) => {
      const playType = classifyPlay(r);
      const costChannel = channelOf(playType);
      return {
        playId: `imp-play-${i + 1}`,
        name: r.playName || r.playCategory,
        channel: r.channel || "天猫",
        playType,
        group: groupOf(playType),
        costChannel,
        threshold: parseNullable(r.threshold),
        rebate: parseNullable(r.rebate),
        rate: parseRate(r.rate),
        fixedAmount: parseNullable(r.fixedAmount),
        displayValue: null,
        defaultG: costChannel === "price" ? null : parseNullable(r.giftCost),
        defaultA: costChannel === "influencer" ? 0.05 : null,
        defaultK: costChannel === "influencer" ? 0 : null,
        baseRef: "",
        ruleText: "",
        affectsVar: costChannel !== "price",
        affectsFixed: costChannel === "influencer",
      };
    });
}

export interface ConvertResult {
  skus: SkuInputs[];
  plays: PlaySpec[];
  warnings: string[];
}

export function convertRows(mechRows: MechRow[], playRows: PlayRow[]): ConvertResult {
  const warnings: string[] = [];
  for (const r of mechRows) {
    if (!r.productName) warnings.push("机制表存在空主品行");
    if (!(parseFloat(r.fixedCost) >= 0)) warnings.push(`${r.productName || "某行"}的固定成本采用示例值 10,000 元。`);
    if (!(parseFloat(r.baseVar) >= 0)) warnings.push(`${r.productName || "某行"}的单件可变成本采用示例值 40 元。`);
    if (!(parseFloat(r.baselinePrice) > 0)) warnings.push(`${r.productName || "某行"}的到手价采用示例值 100 元。`);
  }
  const skus = mechToSkus(mechRows);
  const plays = playsFromRows(playRows);
  if (skus.length === 0) warnings.push("机制表没有可用的 SKU 行（需主品 + F + v）");
  if (plays.length === 0) warnings.push("玩法表没有勾选「是否参加」的玩法行");
  return { skus, plays, warnings };
}
