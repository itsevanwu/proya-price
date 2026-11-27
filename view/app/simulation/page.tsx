import type { Metadata } from "next";
import { Simulator } from "@/components/simulator";
import { reportPresets } from "@/lib/plan";
import { simulate } from "@/lib/simulation";

export const metadata: Metadata = { title: "促销预测" };

export default function SimulationPage() {
  const presets = Object.values(reportPresets).map((plan) => simulate(plan)!);
  return <Simulator presets={presets} />;
}
