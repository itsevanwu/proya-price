import { parsePlan } from "@/lib/plan";
import { simulate } from "@/lib/simulation";

export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  const checked = parsePlan(body);
  if ("error" in checked) return Response.json(checked, { status: 400 });
  const result = simulate(checked.plan);
  if (!result) return Response.json({ error: "窗口或范围没有匹配到演示建模单元。可使用双抗、源力、红宝石、防晒或 ALL。" }, { status: 422 });
  return Response.json(result);
}
