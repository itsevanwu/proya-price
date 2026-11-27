import type { PlaySpec, SkuInputs } from "./params";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function isSku(value: unknown): value is SkuInputs {
  return record(value) && [value.id, value.channel, value.name].every((s) => typeof s === "string" && s.length > 0)
    && [value.fixedCost, value.baseVar, value.baselinePrice, value.priceMin, value.priceMax].every(Number.isFinite)
    && Number(value.baselinePrice) > 0 && Number(value.priceMax) > Number(value.priceMin);
}

function isPlay(value: unknown): value is PlaySpec {
  return record(value)
    && [value.playId, value.name, value.channel, value.playType, value.group, value.ruleText, value.baseRef].every((s) => typeof s === "string")
    && ["price", "gift_threshold", "gift_fixed", "influencer"].includes(String(value.costChannel))
    && [value.threshold, value.rebate, value.rate, value.fixedAmount, value.displayValue,
        value.defaultG, value.defaultA, value.defaultK].every((n) => n === null || Number.isFinite(n))
    && (value.threshold === null || Number(value.threshold) > 0)
    && typeof value.affectsVar === "boolean" && typeof value.affectsFixed === "boolean";
}

export function isPlayList(value: unknown): value is PlaySpec[] {
  return Array.isArray(value) && value.every(isPlay);
}
