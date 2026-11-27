import type { Metadata } from "next";
import { Simulator } from "@/components/simulator";
import { defaultPlan } from "@/lib/plan";
import { simulate } from "@/lib/simulation";

export const metadata: Metadata = { title: "促销试算" };

export default function SimulationPage() {
  return <Simulator initial={simulate(defaultPlan)!} />;
}
