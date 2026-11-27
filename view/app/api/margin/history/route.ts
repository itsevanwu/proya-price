import { NextRequest, NextResponse } from "next/server";
import { clearHistory, readHistory, removeRecord } from "@/lib/margin/history";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const sku = params.get("sku") ?? "";
  const channel = params.get("channel") ?? "";
  const mode = params.get("mode") ?? "";
  const keyword = params.get("q") ?? "";

  let list = await readHistory();
  if (sku) list = list.filter((r) => r.skuId === sku || r.skuName.includes(sku));
  if (channel) list = list.filter((r) => r.channel === channel);
  if (mode) list = list.filter((r) => r.mode === mode);
  if (keyword) {
    const kw = keyword.toLowerCase();
    list = list.filter(
      (r) =>
        r.skuName.toLowerCase().includes(kw) ||
        r.comboLabel.toLowerCase().includes(kw) ||
        r.plays.some((p) => p.toLowerCase().includes(kw)),
    );
  }
  return NextResponse.json({ records: list });
}

export async function DELETE(req: NextRequest) {
  const id = req.nextUrl.searchParams.get("id");
  if (id) {
    const ok = await removeRecord(id);
    if (!ok) return NextResponse.json({ error: "记录不存在" }, { status: 404 });
    return NextResponse.json({ ok: true });
  }
  await clearHistory();
  return NextResponse.json({ ok: true });
}
