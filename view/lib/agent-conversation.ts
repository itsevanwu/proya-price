import type { RecommendMode } from "./margin/enumerate";
import type { SkuInputs } from "./margin/params";

export const suggestedQuestions = [
  { topic: "margin", text: "给定销量，哪些玩法能达到目标净利率？" },
  { topic: "volume", text: "给定净利率，哪些玩法能在目标销量内达标？" },
  { topic: "simulation", text: "红宝石精华 618，加深折扣能多赚多少？" },
] as const;

type Topic = typeof suggestedQuestions[number]["topic"];
export type MarginDraft = { mode: RecommendMode; skuId?: string; quantity?: number; rate?: number };
export type MarginRequest = Required<MarginDraft>;
type Step =
  | { kind: "simulation" }
  | { kind: "text"; text: string }
  | { kind: "clarify"; draft: MarginDraft; text: string; skuOptions?: SkuInputs[] }
  | { kind: "calculate"; draft: MarginRequest; sku: SkuInputs };

const compact = (text: string) => text.normalize("NFKC").toLowerCase().replace(/\s+/g, "");

function topicOf(text: string): Topic | undefined {
  if (/模拟|对比方案|618|增量利润|加深折扣/.test(text)) return "simulation";
  if (/反推|所需销量|目标销量|至少.*(卖|件)|(?:卖|销|售|要|需).*多少件|给定净利率/.test(text)) return "volume";
  if (/目标净利率|净利率|利润率|给定销量/.test(text)) return "margin";
  if (/销量/.test(text)) return "volume";
}

function productMatches(text: string, skus: SkuInputs[]) {
  const exact = skus.filter((sku) => text.includes(compact(sku.name)) || text.includes(compact(sku.id)));
  const matches = exact.length ? exact : skus.filter((sku) => {
    const name = compact(sku.name).replace(/\d+(?:\.\d+)?(?:ml|g|克|毫升)$/i, "");
    return name.length >= 2 && text.includes(name);
  });
  const channels = matches.filter((sku) => text.includes(compact(sku.channel)));
  return channels.length ? channels : matches;
}

export function nextAgentStep(
  message: string, skus: SkuInputs[], previous?: MarginDraft, suggestion?: Topic, selectedSkuId?: string,
): Step {
  const text = compact(message).replace(/(?<=\d),(?=\d{3}(?!\d))/g, "");
  const matches = productMatches(text, skus);
  const qty = text.match(/(-?\d+(?:\.\d+)?)(万?)件/) ?? text.match(/(?:销量|卖)(?:为|是|到|改成)?(-?\d+(?:\.\d+)?)(万?)(?![%\d.])/);
  const pct = text.match(/(-?\d+(?:\.\d+)?)%/);
  const plain = /^-?\d+(?:\.\d+)?$/.test(text) ? Number(text) : undefined;
  const followUp = previous && (qty || pct || plain !== undefined || matches.length || selectedSkuId);
  const explicit = topicOf(text);
  // 单独修改数值仍使用上一轮的测算方向，例如反推销量后追问“净利率改成 25% 呢”。
  let topic = suggestion ?? explicit;
  if (topic !== "simulation" && !suggestion && followUp && !/目标销量|目标净利率|给定|反推|所需|多少件|模拟|618|增量利润/.test(text)) topic = previous.mode;
  if (!topic) return { kind: "text", text: "我可以按商品测算净利率、反推达标销量，也可以对比红宝石精华的两套 618 方案。你想先算哪一种？" };
  if (topic === "simulation") return { kind: "simulation" };

  const draft: MarginDraft = !suggestion && previous?.mode === topic ? { ...previous } : { mode: topic };
  if (matches.length || selectedSkuId) draft.skuId = selectedSkuId ?? (matches.length === 1 ? matches[0].id : undefined);
  if (qty) draft.quantity = Number(qty[1]) * (qty[2] ? 10000 : 1);
  if (pct) draft.rate = Number(pct[1]);
  if (plain !== undefined && previous?.skuId && !suggestion) {
    if (previous.quantity === undefined) draft.quantity = plain;
    else if (previous.rate === undefined) draft.rate = plain;
  }
  const sku = skus.find((s) => s.id === draft.skuId) ?? (skus.length === 1 ? skus[0] : undefined);
  if (!sku) {
    return { kind: "clarify", draft, text: "你想测算哪款商品？请选择商品与渠道，也可以直接输入名称和规格。", skuOptions: matches.length ? matches : skus };
  }
  draft.skuId = sku.id;
  if (draft.quantity === undefined || !Number.isSafeInteger(draft.quantity) || draft.quantity <= 0) {
    draft.quantity = undefined;
    const text = topic === "margin" ? "预计能卖多少件？" : "目标销量是多少件？";
    return { kind: "clarify", draft, text: `${sku.name}（${sku.channel}），${text}请输入正整数。` };
  }
  if (draft.rate === undefined || !Number.isFinite(draft.rate)) {
    return { kind: "clarify", draft, text: `按 ${draft.quantity.toLocaleString("zh-CN")} 件测算，希望净利率达到多少？可以直接回复百分比，例如 20%。` };
  }
  return { kind: "calculate", sku, draft: { mode: topic, skuId: sku.id, quantity: draft.quantity, rate: draft.rate } };
}
