"use client";

import { ArrowUp, ChartNoAxesCombined, ChevronRight, Lightbulb, LoaderCircle, SquarePen } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMarginData } from "@/components/margin/data-context";
import SlideDeck, { type RecommendResponse } from "@/components/margin/chat/SlideDeck";
import { nextAgentStep, suggestedQuestions, type MarginDraft } from "@/lib/agent-conversation";

type Reply =
  | { kind: "text"; text: string; skuOptions?: { id: string; label: string }[] }
  | { kind: "simulation" }
  | { kind: "pending" }
  | { kind: "error" }
  | { kind: "result"; result: RecommendResponse; source: string; warnings: string[] };
type Turn = { id: number; question: string; reply: Reply };
type SuggestedTopic = typeof suggestedQuestions[number]["topic"];

function AgentMark() {
  return <span className="chat-mark" aria-hidden><ChartNoAxesCombined size={20} strokeWidth={1.8} /></span>;
}

function MarginAnswer({ reply }: { reply: Extract<Reply, { kind: "result" }> }) {
  const { scenario: s, combos, truncated } = reply.result;
  const passing = combos.filter((combo) => combo.pass);
  const best = passing[0];
  const conditions = s.mode === "margin"
    ? `销量 ${s.quantity?.toLocaleString("zh-CN")} 件、目标净利率 ${s.targetRateLabel}`
    : `净利率 ${s.targetRateLabel}、目标销量 ${s.targetQuantity?.toLocaleString("zh-CN")} 件`;
  return (
    <>
      <p>按<strong>{s.skuName}（{s.channel}）</strong>、{conditions}测算，{combos.length} 个已测组合中有 <strong>{passing.length} 个达标</strong>。</p>
      {best ? <p>{s.mode === "margin" ? "预计净利率最高" : "所需销量最低"}的组合是<strong>{best.label}</strong>，{best.valueLabel}。</p>
        : <p>可以调整销量或目标净利率，再比较一次。</p>}
      {truncated && <p>枚举已达到数量上限，以上结论仅覆盖已测组合。</p>}
      {reply.warnings.map((warning, i) => <p key={i}>{warning}</p>)}
      <details className="chat-details">
        <summary><ChevronRight size={15} aria-hidden />查看组合与测算依据<span>{reply.source}</span></summary>
        <SlideDeck data={reply.result} />
      </details>
    </>
  );
}

export function DecisionAgent({ comparison }: { comparison: ReactNode }) {
  const { skus, plays, imported } = useMarginData();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<MarginDraft>();
  const sequence = useRef(0);
  const inFlight = useRef(false);
  const composer = useRef<HTMLTextAreaElement>(null);
  const suggestions = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const latest = useRef<HTMLElement>(null);
  const last = turns.at(-1);
  const busy = last?.reply.kind === "pending";

  useEffect(() => {
    latest.current?.scrollIntoView({ block: "start", behavior: "instant" });
  }, [last?.id]);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event: Event) => {
      if (!suggestions.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setOpen(false); toggle.current?.focus(); }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  async function ask(message: string, suggestion?: SuggestedTopic, selectedSkuId?: string, retry = false) {
    const question = message.trim();
    if (!question || inFlight.current) return;
    const step = nextAgentStep(question, skus, draft, suggestion, selectedSkuId);
    const id = retry && last ? last.id : ++sequence.current;

    function show(reply: Reply) {
      setTurns((prev) => prev.at(-1)?.id === id
        ? [...prev.slice(0, -1), { id, question, reply }]
        : [...prev, { id, question, reply }]);
    }
    setOpen(false);
    setInput("");
    composer.current?.focus({ preventScroll: true });
    if (step.kind === "text") { show(step); return; }
    if (step.kind === "simulation") {
      setDraft(undefined);
      show(step);
      return;
    }
    setDraft(step.draft);
    if (step.kind === "clarify") {
      show({ kind: "text", text: step.text, skuOptions: step.skuOptions?.map((sku) => ({ id: sku.id, label: `${sku.name}（${sku.channel}）` })) });
      return;
    }
    inFlight.current = true;
    show({ kind: "pending" });
    const { mode, quantity, rate } = step.draft;
    const params = mode === "margin" ? { quantity, targetRate: rate / 100 } : { targetQuantity: quantity, rate: rate / 100 };
    try {
      const res = await fetch("/api/margin/recommend", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode, sku: step.sku, plays, ...params, save: true }),
      });
      if (!res.ok) throw new Error("计算失败");
      show({ kind: "result", result: await res.json(), source: imported ? "已导入 Excel" : "内置示例", warnings: imported?.warnings ?? [] });
    } catch {
      show({ kind: "error" });
    } finally {
      inFlight.current = false;
    }
  }

  function send(event: FormEvent) {
    event.preventDefault();
    void ask(input);
  }

  function startChat() {
    if (inFlight.current) return;
    setTurns([]); setDraft(undefined); setInput(""); setOpen(false);
    composer.current?.focus({ preventScroll: true });
  }

  return (
    <div className={`margin-ui agent-chat ${last ? "has-messages" : "is-empty"}`}>
      {last ? (
        <>
          <header className="chat-toolbar">
            <span><AgentMark />决策 Agent</span>
            <button type="button" onClick={startChat} disabled={busy}><SquarePen size={15} aria-hidden />新对话</button>
          </header>
          <div className="chat-log" role="log" aria-label="经营决策对话" aria-live="polite" aria-relevant="additions text">
            {turns.map(({ id, question, reply }) => (
              <article className="chat-exchange" key={id} ref={id === last.id ? latest : undefined}>
                <div className="chat-question" aria-label="你的问题">{question}</div>
                <div className="chat-answer" aria-label="决策 Agent 回复">
                  <AgentMark />
                  <div className="chat-prose">
                    {reply.kind === "simulation" && comparison}
                    {reply.kind === "pending" && <p className="chat-pending"><LoaderCircle size={15} aria-hidden />正在比较玩法组合…</p>}
                    {reply.kind === "error" && <p>这次测算未完成。{id === last.id && <button className="chat-retry" onClick={() => void ask(question, undefined, undefined, true)}>重新测算</button>}</p>}
                    {reply.kind === "result" && <MarginAnswer reply={reply} />}
                    {reply.kind === "text" && <>
                      <p>{reply.text}</p>
                      {reply.skuOptions && id === last.id && <select aria-label="选择商品与渠道" value="" onChange={(e) => {
                        const item = reply.skuOptions?.find((sku) => sku.id === e.target.value);
                        if (item) void ask(item.label, undefined, item.id);
                      }}>
                        <option value="" disabled>选择商品与渠道</option>
                        {reply.skuOptions.map((sku) => <option key={sku.id} value={sku.id}>{sku.label}</option>)}
                      </select>}
                    </>}
                  </div>
                </div>
              </article>
            ))}
          </div>
        </>
      ) : (
        <div className="chat-welcome" data-enter>
          <AgentMark /><h2>今天想测算什么？</h2>
        </div>
      )}
      <form className="chat-composer" onSubmit={send}>
        <textarea ref={composer} aria-label="输入经营问题" rows={2} maxLength={1500}
          placeholder={last ? "回复决策 Agent…" : "问问商品净利率、目标销量，或促销方案…"}
          value={input} onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.nativeEvent.keyCode !== 229) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }} />
        <div className="chat-actions">
          <div className="chat-suggestions" ref={suggestions}>
            <button ref={toggle} type="button" className="suggestion-trigger" aria-expanded={open}
              aria-controls={open ? "agent-suggestions" : undefined} disabled={busy} onClick={() => setOpen(!open)}>
              <Lightbulb size={15} aria-hidden />推荐问题
            </button>
            {open && <div className="suggestion-popover" id="agent-suggestions" role="group" aria-label="推荐问题">
              {suggestedQuestions.map((q) => <button key={q.topic} type="button" onClick={() => void ask(q.text, q.topic)}>
                <span>{q.text}</span><ChevronRight size={14} aria-hidden />
              </button>)}
            </div>}
          </div>
          <button className="chat-send" type="submit" aria-label="发送消息" disabled={busy || !input.trim()}><ArrowUp size={19} strokeWidth={2.3} aria-hidden /></button>
        </div>
      </form>
    </div>
  );
}
