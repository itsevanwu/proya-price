"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SkuInputs } from "@/lib/margin/params";
import type { HistoryRecord } from "@/lib/margin/history";

export default function HistoryPanel({
  skus,
  tick,
}: {
  skus: SkuInputs[];
  tick: number;
}) {
  const [records, setRecords] = useState<HistoryRecord[]>([]);
  const [filterSku, setFilterSku] = useState("");
  const [filterMode, setFilterMode] = useState("");
  const [keyword, setKeyword] = useState("");
  const [loading, setLoading] = useState(false);

  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      if (filterSku) params.set("sku", filterSku);
      if (filterMode) params.set("mode", filterMode);
      if (keyword) params.set("q", keyword);
      const res = await fetch(`/api/margin/history?${params.toString()}`, { signal: controller.signal });
      const data = await res.json();
      if (!res.ok) throw new Error();
      if (!controller.signal.aborted) setRecords(data.records);
    } catch {
      if (!controller.signal.aborted) setError("历史记录读取失败，请刷新重试。");
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [filterSku, filterMode, keyword]);

  useEffect(() => {
    const t = setTimeout(load, 200);
    return () => { clearTimeout(t); request.current?.abort(); };
  }, [load, tick]);

  const remove = async (id?: string) => {
    if (!id && !window.confirm("确定清空全部历史记录？")) return;
    try {
      const res = await fetch("/api/margin/history" + (id ? "?id=" + encodeURIComponent(id) : ""), { method: "DELETE" });
      if (!res.ok) throw new Error();
      await load();
    } catch {
      setError("删除未完成，请刷新后重试。");
    }
  };

  const fmtTime = (iso: string) => {
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  const modeLabel = (m: HistoryRecord["mode"]) =>
    m === "A" ? "给销量求 r" : m === "B" ? "给 r 求销量" : m === "margin" ? "推荐（按净利率）" : "推荐（按销量）";

  return (
    <div className="content-panel">
      <div className="panel-head">
        <h2 className="panel-title">
          <span className="step-no">03</span>历史测算记录
        </h2>
        <div className="history-toolbar">
          <select value={filterSku} onChange={(e) => setFilterSku(e.target.value)} aria-label="按 SKU 筛选">
            <option value="">全部 SKU</option>
            {skus.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
          <select value={filterMode} onChange={(e) => setFilterMode(e.target.value)} aria-label="按模式筛选">
            <option value="">全部场景</option>
            <option value="A">给销量求 r</option>
            <option value="B">给 r 求销量</option>
            <option value="margin">推荐（按净利率）</option>
            <option value="volume">推荐（按销量）</option>
          </select>
          <input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索玩法 / SKU…"
            aria-label="关键词搜索"
          />
          <button type="button" className="page-action" onClick={load}>
            刷新
          </button>
          {records.length > 0 && (
            <button type="button" className="page-action danger" onClick={() => remove()}>
              清空
            </button>
          )}
          {loading && (
            <span className="loading-inline">
              <span className="spin" />
            </span>
          )}
        </div>
      </div>
      <div className="panel-body">
        {error && <p className="data-note amber" role="alert">{error}</p>}
        {records.length === 0 ? (
          <p className="history-empty">暂无匹配记录。看板保存的测算和决策 Agent 生成的玩法推荐会显示在这里。</p>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>时间</th>
                  <th>SKU / 渠道</th>
                  <th>玩法组合</th>
                  <th>F</th>
                  <th>v′</th>
                  <th>p</th>
                  <th>输入</th>
                  <th>输出</th>
                  <th>来源</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {records.map((r) => (
                  <tr key={r.id}>
                    <td className="num">{fmtTime(r.ts)}</td>
                    <td>
                      {r.skuName}
                      <span className="state-pill" style={{ marginLeft: 6 }}>
                        {r.channel}
                      </span>
                    </td>
                    <td>
                      {r.comboLabel}
                      {r.note && (
                        <div style={{ color: "#9aa0b0", fontSize: 11.5, marginTop: 2 }}>{r.note}</div>
                      )}
                    </td>
                    <td className="num">{r.fixed.toLocaleString("en-US")}</td>
                    <td className="num">{r.variable.toFixed(2)}</td>
                    <td className="num">{r.price.toFixed(1)}</td>
                    <td>{r.inputLabel}</td>
                    <td>{r.outputLabel}</td>
                    <td>
                      <span className={`state-pill ${r.source === "chat" ? "info" : ""}`}>
                        {modeLabel(r.mode)}
                      </span>
                    </td>
                    <td>
                      <button type="button" className="page-action danger" onClick={() => remove(r.id)}>
                        删除
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
