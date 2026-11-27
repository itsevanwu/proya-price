"use client";

import { useEffect, useMemo, useState } from "react";
import { ScenarioMode, SkuComputeResult } from "@/lib/margin/compute";
import { PlaySpec, SkuInputs } from "@/lib/margin/params";
import MarginChart from "./MarginChart";
import HistoryPanel from "./HistoryPanel";

interface PlayParam {
  g: string;
  a: string;
  k: string;
}



function num(v: string | undefined, fallback: number): number {
  const parsed = parseFloat(v ?? "");
  return Number.isFinite(parsed) ? parsed : fallback;
}

function nullableNum(v: string): number | null {
  if (v.trim() === "") return null;
  const parsed = parseFloat(v);
  return Number.isFinite(parsed) ? parsed : null;
}

export default function Dashboard({
  skus,
  plays,
}: {
  skus: SkuInputs[];
  plays: PlaySpec[];
}) {
  const [selectedSkuIds, setSelectedSkuIds] = useState<string[]>([skus[0]?.id ?? ""]);
  const [skuEdits, setSkuEdits] = useState<Record<string, Partial<SkuInputs>>>({});
  const [selectedPlayIds, setSelectedPlayIds] = useState<string[]>([]);
  const [playParams, setPlayParams] = useState<Record<string, PlayParam>>({});
  const [mode, setMode] = useState<ScenarioMode>("A");
  const [quantity, setQuantity] = useState("500");
  const [targetRatePct, setTargetRatePct] = useState("30");

  const [results, setResults] = useState<SkuComputeResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [historyTick, setHistoryTick] = useState(0);

  const effectiveSkus = useMemo(
    () =>
      selectedSkuIds
        .map((id) => {
          const base = skus.find((s) => s.id === id);
          if (!base) return null;
          const edit = skuEdits[id] ?? {};
          const merged: SkuInputs = {
            ...base,
            fixedCost: num(String(edit.fixedCost ?? base.fixedCost), base.fixedCost),
            baseVar: num(String(edit.baseVar ?? base.baseVar), base.baseVar),
            baselinePrice: num(String(edit.baselinePrice ?? base.baselinePrice), base.baselinePrice),
            priceMin: Math.round(num(String(edit.baselinePrice ?? base.baselinePrice), base.baselinePrice) * 0.4),
            priceMax: Math.round(num(String(edit.baselinePrice ?? base.baselinePrice), base.baselinePrice) * 1.2),
          };
          return merged;
        })
        .filter((s): s is SkuInputs => s !== null),
    [selectedSkuIds, skuEdits, skus],
  );

  const selectionPayload = useMemo(
    () =>
      selectedPlayIds.filter((id) => plays.some((play) => play.playId === id && effectiveSkus.some((sku) => sku.channel === play.channel))).map((id) => {
        const p = playParams[id];
        return {
          playId: id,
          g: p ? nullableNum(p.g) : null,
          a: p ? nullableNum(p.a) : null,
          k: p ? nullableNum(p.k) : null,
        };
      }),
    [selectedPlayIds, playParams, plays, effectiveSkus],
  );

  const payload = useMemo(() => JSON.stringify({
    skus: effectiveSkus, plays, selections: selectionPayload, mode,
    quantity: mode === "A" && quantity.trim() ? Number(quantity) : null,
    targetRate: mode === "B" && targetRatePct.trim() ? Number(targetRatePct) / 100 : null,
  }), [effectiveSkus, plays, selectionPayload, mode, quantity, targetRatePct]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setError("");
    setSaveMsg(null);
    setResults([]);
    if (!effectiveSkus.length) { setLoading(false); return; }
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/margin/compute", {
          method: "POST", headers: { "Content-Type": "application/json" },
          signal: controller.signal, body: payload,
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        if (!controller.signal.aborted) setResults(data.results);
      } catch (e) {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "测算失败");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [effectiveSkus.length, payload]);

  const toggleSku = (id: string) => {
    setSelectedSkuIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const togglePlay = (id: string) => {
    setSelectedPlayIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      if (!prev.includes(id)) {
        const play = plays.find((p) => p.playId === id);
        setPlayParams((pp) => ({
          ...pp,
          [id]: {
            g: String(play?.defaultG ?? ""),
            a: String(play?.defaultA ?? ""),
            k: String(play?.defaultK ?? ""),
          },
        }));
      }
      return next;
    });
  };

  const setParam = (id: string, field: keyof PlayParam, value: string) => {
    setPlayParams((prev) => {
      const cur = prev[id] ?? { g: "", a: "", k: "" };
      return { ...prev, [id]: { ...cur, [field]: value } };
    });
  };

  const saveToHistory = async () => {
    setSaveMsg(null);
    setSaving(true);
    try {
      const res = await fetch("/api/margin/compute", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...JSON.parse(payload), save: true }),
      });
      if (!res.ok) throw new Error();
      setSaveMsg(`已记录 ${effectiveSkus.length} 条测算到历史`);
      setHistoryTick((t) => t + 1);
    } catch {
      setError("记录失败，请重试");
    } finally {
      setSaving(false);
    }
  };

  const primary = results.find((r) => r.skuId === selectedSkuIds[0]) ?? results[0];

  const groupedPlays = useMemo(() => {
    const channels = Array.from(new Set(effectiveSkus.map((s) => s.channel)));
    return channels.map((c) => ({
      channel: c,
      items: plays.filter((p) => p.channel === c),
    }));
  }, [effectiveSkus, plays]);

  return (
    <div className="board-layout">
      {/* ============ 左侧：选择区 ============ */}
      <aside className="board-side">
        <section className="content-panel">
          <div className="panel-head">
            <h2 className="panel-title">
              <span className="step-no">01</span>选择 SKU
            </h2>
            <span className="panel-sub">可多选，每 SKU 一张图</span>
          </div>
          <div className="panel-body">
            <div className="pick-list">
              {skus.map((sku) => {
                const on = selectedSkuIds.includes(sku.id);
                const edit = skuEdits[sku.id] ?? {};
                return (
                  <div key={sku.id}>
                    <button
                      type="button"
                      className={`pick-card ${on ? "on" : ""}`}
                      onClick={() => toggleSku(sku.id)}
                      aria-pressed={on}
                    >
                      <span className="tick">{on ? "✓" : ""}</span>
                      <span>
                        <span className="card-name">{sku.name}</span>
                        <span className="card-meta">
                          {sku.channel} · F {num(String(edit.fixedCost ?? sku.fixedCost), sku.fixedCost)} · v{" "}
                          {num(String(edit.baseVar ?? sku.baseVar), sku.baseVar)} · p₀{" "}
                          {num(String(edit.baselinePrice ?? sku.baselinePrice), sku.baselinePrice)}
                        </span>
                      </span>
                    </button>
                    {on && (
                      <div className="param-grid">
                        <label className="param-field">
                          F
                          <input
                            type="number"
                            value={String(edit.fixedCost ?? sku.fixedCost)}
                            onChange={(e) =>
                              setSkuEdits((prev) => ({
                                ...prev,
                                [sku.id]: { ...prev[sku.id], fixedCost: parseFloat(e.target.value) || 0 },
                              }))
                            }
                          />
                        </label>
                        <label className="param-field">
                          v
                          <input
                            type="number"
                            value={String(edit.baseVar ?? sku.baseVar)}
                            onChange={(e) =>
                              setSkuEdits((prev) => ({
                                ...prev,
                                [sku.id]: { ...prev[sku.id], baseVar: parseFloat(e.target.value) || 0 },
                              }))
                            }
                          />
                        </label>
                        <label className="param-field">
                          p₀
                          <input
                            type="number"
                            value={String(edit.baselinePrice ?? sku.baselinePrice)}
                            onChange={(e) =>
                              setSkuEdits((prev) => ({
                                ...prev,
                                [sku.id]: { ...prev[sku.id], baselinePrice: parseFloat(e.target.value) || 0 },
                              }))
                            }
                          />
                        </label>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        <section className="content-panel">
          <div className="panel-head">
            <h2 className="panel-title">
              <span className="step-no">02</span>玩法组合
            </h2>
            <span className="panel-sub">同互斥组只能选其一</span>
          </div>
          <div className="panel-body">
            {groupedPlays.length === 0 && (
              <p className="data-note">先在 01 中选择 SKU，这里会按其渠道给出可选玩法。</p>
            )}
            {groupedPlays.map((group) => (
              <div key={group.channel} style={{ marginBottom: 14 }}>
                <div
                  style={{
                    fontSize: 11.5,
                    fontWeight: 700,
                    color: "var(--muted)",
                    letterSpacing: 1,
                    marginBottom: 7,
                  }}
                >
                  {group.channel}
                </div>
                <div className="pick-list">
                  {group.items.map((play) => {
                    const on = selectedPlayIds.includes(play.playId);
                    const param = playParams[play.playId];
                    return (
                      <div key={play.playId}>
                        <button
                          type="button"
                          className={`pick-card ${on ? "on" : ""}`}
                          onClick={() => togglePlay(play.playId)}
                          aria-pressed={on}
                        >
                          <span className="tick">{on ? "✓" : ""}</span>
                          <span>
                            <span className="card-name">
                              {play.name}
                              {play.group && (
                                <span className="state-pill info" style={{ marginLeft: 6 }}>
                                  互斥：{play.group}
                                </span>
                              )}
                            </span>
                            <span className="card-meta">
                              {play.playType}
                              {play.costChannel === "price" ? " · 作用到手价 p" : " · 影响成本"}
                            </span>
                          </span>
                        </button>
                        {on && (play.costChannel === "gift_threshold" || play.costChannel === "gift_fixed") && (
                          <div className="param-grid">
                            {play.costChannel === "gift_threshold" && play.threshold !== null && (
                              <span className="param-field">
                                T（门槛）<b>{play.threshold}</b>
                              </span>
                            )}
                            <label className="param-field">
                              g（赠品成本）
                              <input
                                type="number"
                                step="0.1"
                                value={param?.g ?? ""}
                                placeholder={String(play.defaultG ?? "")}
                                onChange={(e) => setParam(play.playId, "g", e.target.value)}
                              />
                            </label>
                          </div>
                        )}
                        {on && play.costChannel === "influencer" && (
                          <div className="param-grid">
                            <label className="param-field">
                              a（佣金率）
                              <input
                                type="number"
                                step="0.01"
                                value={param?.a ?? ""}
                                placeholder={String(play.defaultA ?? "")}
                                onChange={(e) => setParam(play.playId, "a", e.target.value)}
                              />
                            </label>
                            <label className="param-field">
                              K（坑位费）
                              <input
                                type="number"
                                step="1000"
                                value={param?.k ?? ""}
                                placeholder={String(play.defaultK ?? "")}
                                onChange={(e) => setParam(play.playId, "k", e.target.value)}
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </section>

        <div className="data-note">
          测算口径：<b>r ＝ 1 − v′/p − F/(p×Q)</b>；等净利率曲线 <b>Q ＝ F ÷ [(1−r)p − v′]</b>。
          满赠类 Δv＝min(g×p₀÷T, g)；达播 Δv＝a×p₀、ΔF＝K；价格类玩法只作用 p。
        </div>
      </aside>

      {/* ============ 右侧：结果区 ============ */}
      <section className="board-main">
        <div className="kpi-grid">
          <div className="kpi-card brand">
            <div className="kpi-label">所选 SKU</div>
            <div className="kpi-value">
              {effectiveSkus.length}
              <small> 个</small>
            </div>
            <div className="kpi-hint">{effectiveSkus.map((s) => s.channel).join(" / ") || "—"}</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-label">已选玩法</div>
            <div className="kpi-value">
              {selectionPayload.length}
              <small> 项</small>
            </div>
            <div className="kpi-hint">{selectionPayload.length ? "所选渠道的玩法" : "未选择玩法（裸价）"}</div>
          </div>
          <div className="kpi-card amber">
            <div className="kpi-label">单件可变成本 v′{effectiveSkus.length > 1 ? "（首个 SKU）" : ""}</div>
            <div className="kpi-value">{primary && !primary.error ? primary.variable.toFixed(2) : "—"}</div>
            <div className="kpi-hint">{primary ? `${primary.skuName}` : "—"}</div>
          </div>
          <div className="kpi-card green">
            <div className="kpi-label">
              {mode === "A" ? "当前净利率 r" : "所需销量 Q需"}{effectiveSkus.length > 1 ? "（首个 SKU）" : ""}
            </div>
            <div className="kpi-value">
              {primary && !primary.error
                ? mode === "A"
                  ? primary.modeA
                    ? primary.modeA.rLabel
                    : "输入销量"
                  : primary.modeB
                    ? primary.modeB.qWhole
                    : "输入净利率"
                : "—"}
            </div>
            <div className="kpi-hint">
              {primary?.error
                ? "待调整组合"
                : mode === "A"
                  ? `Q＝${quantity || "—"} 件`
                  : `r＝${targetRatePct || "—"}%`}
            </div>
          </div>
        </div>

        {/* 场景切换 */}
        <div className="content-panel">
          <div className="panel-head">
            <div className="scene-tabs" role="tablist">
              <button
                type="button"
                className={`scene-tab ${mode === "A" ? "on" : ""}`}
                role="tab"
                aria-selected={mode === "A"}
                onClick={() => setMode("A")}
              >
                场景 A · 给销量求净利率
              </button>
              <button
                type="button"
                className={`scene-tab ${mode === "B" ? "on" : ""}`}
                role="tab"
                aria-selected={mode === "B"}
                onClick={() => setMode("B")}
              >
                场景 B · 给净利率求销量
              </button>
            </div>
            <div style={{ display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" }}>
              {mode === "A" ? (
                <div className="scene-input">
                  <span style={{ fontSize: 13, color: "var(--portal-muted)" }}>输入销量 Q</span>
                  <input
                    type="number"
                    min="1"
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                    aria-label="销量（件）"
                  />
                  <span className="unit">件</span>
                </div>
              ) : (
                <div className="scene-input">
                  <span style={{ fontSize: 13, color: "var(--portal-muted)" }}>目标净利率 r</span>
                  <input
                    type="number"
                    min="1"
                    max="99"
                    value={targetRatePct}
                    onChange={(e) => setTargetRatePct(e.target.value)}
                    aria-label="净利率（%）"
                  />
                  <span className="unit">%</span>
                </div>
              )}
              <button type="button" className="page-action primary" onClick={saveToHistory} disabled={saving || loading || !results.length}>
                记录本次测算
              </button>
              {error && <span role="alert" className="data-note amber">{error}</span>}
              {saveMsg && <span className="state-pill pass">{saveMsg}</span>}
              {loading && (
                <span className="loading-inline">
                  <span className="spin" />
                  测算中
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 每个 SKU 一张图卡 */}
        {results.map((r) => (
          <div key={r.skuId} className="content-panel chart-card">
            <div className="panel-head">
              <h3 className="panel-title">
                {r.skuName}
                <span className="state-pill" style={{ marginLeft: 8 }}>
                  {r.channel}
                </span>
              </h3>
              <span className="panel-sub">
                横轴：极限到手价 p；纵轴：达标销量 Q；曲线为五档等净利率
              </span>
            </div>
            <div className="panel-body">
              {r.error ? (
                <p className="data-note amber">{r.error}</p>
              ) : (
                <>
                  <MarginChart result={r} />
                  <div className="chart-legend">
                    {r.curves.map((c, i) => (
                      <span
                        className="legend-item"
                        key={c.label}
                        style={{ fontWeight: c.highlight || c.label === "40%" ? 650 : 400 }}
                      >
                        <span
                          className="swatch"
                          style={{
                            background: c.highlight ? "#26775f" : ["#a9cdd4", "#81b5bd", "#5096a0", "#337c8a", "#205766"][i % 5],
                          }}
                        />
                        r＝{c.label}
                      </span>
                    ))}
                    <span className="legend-item">
                      <span className="dot" style={{ background: "#a87927" }} />
                      p₀ 参考线
                    </span>
                    <span className="legend-item">
                      <span className="dot" style={{ background: "#26775f" }} />
                      当前场景结果点
                    </span>
                  </div>
                  <div className="chart-footnote">
                    <span className="ff">
                      v′ <b>{r.variable.toFixed(2)}</b>
                    </span>
                    <span className="ff">
                      F <b>{r.fixed.toLocaleString("en-US")}</b>
                    </span>
                    <span className="ff">
                      组合 p <b>{r.price.toFixed(1)}</b>
                    </span>
                    {r.modeA && (
                      <span className="ff">
                        Q <b>{r.modeA.q.toLocaleString("en-US")}</b> 件 → r <b>{r.modeA.rLabel}</b>
                      </span>
                    )}
                    {r.modeB && (
                      <span className="ff">
                        r <b>{r.modeB.rLabel}</b> → Q需 <b>{r.modeB.qWhole}</b>
                      </span>
                    )}
                  </div>
                  {r.warnings.length > 0 && (
                    <p className="data-note amber" style={{ marginTop: 10 }}>
                      {r.warnings.join("；")}
                    </p>
                  )}
                  <details style={{ marginTop: 12 }}>
                    <summary
                      style={{
                        cursor: "pointer",
                        fontSize: 12.5,
                        color: "var(--portal-brand)",
                        fontWeight: 600,
                      }}
                    >
                      公式推导 · 组合明细 · 组合价五档达标销量
                    </summary>
                    <div className="formula-card" style={{ marginTop: 10 }}>
                      {r.formulaLines.map((line, i) => (
                        <div key={i}>{line}</div>
                      ))}
                    </div>
                    {r.rows.length > 0 && (
                      <table className="data-table" style={{ marginTop: 10 }}>
                        <thead>
                          <tr>
                            <th>玩法</th>
                            <th>类型</th>
                            <th>Δv</th>
                            <th>ΔF</th>
                            <th>规则</th>
                          </tr>
                        </thead>
                        <tbody>
                          {r.rows.map((row) => (
                            <tr key={row.playId}>
                              <td>{row.name}</td>
                              <td>{row.playType}</td>
                              <td className="num">{row.deltaVar.toFixed(2)}</td>
                              <td className="num">{row.deltaFixed.toLocaleString("en-US")}</td>
                              <td>
                                {row.ruleText}
                                {row.priceRule ? `；${row.priceRule}` : ""}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                    <table className="data-table" style={{ marginTop: 10 }}>
                      <thead>
                        <tr>
                          <th>目标净利率</th>
                          <th>连续销量</th>
                          <th>最低整件</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.tierBaselines.map((t) => (
                          <tr key={t.rate}>
                            <td>{t.rate}</td>
                            <td className="num">{t.qCont === null ? "—" : t.qCont.toFixed(1)}</td>
                            <td className="num">{t.qWhole}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                </>
              )}
            </div>
          </div>
        ))}

        {/* 历史记录 */}
        <HistoryPanel skus={skus} tick={historyTick} />
      </section>
    </div>
  );
}
