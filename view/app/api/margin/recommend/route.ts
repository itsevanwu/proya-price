import { NextRequest, NextResponse } from "next/server";
import { EnumerateResult, RecommendMode, enumerateCombos } from "@/lib/margin/enumerate";
import { isPlayList, isSku } from "@/lib/margin/catalog";
import { PlaySpec, SkuInputs } from "@/lib/margin/params";
import { PLAYS } from "@/lib/margin/examples";
import { addRecords } from "@/lib/margin/history";

export const dynamic = "force-dynamic";

interface RecommendBody {
  sku: SkuInputs;
  plays?: PlaySpec[];
  mode: RecommendMode;
  /** margin 模式：给定销量 */
  quantity?: number;
  /** margin 模式：目标净利率（如 0.15） */
  targetRate?: number;
  /** volume 模式：给定净利率（如 0.3） */
  rate?: number;
  /** volume 模式：目标销量（件） */
  targetQuantity?: number;
  save?: boolean;
}

export async function POST(req: NextRequest) {
  let body: RecommendBody;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "请求体不是合法 JSON" }, { status: 400 });
  }

  if (!isSku(body?.sku)) {
    return NextResponse.json({ error: "缺少 SKU" }, { status: 400 });
  }
  if (body.mode !== "margin" && body.mode !== "volume") {
    return NextResponse.json({ error: "mode 必须为 margin 或 volume" }, { status: 400 });
  }
  if (body.mode === "margin" && (!Number.isSafeInteger(body.quantity) || body.quantity! <= 0 || !Number.isFinite(body.targetRate))) {
    return NextResponse.json({ error: "margin 模式需要 quantity 与 targetRate" }, { status: 400 });
  }
  if (body.mode === "volume" && (!Number.isFinite(body.rate) || !Number.isSafeInteger(body.targetQuantity) || body.targetQuantity! <= 0)) {
    return NextResponse.json({ error: "volume 模式需要 rate 与 targetQuantity" }, { status: 400 });
  }

  const plays = body.plays === undefined ? PLAYS : body.plays;
  if (!isPlayList(plays)) return NextResponse.json({ error: "玩法数据无效" }, { status: 400 });
  const pool = plays.filter((play) => play.channel === body.sku.channel);
  const params =
    body.mode === "margin"
      ? { quantity: body.quantity, targetRate: body.targetRate }
      : { targetRate: body.rate, targetQuantity: body.targetQuantity };

  const result: EnumerateResult = enumerateCombos(body.sku, pool, body.mode, params);

  if (body.save) {
    const passCount = result.combos.filter((c) => c.pass).length;
    const best = result.combos.find((c) => c.pass) ?? result.combos[0];
    const inputLabel =
      body.mode === "margin"
        ? `销量 Q＝${body.quantity} 件，目标净利率 ${(body.targetRate! * 100).toFixed(0)}%`
        : `净利率 r＝${(body.rate! * 100).toFixed(0)}%，目标销量 ${body.targetQuantity} 件`;
    const outputLabel =
      `枚举 ${result.combos.length} 个组合，达标 ${passCount} 个` +
      (best ? `；最佳：${best.label}（${best.valueLabel}）` : "");
    await addRecords([{
      source: "chat",
      skuId: body.sku.id,
      skuName: body.sku.name,
      channel: body.sku.channel,
      comboLabel: "推荐组合（系统枚举）",
      plays: best?.playNames ?? [],
      fixed: best?.fixed ?? 0,
      variable: best?.variable ?? 0,
      price: best?.price ?? 0,
      mode: body.mode,
      inputLabel,
      outputLabel,
      note: result.truncated ? "组合数达上限，结果可能不完整" : "",
    }]);
  }

  return NextResponse.json({
    ...result,
    scenario: {
      mode: body.mode,
      skuName: body.sku.name,
      channel: body.sku.channel,
      fixedCost: body.sku.fixedCost,
      baseVar: body.sku.baseVar,
      baselinePrice: body.sku.baselinePrice,
      ...params,
      targetRateLabel:
        body.mode === "margin"
          ? `${(body.targetRate! * 100).toFixed(0)}%`
          : `${(body.rate! * 100).toFixed(0)}%`,
    },
  });
}
