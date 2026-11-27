"use client";

import { Activity, useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { DecisionAgent } from "@/components/agent/decision-agent";
import { MarginWorkspace } from "./workspace";

// 保留已打开的财务视图，切换导航后可接着校对、调整参数或翻阅推荐结果。
export function FinanceViews({ comparison }: { comparison: ReactNode }) {
  const path = usePathname();
  const isAgent = path === "/agent";
  const [visited, setVisited] = useState({ agent: isAgent, margin: !isAgent });
  useEffect(() => {
    setVisited((prev) => isAgent ? { ...prev, agent: true } : { ...prev, margin: true });
  }, [isAgent]);

  return (
    <>
      <Activity mode={isAgent ? "visible" : "hidden"}>
        {(isAgent || visited.agent) && <DecisionAgent comparison={comparison} />}
      </Activity>
      <Activity mode={isAgent ? "hidden" : "visible"}>
        {(!isAgent || visited.margin) && <MarginWorkspace />}
      </Activity>
    </>
  );
}
