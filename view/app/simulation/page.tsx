import type { Metadata } from "next";
import { Simulator } from "@/components/simulator";
import { reportPresets } from "@/lib/plan";
import { simulate } from "@/lib/simulation";

export const metadata: Metadata = { title: "促销预测" };

export default async function SimulationPage({ searchParams }: { searchParams: Promise<{ plan?: string | string[] }> }) {
  const { plan } = await searchParams;
  const presets = Object.values(reportPresets).map((plan) => simulate(plan)!);
  return <Simulator key={String(plan ?? "")} presets={presets} initialPlan={typeof plan === "string" ? plan : undefined} />;
}
