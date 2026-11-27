/**
 * 模拟数据：SKU 档案 + 玩法规则池（现阶段自构数据，非真实表格）。
 * SKU 取自《财务侧成本_交互看板》示例；玩法字段结构参考 demo/data/play_rules.json。
 */
import { PlaySpec, SkuInputs, TYPE_TO_CHANNEL, CostChannel } from "./params";

export const SKUS: SkuInputs[] = [
  {
    id: "sku-antia30",
    name: "双抗精华 30ml",
    channel: "天猫",
    fixedCost: 10000,
    baseVar: 40,
    baselinePrice: 100,
    priceMin: 40,
    priceMax: 120,
  },
  {
    id: "sku-ruby30",
    name: "红宝石精华 30ml",
    channel: "天猫",
    fixedCost: 12000,
    baseVar: 56,
    baselinePrice: 128,
    priceMin: 51,
    priceMax: 154,
  },
  {
    id: "sku-power50",
    name: "源力精华 50ml",
    channel: "抖音",
    fixedCost: 9000,
    baseVar: 48,
    baselinePrice: 112,
    priceMin: 45,
    priceMax: 134,
  },
  {
    id: "sku-antia50",
    name: "双抗精华 50ml",
    channel: "京东",
    fixedCost: 15000,
    baseVar: 68,
    baselinePrice: 156,
    priceMin: 62,
    priceMax: 187,
  },
];

interface PlaySeed {
  playId: string;
  name: string;
  channel: string;
  playType: string;
  group: string;
  costChannel?: CostChannel;
  threshold?: number;
  rebate?: number;
  rate?: number;
  fixedAmount?: number;
  displayValue?: number;
  defaultG?: number;
  defaultA?: number;
  defaultK?: number;
  baseRef?: string;
  ruleText?: string;
  affectsVar?: boolean;
  affectsFixed?: boolean;
}

const PLAY_SEEDS: PlaySeed[] = [
  // ——— 天猫 ———
  {
    playId: "tm-01",
    name: "店铺满赠（满399赠双抗精华15ml）",
    channel: "天猫",
    playType: "店铺满赠",
    group: "满赠",
    threshold: 399,
    displayValue: 89,
    defaultG: 6.5,
    baseRef: "单件极限到手价",
    ruleText: "min(g×p₀÷T, g)",
    affectsVar: true,
  },
  {
    playId: "tm-02",
    name: "产品赠品（满599赠双抗面膜）",
    channel: "天猫",
    playType: "店铺满赠",
    group: "满赠",
    threshold: 599,
    displayValue: 129,
    defaultG: 12,
    baseRef: "单件极限到手价",
    ruleText: "min(g×p₀÷T, g)",
    affectsVar: true,
  },
  {
    playId: "tm-03",
    name: "直减/满减（满299减30）",
    channel: "天猫",
    playType: "满减",
    group: "价格优惠",
    threshold: 299,
    rebate: 30,
    ruleText: "到手价 −30（p≥299 时）",
  },
  {
    playId: "tm-04",
    name: "品类券（品类券减20）",
    channel: "天猫",
    playType: "品类券",
    group: "价格优惠",
    fixedAmount: 20,
    ruleText: "到手价 −20",
  },
  {
    playId: "tm-05",
    name: "锁权（前N件锁权补贴）",
    channel: "天猫",
    playType: "锁权",
    group: "",
    defaultG: 4,
    ruleText: "Δv＝g",
    affectsVar: true,
  },
  {
    playId: "tm-06",
    name: "场域折扣券（85折）",
    channel: "天猫",
    playType: "场域折扣券",
    group: "价格优惠",
    rate: 0.15,
    ruleText: "到手价 ×0.85",
  },
  {
    playId: "tm-07",
    name: "天猫达播（佣金+坑位）",
    channel: "天猫",
    playType: "达播",
    group: "达播",
    defaultA: 0.05,
    defaultK: 100000,
    ruleText: "Δv＝a×p₀；ΔF＝K",
    affectsVar: true,
    affectsFixed: true,
  },
  // ——— 抖音 ———
  {
    playId: "dy-01",
    name: "挑战计划（满599赠小样套组）",
    channel: "抖音",
    playType: "挑战计划",
    group: "满赠",
    threshold: 599,
    displayValue: 99,
    defaultG: 10,
    baseRef: "单件极限到手价",
    ruleText: "min(g×p₀÷T, g)",
    affectsVar: true,
  },
  {
    playId: "dy-02",
    name: "平台券（立减15）",
    channel: "抖音",
    playType: "平台券",
    group: "价格优惠",
    fixedAmount: 15,
    ruleText: "到手价 −15",
  },
  {
    playId: "dy-03",
    name: "抖音秒杀（9折）",
    channel: "抖音",
    playType: "秒杀",
    group: "价格优惠",
    rate: 0.1,
    ruleText: "到手价 ×0.9",
  },
  {
    playId: "dy-04",
    name: "抖音达播（佣金+坑位）",
    channel: "抖音",
    playType: "达播",
    group: "达播",
    defaultA: 0.08,
    defaultK: 80000,
    ruleText: "Δv＝a×p₀；ΔF＝K",
    affectsVar: true,
    affectsFixed: true,
  },
  {
    playId: "dy-05",
    name: "店铺满赠（满299赠源力精华10ml）",
    channel: "抖音",
    playType: "店铺满赠",
    group: "满赠",
    threshold: 299,
    displayValue: 69,
    defaultG: 8,
    baseRef: "单件极限到手价",
    ruleText: "min(g×p₀÷T, g)",
    affectsVar: true,
  },
  // ——— 京东 ———
  {
    playId: "jd-01",
    name: "京东满减（满299减40）",
    channel: "京东",
    playType: "满减",
    group: "价格优惠",
    threshold: 299,
    rebate: 40,
    ruleText: "到手价 −40（p≥299 时）",
  },
  {
    playId: "jd-02",
    name: "京东店铺满赠（满399赠面膜两片装）",
    channel: "京东",
    playType: "店铺满赠",
    group: "满赠",
    threshold: 399,
    displayValue: 79,
    defaultG: 9,
    baseRef: "单件极限到手价",
    ruleText: "min(g×p₀÷T, g)",
    affectsVar: true,
  },
  {
    playId: "jd-03",
    name: "东东券（减25）",
    channel: "京东",
    playType: "品类券",
    group: "价格优惠",
    fixedAmount: 25,
    ruleText: "到手价 −25",
  },
  {
    playId: "jd-04",
    name: "京东达播（佣金+坑位）",
    channel: "京东",
    playType: "达播",
    group: "达播",
    defaultA: 0.06,
    defaultK: 60000,
    ruleText: "Δv＝a×p₀；ΔF＝K",
    affectsVar: true,
    affectsFixed: true,
  },
  {
    playId: "jd-05",
    name: "价保锁权（下单锁权补贴）",
    channel: "京东",
    playType: "锁权",
    group: "",
    defaultG: 5,
    ruleText: "Δv＝g",
    affectsVar: true,
  },
];

function buildSpec(seed: PlaySeed): PlaySpec {
  const costChannel: CostChannel = seed.costChannel ?? TYPE_TO_CHANNEL[seed.playType] ?? "price";
  return {
    playId: seed.playId,
    name: seed.name,
    channel: seed.channel,
    playType: seed.playType,
    group: seed.group,
    costChannel,
    threshold: seed.threshold ?? null,
    rebate: seed.rebate ?? null,
    rate: seed.rate ?? null,
    fixedAmount: seed.fixedAmount ?? null,
    displayValue: seed.displayValue ?? null,
    defaultG: seed.defaultG ?? null,
    defaultA: seed.defaultA ?? null,
    defaultK: seed.defaultK ?? null,
    baseRef: seed.baseRef ?? "",
    ruleText: seed.ruleText ?? "",
    affectsVar: seed.affectsVar ?? false,
    affectsFixed: seed.affectsFixed ?? false,
  };
}

export const PLAYS: PlaySpec[] = PLAY_SEEDS.map(buildSpec);

export function playById(playId: string): PlaySpec | undefined {
  return PLAYS.find((p) => p.playId === playId);
}

export function playsByChannel(channel: string): PlaySpec[] {
  return PLAYS.filter((p) => p.channel === channel);
}

export function skuById(skuId: string): SkuInputs | undefined {
  return SKUS.find((s) => s.id === skuId);
}
