"use client";

import { useState } from "react";
import { EnumeratedCombo, EnumerateResult } from "@/lib/margin/enumerate";

interface ScenarioInfo {
  mode: "margin" | "volume";
  skuName: string;
  channel: string;
  fixedCost: number;
  baseVar: number;
  baselinePrice: number;
  quantity?: number;
  targetRate?: number;
  rate?: number;
  targetQuantity?: number;
  targetRateLabel: string;
}

export type RecommendResponse = EnumerateResult & { scenario: ScenarioInfo };

const GREEN = "#26775f";
const RED = "#c0392b";

function PassPill({ pass }: { pass: boolean }) {
  return <span className={`state-pill ${pass ? "pass" : "fail"}`}>{pass ? "✓ 达标" : "✗ 未达标"}</span>;
}

function fmtNum(v: number): string {
  return Number.isInteger(v) ? v.toLocaleString("en-US") : v.toFixed(2);
}

function TopTable({
  combos,
  columns,
}: {
  combos: EnumeratedCombo[];
  columns: { label: string; render: (c: EnumeratedCombo) => React.ReactNode }[];
}) {
  return (
    <table className="data-table">
      <thead>
        <tr>
          <th>玩法组合</th>
          {columns.map((col) => (
            <th key={col.label}>{col.label}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {combos.map((c) => (
          <tr key={JSON.stringify(c.playIds)}>
            <td>{c.label}</td>
            {columns.map((col) => (
              <td key={col.label} className="num">
                {col.render(c)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function SlideDeck({ data }: { data: RecommendResponse }) {
  const [index, setIndex] = useState(0);
  const s = data.scenario;
  const isMargin = s.mode === "margin";
  const passCount = data.combos.filter((c) => c.pass).length;
  const passCombos = data.combos.filter((c) => c.pass);
  const top = data.combos.slice(0, 12);
  const best = passCombos[0] ?? data.combos[0];

  const slides: { kicker: string; title: string; body: React.ReactNode }[] = [
    {
      kicker: "推荐结论",
      title: isMargin
        ? `${passCount} 个组合净利率 ≥ ${s.targetRateLabel}，推荐如下`
        : `${passCount} 个组合 Q需 ≤ ${fmtNum(s.targetQuantity!)} 件，推荐如下`,
      body: passCount === 0 ? (
        <p className="data-note amber">
          当前候选池内没有组合能达标。可尝试提高目标销量、降低目标净利率，或在玩法池中补充更有利的玩法。
        </p>
      ) : (
        <>
          <ul>
            {passCombos.slice(0, 6).map((c, i) => (
              <li key={JSON.stringify(c.playIds)}>
                <b>第 {i + 1} 推荐：{c.label}</b> — {c.valueLabel}（v′ {fmtNum(c.variable)}、F{" "}
                {fmtNum(c.fixed)}、p {fmtNum(c.price)}）
              </li>
            ))}
            {passCombos.length > 6 && <li>…另有 {passCombos.length - 6} 个达标组合，见「结果与达标」表格。</li>}
          </ul>
          <p className="data-note" style={{ marginTop: 10 }}>
            最佳组合：{best.label}，{best.valueLabel}。该结论已写入看板页的「历史测算记录」。
          </p>
        </>
      ),
    },
    {
      kicker: "已知条件",
      title: `${s.skuName}（${s.channel}）的测算前提`,
      body: (
        <div className="kv">
          <span className="k">SKU</span>
          <span className="v">
            {s.skuName}（{s.channel}）
          </span>
          <span className="k">固定成本 FC</span>
          <span className="v">{fmtNum(s.fixedCost)} 元/活动期</span>
          <span className="k">单件可变成本 v</span>
          <span className="v">{fmtNum(s.baseVar)} 元/件</span>
          <span className="k">基准极限到手价 p₀</span>
          <span className="v">{fmtNum(s.baselinePrice)} 元</span>
          {isMargin ? (
            <>
              <span className="k">给定销量 Q</span>
              <span className="v">{fmtNum(s.quantity!)} 件</span>
              <span className="k">目标净利率</span>
              <span className="v">{s.targetRateLabel}</span>
            </>
          ) : (
            <>
              <span className="k">给定净利率 r</span>
              <span className="v">{s.targetRateLabel}</span>
              <span className="k">目标销量</span>
              <span className="v">{fmtNum(s.targetQuantity!)} 件</span>
            </>
          )}
        </div>
      ),
    },
    {
      kicker: "枚举过程",
      title: `候选池 ${data.poolSize} 个玩法 → ${data.totalEnumerated} 个组合`,
      body: (
        <>
          <ul>
            <li>
              候选玩法池：该渠道 {data.poolSize} 条玩法，逐个取子集枚举，
              组合数上限 200、单组合最多 4 个玩法，并始终包含「无玩法（裸价 p₀）」作基准。
            </li>
            {data.groupRules.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
            {data.truncated && <li style={{ color: "#a87927" }}>组合数达到上限，结果可能不完整。</li>}
          </ul>
          <p className="data-note" style={{ marginTop: 10 }}>
            每个组合按成本规则计算 v′（满赠 Δv＝min(g×p₀÷T,g)、达播 Δv＝a×p₀ ΔF＝K）与组合极限到手价 p，
            再代入 {isMargin ? "r ＝ 1 − v′/p − F/(p×Q)" : "Q需 ＝ F ÷ [(1−r)p − v′]"}。
          </p>
        </>
      ),
    },
    {
      kicker: "组合测算",
      title: "各组合的成本与极限到手价（前 12）",
      body: (
        <TopTable
          combos={top}
          columns={[
            { label: "v′（元/件）", render: (c) => fmtNum(c.variable) },
            { label: "F（元）", render: (c) => fmtNum(c.fixed) },
            { label: "p（元）", render: (c) => fmtNum(c.price) },
          ]}
        />
      ),
    },
    {
      kicker: "结果与达标",
      title: isMargin ? "各组合净利率与达标判断" : "各组合所需销量与达标判断",
      body: (
        <TopTable
          combos={data.combos}
          columns={[
            {
              label: isMargin ? "净利率 r" : "Q需（最低整件）",
              render: (c) =>
                c.noSolution ? (
                  <span className="state-pill warn">无有限解</span>
                ) : (
                  <b style={{ color: c.pass ? GREEN : RED }}>{c.valueLabel}</b>
                ),
            },
            { label: "达标", render: (c) => <PassPill pass={c.pass} /> },
          ]}
        />
      ),
    },
  ];

  const slide = slides[index];
  const go = (next: number) => setIndex(Math.min(Math.max(next, 0), slides.length - 1));

  return (
    <div className="slide-deck">
      <div className="slide-stage">
        <div className="slide-kicker">
          <span className="page-no">
            {index + 1} / {slides.length}
          </span>
          <span className="kicker">{slide.kicker}</span>
        </div>
        <div className="slide-fade" key={index}>
          <h4 className="slide-title">{slide.title}</h4>
          <div className="slide-body">{slide.body}</div>
        </div>
      </div>
      <div className="slide-nav">
        <button
          type="button"
          className="page-action"
          onClick={() => go(index - 1)}
          disabled={index === 0}
        >
          ← 上一页
        </button>
        <div className="dots" role="group" aria-label="幻灯片页码">
          {slides.map((_, i) => (
            <button
              key={i}
              type="button"
              className={`dot2 ${i === index ? "on" : ""}`}
              aria-label={`第 ${i + 1} 页，${slides[i].kicker}`}
              aria-current={i === index}
              onClick={() => go(i)}
            />
          ))}
        </div>
        <span className="counter">
          {index + 1} / {slides.length}
        </span>
        <button
          type="button"
          className="page-action"
          onClick={() => go(index + 1)}
          disabled={index === slides.length - 1}
        >
          下一页 →
        </button>
      </div>
    </div>
  );
}
