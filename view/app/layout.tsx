import type { Metadata, Viewport } from "next";
import { Header } from "@/components/shell";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "促销需求模型看板 · PROYA", template: "%s · PROYA" },
  description: "珀莱雅营销分析工作台的模型看板、反事实模拟与模型问答演示。",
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
