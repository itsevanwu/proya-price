"use client";

import { Bot, Calculator, LayoutDashboard, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

const destinations = [
  { href: "/", label: "销售分析", icon: LayoutDashboard },
  { href: "/simulation", label: "促销预测", icon: SlidersHorizontal },
  { href: "/margin", label: "利润测算", icon: Calculator },
  { href: "/agent", label: "决策 Agent", icon: Bot },
];

export function Header() {
  const path = usePathname();
  return (
    <header className="masthead">
      <div className="masthead-inner">
        <Link href="/" className="wordmark" aria-label="PROYA 经营决策工作台首页">
          <b>PROYA</b><span>经营决策工作台</span>
        </Link>
        <nav aria-label="主导航">
          {destinations.map(({ href, label, icon: Icon }) => (
            <Link key={href} href={href} aria-current={path === href ? "page" : undefined}>
              <Icon size={16} aria-hidden />{label}
            </Link>
          ))}
        </nav>
      </div>
    </header>
  );
}
