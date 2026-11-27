import type { Metadata } from "next";

export const metadata: Metadata = { title: "决策 Agent" };

export default function AgentPage() {
  return (
    <header className="page-heading agent-heading" data-enter>
      <div><p className="section-kicker">经营决策</p><h1>决策 Agent</h1>
        <p className="page-subtitle">从一个经营问题开始，比较玩法组合或促销方案。</p></div>
    </header>
  );
}
