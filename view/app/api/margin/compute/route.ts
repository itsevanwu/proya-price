import { NextRequest, NextResponse } from "next/server";
import { computeSku, ScenarioMode, SkuComputeResult } from "@/lib/margin/compute";
import { PlaySelection, PlaySpec, SkuInputs } from "@/lib/margin/params";
import { isPlayList, isSku } from "@/lib/margin/catalog";
import { PLAYS } from "@/lib/margin/examples";
import { addRecords } from "@/lib/margin/history";

export const dynamic = "force-dynamic";

interface ComputeBody {
  skus: SkuInputs[];
  plays?: PlaySpec[];
  selections: { playId: string; g?: number | null; a?: number | null; k?: number | null }[];
  mode: ScenarioMode;
  quantity?: number | null;
  targetRate?: number | null;
  save?: boolean;
}

export async function POST(req: NextRequest) {
  let body: ComputeBody;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "请求体不是合法 JSON" }, { status: 400 });
  }

  if (!Array.isArray(body?.skus) || !body.skus.length || !body.skus.every(isSku)) {
    return NextResponse.json({ error: "请选择有效的商品和成本参数" }, { status: 400 });
  }
  if (body.mode !== "A" && body.mode !== "B") {
    return NextResponse.json({ error: "mode 必须为 A（给销量求净利率）或 B（给净利率求销量）" }, { status: 400 });
  }

  const plays = body.plays === undefined ? PLAYS : body.plays;
  if (!isPlayList(plays) || !Array.isArray(body.selections ?? [])
    || ![body.quantity, body.targetRate].every((v) => v == null || Number.isFinite(v))) {
    return NextResponse.json({ error: "请输入有效的玩法和测算参数" }, { status: 400 });
  }
  const selections: PlaySelection[] = [];
  for (const sel of body.selections ?? []) {
    if (!sel || ![sel.g, sel.a, sel.k].every((v) => v == null || Number.isFinite(v))) {
      return NextResponse.json({ error: "玩法成本参数无效" }, { status: 400 });
    }
    const play = plays.find((p) => p.playId === sel.playId);
    if (!play) {
      return NextResponse.json({ error: `未知玩法：${sel.playId}` }, { status: 400 });
    }
    selections.push({ play, g: sel.g ?? null, a: sel.a ?? null, k: sel.k ?? null });
  }

  const results: SkuComputeResult[] = body.skus.map((sku) =>
    computeSku(sku, selections.filter((s) => s.play.channel === sku.channel), body.mode, body.quantity ?? null, body.targetRate ?? null),
  );

  if (body.save) {
    await addRecords(results.map((r) => {
      const names = selections.filter((s) => s.play.channel === r.channel).map((s) => s.play.name);
      const comboLabel = names.join("＋") || "无玩法（裸价）";
      const inputLabel =
        body.mode === "A"
          ? `销量 Q＝${body.quantity ?? "—"} 件`
          : `目标净利率 r＝${body.targetRate !== undefined && body.targetRate !== null ? (body.targetRate * 100).toFixed(0) + "%" : "—"}`;
      let outputLabel = "—";
      if (body.mode === "A" && r.modeA) outputLabel = `净利率 r＝${r.modeA.rLabel}`;
      if (body.mode === "B" && r.modeB) outputLabel = `Q需＝${r.modeB.qWhole}`;
      return {
        source: "dashboard",
        skuId: r.skuId,
        skuName: r.skuName,
        channel: r.channel,
        comboLabel,
        plays: names,
        fixed: r.fixed,
        variable: r.variable,
        price: r.price,
        mode: body.mode,
        inputLabel,
        outputLabel,
        note: r.error ?? (r.warnings.length ? r.warnings.join("；") : ""),
      };
    }));
  }

  return NextResponse.json({ results });
}
