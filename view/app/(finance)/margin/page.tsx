import type { Metadata } from "next";
import { MarginDatasetLabel } from "@/components/margin/workspace";

export const metadata: Metadata = { title: "利润测算" };

export default function MarginPage() {
  return (
    <header className="page-heading margin-ui" data-enter>
      <div><p className="section-kicker">财务测算</p><h1>利润测算</h1>
        <p className="page-subtitle">选择商品与活动玩法，测算净利率，或反推达标所需销量。</p></div>
      <MarginDatasetLabel />
    </header>
  );
}
