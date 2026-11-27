/**
 * 数据结构定义：SKU 输入、玩法规格、玩法选择（对应 demo/core/params.py）。
 * 边界处（JSON/界面）数值用 number/string 传递，进入计算前经 fr() 转为精确分数。
 */
import { Frac, fr } from "./fraction";

export const PRICE = "price";
export const GIFT_THRESHOLD = "gift_threshold";
export const GIFT_FIXED = "gift_fixed";
export const INFLUENCER = "influencer";

/** 玩法类型 → 成本通道的映射；未列出的类型一律按价格类处理。 */
export const TYPE_TO_CHANNEL: Record<string, CostChannel> = {
  店铺满赠: GIFT_THRESHOLD,
  挑战计划: GIFT_THRESHOLD,
  锁权: GIFT_FIXED,
  达播: INFLUENCER,
};

export type CostChannel = typeof PRICE | typeof GIFT_THRESHOLD | typeof GIFT_FIXED | typeof INFLUENCER;

export interface PlaySpec {
  /** 唯一标识 */
  playId: string;
  /** 玩法名称 */
  name: string;
  /** 渠道 */
  channel: string;
  /** 玩法类型 */
  playType: string;
  /** 叠加互斥组（同组互斥；空串表示无组） */
  group: string;
  /** 成本通道：price / gift_threshold / gift_fixed / influencer */
  costChannel: CostChannel;
  /** 满减门槛（价格类玩法作用 p 时使用） */
  threshold: number | null;
  /** 满减折扣额 */
  rebate: number | null;
  /** 比例值（折扣率） */
  rate: number | null;
  /** 固定金额（券） */
  fixedAmount: number | null;
  /** 赠品标示价值（参考列） */
  displayValue: number | null;
  /** g 默认值（参考/枚举时使用） */
  defaultG: number | null;
  /** 达播佣金率默认值 */
  defaultA: number | null;
  /** 达播直播费+坑位费默认值 */
  defaultK: number | null;
  /** 「基数」列口径文字（参考列） */
  baseRef: string;
  /** 【成本计算规则】原文（参考列） */
  ruleText: string;
  /** 可变成本是否变化＝是 → 该玩法产生 Δv */
  affectsVar: boolean;
  /** 固定成本是否变化＝是 → 该玩法产生 ΔF */
  affectsFixed: boolean;
}

export interface PlaySelection {
  play: PlaySpec;
  /** 赠品真实成本 g：勾选满赠/挑战/锁权类玩法时由业务填写；未填按 0 计并警告 */
  g: number | null;
  /** 达播佣金率（小数如 0.05）：勾选达播时填写；未填按 0 计并警告 */
  a: number | null;
  /** 达播直播费+坑位费 K（元）：ΔF＝K；未填按 0 计不警告（允许纯佣金合作） */
  k: number | null;
}

export interface SkuInputs {
  id: string;
  name: string;
  channel: string;
  /** FC：固定成本初始值（元/活动期） */
  fixedCost: number;
  /** v：单件可变成本初始值（元/件） */
  baseVar: number;
  /** p₀：基准极限到手价（分摊与佣金计提基数，业务直填） */
  baselinePrice: number;
  /** 横轴价格范围 */
  priceMin: number;
  priceMax: number;
}

export function skuFractions(sku: SkuInputs): {
  fixedCost: Frac;
  baseVar: Frac;
  baselinePrice: Frac;
  priceMin: Frac;
  priceMax: Frac;
} {
  return {
    fixedCost: fr(sku.fixedCost),
    baseVar: fr(sku.baseVar),
    baselinePrice: fr(sku.baselinePrice),
    priceMin: fr(sku.priceMin),
    priceMax: fr(sku.priceMax),
  };
}
