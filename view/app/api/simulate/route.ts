import { findScenario, parseScenarioInput, simulate } from "@/lib/simulation";

export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  const input = parseScenarioInput(body);
  if (!input) return Response.json({ error: "请选择活动，并输入有效范围内的直降、叠券和赠品力度。" }, { status: 400 });
  const scenario = findScenario(input.scenarioId)!;
  return Response.json(simulate(scenario, input));
}
