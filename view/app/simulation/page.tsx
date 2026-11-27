import type { Metadata } from "next";
import { Simulator } from "@/components/simulator";
import { reportPresets } from "@/lib/plan";
import { simulate } from "@/lib/simulation";

export const metadata: Metadata = { title: "促销预测" };

export default function SimulationPage() {
  return <Simulator initial={simulate(reportPresets.P1)!} />;
}
