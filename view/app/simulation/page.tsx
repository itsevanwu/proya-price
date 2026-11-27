import type { Metadata } from "next";
import { Simulator } from "@/components/simulator";
import { defaultPlan } from "@/lib/plan";
import { simulate } from "@/lib/simulation";

export const metadata: Metadata = { title: "反事实模拟" };

export default function SimulationPage() {
  return <Simulator initial={simulate(defaultPlan)!} />;
}
