import { parsePlan } from "@/lib/plan";
import { simulate } from "@/lib/simulation";

export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  const checked = parsePlan(body);
  if ("error" in checked) return Response.json(checked, { status: 400 });
  const result = simulate(checked.plan);
  if (!result) return Response.json({ error: "未找到参与活动的商品，请从下拉列表选择，或检查输入的商品名称。" }, { status: 422 });
  return Response.json(result);
}
