import type { Metadata } from "next";
import { Simulator } from "@/components/simulator";

export const metadata: Metadata = { title: "反事实模拟" };

export default function SimulationPage() {
  return <Simulator />;
}
