"use client";

import { ArrowRight, Boxes, ChartNoAxesCombined, Percent, Send } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMarginData } from "@/components/margin/data-context";
import SlideDeck, { type RecommendResponse } from "@/components/margin/chat/SlideDeck";
import type { RecommendMode } from "@/lib/margin/enumerate";

const questions = [
  { id: "margin", category: "目标净利率", title: "给定销量，哪些玩法能达到目标净利率？", detail: "按预计净利率从高到低比较玩法组合", icon: Percent, action: "测算净利率" },
  { id: "volume", category: "目标销量", title: "给定净利率，哪些玩法能在目标销量内达标？", detail: "计算各组合所需的最低销售件数", icon: Boxes, action: "反推所需销量" },
  { id: "simulation", category: "方案模拟", title: "红宝石精华 618，加深折扣能多赚多少？", detail: "比较两档折扣的增量销量与利润", icon: ChartNoAxesCombined, action: "对比促销方案" },
] as const;

type Topic = typeof questions[number]["id"];
type Turn = { id: number; topic: Topic; question: string };

function matchTopic(text: string): Topic | undefined {
  if (/模拟|折扣|促销|618|对比方案|增量利润/i.test(text)) return "simulation";
  if (/给定?净利率|所需销量|最低销量|目标销量|多少件|达到\s*[\d,.]+\s*件/.test(text)) return "volume";
  if (/净利率|利润率/.test(text)) return "margin";
  if (/销量|件数/.test(text)) return "volume";
}

export function DecisionAgent({ comparison }: { comparison: ReactNode }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [hint, setHint] = useState("");
  const latest = useRef<HTMLDivElement>(null);
  const sequence = useRef(0);

  useEffect(() => {
    if (turns.length) latest.current?.focus({ preventScroll: false });
  }, [turns.length]);

  function ask(topic: Topic, question: string) {
    const turn = { id: ++sequence.current, topic, question };
    setTurns((previous) => [turn, ...previous]);
    setHint("");
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const text = input.trim();
    const topic = matchTopic(text);
    if (!topic) {
      setHint("可询问目标净利率、所需销量，或对比 618 促销方案。");
      return;
    }
    ask(topic, text);
    setInput("");
  }

  return (
    <div className="margin-ui agent-workspace">
      <section aria-labelledby="prompt-heading">
        <h2 id="prompt-heading">推荐问题</h2>
        <div className="decision-cards">
          {questions.map(({ id, category, title, detail, icon: Icon, action }) => (
            <button key={id} className={`decision-card card-${id}`} onClick={() => ask(id, title)}>
              <span className="card-topic"><Icon size={19} aria-hidden />{category}</span>
              <strong>{title}</strong><span className="card-detail">{detail}</span>
              <span className="card-action">{action}<ArrowRight size={16} aria-hidden /></span>
            </button>
          ))}
        </div>
      </section>
      <form className="agent-input" onSubmit={submit}>
        <input aria-label="输入经营问题" placeholder="也可以直接输入净利率、销量或促销方案的问题…" value={input} maxLength={500} onChange={(e) => setInput(e.target.value)} />
        <button className="button primary" disabled={!input.trim()}><Send size={15} aria-hidden />提问</button>
      </form>
      {hint && <p className="inline-note warning" role="status">{hint}</p>}
      {turns.map((turn, i) => (
        <div className="agent-turn" key={turn.id} ref={i === 0 ? latest : null} tabIndex={-1} aria-label={turn.question}>
          <p className="asked-question">{turn.question}</p>
          {turn.topic === "simulation" ? comparison : <MarginQuestion mode={turn.topic} question={turn.question} />}
        </div>
      ))}
    </div>
  );
}

function MarginQuestion({ mode, question }: { mode: RecommendMode; question: string }) {
  const { skus, plays, imported } = useMarginData();
  const margin = mode === "margin";
  const [selection, setSelection] = useState("");
  const [quantity, setQuantity] = useState(() => question.match(/(\d+)\s*件/)?.[1] ?? (margin ? "3000" : "600"));
  const [rate, setRate] = useState(() => question.match(/(\d+(?:\.\d+)?)\s*[%％]/)?.[1] ?? (margin ? "20" : "30"));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<RecommendResponse | null>(null);
  const sku = skus.find((item) => item.id === selection)
    ?? skus.find((item) => question.replaceAll(" ", "").includes(item.name.replaceAll(" ", ""))) ?? skus[0];

  async function calculate(e: FormEvent) {
    e.preventDefault();
    setPending(true);
    setError("");
    try {
      const params = margin ? { quantity: Number(quantity), targetRate: Number(rate) / 100 }
        : { targetQuantity: Number(quantity), rate: Number(rate) / 100 };
      const res = await fetch("/api/margin/recommend", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode, sku, plays, ...params, save: true }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "测算失败");
      setResult(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "测算失败，请重试");
    } finally {
      setPending(false);
    }
  }

  if (result) return <SlideDeck data={result} />;
  return (
    <section className="panel">
      <div className="panel-header"><div><h2>{margin ? "测算目标净利率" : "反推达标销量"}</h2>
        <p>{imported ? "已导入 Excel" : "内置示例"} · 使用所选商品同渠道的玩法进行组合</p></div></div>
      {imported?.warnings.length ? <p className="comparison-summary">{imported.warnings.join(" ")}</p> : null}
      <form className="agent-params" onSubmit={calculate}>
        <label>商品<select value={sku.id} disabled={pending} onChange={(e) => setSelection(e.target.value)}>
          {skus.map((s) => <option key={s.id} value={s.id}>{s.name}（{s.channel}）</option>)}
        </select></label>
        <label>{margin ? "给定销量" : "目标销量"}（件）<input required type="number" min="1" step="1" value={quantity} disabled={pending} onChange={(e) => setQuantity(e.target.value)} /></label>
        <label>{margin ? "目标净利率" : "给定净利率"}（%）<input required type="number" step="any" value={rate} disabled={pending} onChange={(e) => setRate(e.target.value)} /></label>
        <button className="button primary" disabled={pending}>{pending ? "正在测算…" : "推荐玩法组合"}<ArrowRight size={15} aria-hidden /></button>
      </form>
      {error && <p className="agent-error" role="alert">{error}</p>}
    </section>
  );
}
