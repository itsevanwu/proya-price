"use client";

import { FlaskConical, LayoutDashboard, MessagesSquare, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

const destinations = [
  { href: "/", label: "模型看板", icon: LayoutDashboard },
  { href: "/simulation", label: "反事实模拟", icon: SlidersHorizontal },
  { href: "/assistant", label: "模型问答", icon: MessagesSquare },
];

export function Header() {
  const path = usePathname();
  return (
    <header className="masthead">
      <div className="masthead-inner">
        <Link href="/" className="wordmark" aria-label="PROYA 营销分析工作台首页">
          <b>PROYA</b><span>营销分析工作台</span>
        </Link>
        <nav aria-label="主导航">
          {destinations.map(({ href, label, icon: Icon }) => (
            <Link key={href} href={href} aria-current={path === href ? "page" : undefined}>
              <Icon size={16} aria-hidden />{label}
            </Link>
          ))}
        </nav>
        <span className="demo-badge"><FlaskConical size={14} aria-hidden /> 演示数据</span>
      </div>
    </header>
  );
}
