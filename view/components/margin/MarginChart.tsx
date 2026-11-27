"use client";

import { SkuComputeResult } from "@/lib/margin/compute";

/**
 * 等净利率曲线图（手写 SVG，沿用门户图表视觉语言：
 * 网格 #ececf2 / 2.6px 圆角折线 / 白底彩描边圆点 / dash 虚线参考线）。
 */
const TIER_COLORS = ["#a9cdd4", "#81b5bd", "#5096a0", "#337c8a", "#205766"];
const GREEN = "#26775f";
const AMBER = "#a87927";
const INK = "var(--ink)";
const MUTED = "#9aa0b0";

const W = 640;
const H = 400;
const M = { left: 66, right: 28, top: 30, bottom: 48 };
const PW = W - M.left - M.right;
const PH = H - M.top - M.bottom;

function fmtTick(v: number): string {
  if (v >= 10000) return `${(v / 10000).toFixed(1).replace(/\.0$/, "")}万`;
  if (v >= 1000) return `${(v / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return `${Math.round(v)}`;
}

function fmtPrice(v: number): string {
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

export default function MarginChart({ result }: { result: SkuComputeResult }) {
  const { pMin, pMax, yMax, curves, modeA, modeB, price, p0 } = result;

  const x = (p: number) => M.left + ((p - pMin) / (pMax - pMin)) * PW;
  const y = (q: number) => M.top + PH - (q / yMax) * PH;

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => t * yMax);
  const xTicks = [0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => pMin + t * (pMax - pMin));

  const pathOf = (points: [number, number][]) => {
    if (!points.length) return "";
    return points.map((pt, i) => `${i === 0 ? "M" : "L"}${x(pt[0]).toFixed(1)},${y(pt[1]).toFixed(1)}`).join(" ");
  };

  // 场景标注点
  const marker =
    modeA && modeA.r !== null
      ? { px: price, py: modeA.q, label: `p ${fmtPrice(price)} → r ${modeA.rLabel}`, line: "h" as const }
      : modeB && !modeB.noSolution && modeB.qCont !== null
        ? { px: price, py: modeB.qCont, label: `r ${modeB.rLabel} → Q需 ${modeB.qWhole}`, line: "v" as const }
        : null;

  const clipId = `clip-${result.skuId}`;

  return (
    <svg
      className="chart-figure curve-svg"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`${result.skuName} 等净利率曲线图`}
    >
      <defs>
        <clipPath id={clipId}>
          <rect x={M.left} y={M.top} width={PW} height={PH} />
        </clipPath>
      </defs>

      {/* 网格 */}
      {yTicks.map((t, i) => (
        <g key={`y${i}`}>
          <line x1={M.left} y1={y(t)} x2={W - M.right} y2={y(t)} stroke="#ececf2" />
          <text x={M.left - 9} y={y(t) + 4} textAnchor="end" fill={MUTED} fontSize="10">
            {fmtTick(t)}
          </text>
        </g>
      ))}
      {xTicks.map((t, i) => (
        <g key={`x${i}`}>
          <line x1={x(t)} y1={M.top + PH} x2={x(t)} y2={M.top + PH + 5} stroke="#dfe0e8" />
          <text x={x(t)} y={M.top + PH + 18} textAnchor="middle" fill={MUTED} fontSize="10">
            {fmtTick(t)}
          </text>
        </g>
      ))}

      {/* 轴 */}
      <line x1={M.left} y1={M.top + PH} x2={W - M.right} y2={M.top + PH} stroke="#dfe0e8" />
      <line x1={M.left} y1={M.top} x2={M.left} y2={M.top + PH} stroke="#dfe0e8" />
      <text x={M.left + PW / 2} y={H - 8} textAnchor="middle" fill="#818696" fontSize="11">
        极限到手价 p（元）
      </text>
      <text
        x={14}
        y={M.top + PH / 2}
        textAnchor="middle"
        fill="#818696"
        fontSize="11"
        transform={`rotate(-90 14 ${M.top + PH / 2})`}
      >
        销量 Q（件）
      </text>

      {/* 曲线（裁剪到绘图区） */}
      <g clipPath={`url(#${clipId})`}>
        {curves.map((c, i) => {
          const isHighlight = c.highlight;
          const color = isHighlight ? GREEN : TIER_COLORS[i % TIER_COLORS.length];
          const is40 = c.label === "40%";
          const d = pathOf(c.points);
          if (!d) return null;
          return (
            <path
              key={c.label}
              d={d}
              fill="none"
              stroke={color}
              strokeWidth={isHighlight ? 3.2 : is40 ? 3 : 2.4}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          );
        })}

        {/* p₀ 琥珀虚线参考线 */}
        {p0 >= pMin && p0 <= pMax && (
          <line x1={x(p0)} y1={M.top} x2={x(p0)} y2={M.top + PH} stroke={AMBER} strokeDasharray="4 4" strokeWidth="1.4" />
        )}
        {/* 组合极限到手价（与 p₀ 重合时不重复画） */}
        {price >= pMin && price <= pMax && Math.abs(price - p0) > 0.5 && (
          <line x1={x(price)} y1={M.top} x2={x(price)} y2={M.top + PH} stroke={INK} strokeDasharray="2 4" strokeWidth="1.2" />
        )}

        {/* 场景标注 */}
        {marker && marker.py <= yMax && marker.py > 0 && marker.px >= pMin && marker.px <= pMax && (
          <g>
            {marker.line === "h" ? (
              <line
                x1={M.left}
                y1={y(marker.py)}
                x2={W - M.right}
                y2={y(marker.py)}
                stroke={GREEN}
                strokeDasharray="6 4"
                strokeWidth="1.4"
              />
            ) : (
              <line
                x1={M.left}
                y1={y(marker.py)}
                x2={x(marker.px)}
                y2={y(marker.py)}
                stroke={GREEN}
                strokeDasharray="6 4"
                strokeWidth="1.4"
              />
            )}
            <circle cx={x(marker.px)} cy={y(marker.py)} r="6.5" fill="#fff" stroke={GREEN} strokeWidth="1.8" />
            <circle cx={x(marker.px)} cy={y(marker.py)} r="3" fill={GREEN} />
            <g
              transform={`translate(${Math.min(Math.max(x(marker.px) - 70, M.left + 4), W - M.right - 150)}, ${Math.max(y(marker.py) - 30, M.top + 2)})`}
            >
              <rect width="156" height="20" rx="4" fill="#edf6f1" stroke={GREEN} strokeWidth="0.8" />
              <text x="78" y="14" textAnchor="middle" fill={GREEN} fontSize="11" fontWeight="600">
                {marker.label}
              </text>
            </g>
          </g>
        )}
      </g>

      {/* p₀ 标签 */}
      {p0 >= pMin && p0 <= pMax && (
        <g transform={`translate(${Math.min(Math.max(x(p0) - 26, M.left + 2), W - M.right - 54)}, ${M.top - 4})`}>
          <rect width="54" height="18" rx="4" fill="#fff5e3" stroke={AMBER} strokeWidth="0.8" />
          <text x="27" y="13" textAnchor="middle" fill={AMBER} fontSize="10.5" fontWeight="600">
            p₀ {fmtPrice(p0)}
          </text>
        </g>
      )}
    </svg>
  );
}
