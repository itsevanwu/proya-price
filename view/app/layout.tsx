import type { Metadata, Viewport } from "next";
import { Header } from "@/components/shell";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "销售分析 · PROYA", template: "%s · PROYA" },
  description: "珀莱雅经营决策工作台，提供销售分析、促销预测、利润测算与决策 Agent。",
  other: { "page-type": "software", "site-kind": "software" },
};

export const viewport: Viewport = { themeColor: "#f4f7f8" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="zh-CN" data-type="software">
      <body>
        <a className="skip-link" href="#main">跳到主要内容</a>
        <Header />
        <main id="main" className="workbench">{children}</main>
      </body>
    </html>
  );
}
