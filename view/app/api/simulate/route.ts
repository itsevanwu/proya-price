import { hasProductPrices, parsePlan, parseProductPlan } from "@/lib/plan";
import { simulate, simulateProductPlan } from "@/lib/simulation";

export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  const checked = hasProductPrices(body) ? parseProductPlan(body) : parsePlan(body);
  if ("error" in checked) return Response.json(checked, { status: 400 });
  const result = "product_prices" in checked.plan ? simulateProductPlan(checked.plan) : simulate(checked.plan);
  if (!result) return Response.json({ error: "未找到参与活动的商品，请从下拉列表选择，或检查商品编码。" }, { status: 422 });
  return Response.json(result);
}
