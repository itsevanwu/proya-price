import type { ReactNode } from "react";
import { PlanComparison } from "@/components/agent/plan-comparison";
import { FinanceViews } from "@/components/margin/finance-views";
import { MarginDataProvider } from "@/components/margin/data-context";
import "../margin.css";
import "../agent.css";

export default function FinanceLayout({ children }: { children: ReactNode }) {
  return (
    <MarginDataProvider>
      {children}
      <FinanceViews comparison={<PlanComparison />} />
    </MarginDataProvider>
  );
}
