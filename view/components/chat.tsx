"use client";

import { ArrowRight, ArrowUp, ChartNoAxesCombined, Database, MessageCircle, Plus, Presentation, SlidersHorizontal, Sparkles, TrendingUp, Waypoints } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { questions, type Answer, type Topic } from "@/lib/questions";

const topicIcons = { fit: ChartNoAxesCombined, checks: Database, activity: TrendingUp, simulation: SlidersHorizontal, diagnostics: Waypoints };

type Turn = { question: string; answer?: Answer; error?: string };

function AnswerCard({ answer }: { answer: Answer }) {
  return (
    <article className="answer-card">
      <div className="answer-summary">
        <p><Presentation size={15} aria-hidden />{answer.category}</p>
        <h3>{answer.title}</h3>
        <div>{answer.takeaway}</div>
      </div>
      {answer.topic && (
        <div className="answer-detail">
          {answer.metrics && <div className="answer-metrics">{answer.metrics.map((metric) => <div key={metric.label}><span>{metric.label}</span><strong className={metric.value.startsWith("−") ? "negative" : undefined}>{metric.value}</strong></div>)}</div>}
          {answer.points && <ul>{answer.points.map((point) => <li key={point}>{point}</li>)}</ul>}
          {answer.source && <Link className="text-link" href={answer.source.href}>{answer.source.label}<ArrowRight size={15} aria-hidden /></Link>}
        </div>
      )}
    </article>
  );
}

export function Chat({ initial }: { initial?: Turn }) {
  const [turns, setTurns] = useState<Turn[]>(initial ? [initial] : []);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const chatPanel = useRef<HTMLElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const element = transcript.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [turns]);

  async function ask(message: string, questionId?: Topic) {
    const question = message.trim();
    if (!question || pending) return;
    const previousTopic = [...turns].reverse().find((turn) => turn.answer?.topic)?.answer?.topic;
    const history: Turn[] = [...turns, { question }];
    setTurns(history);
    setPending(true);
    setDraft("");
    if (questionId && window.matchMedia("(max-width: 600px)").matches) {
      chatPanel.current?.scrollIntoView({ block: "start" });
    }
    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: question, questionId, previousTopic }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error ?? "暂时无法生成回答，请重新提问。");
      }
      const answer = await response.json() as Answer;
      setTurns([...history.slice(0, -1), { question, answer }]);
    } catch (problem) {
      setTurns([...history.slice(0, -1), { question, error: problem instanceof Error ? problem.message : "暂时无法生成回答，请重新提问。" }]);
    } finally {
      setPending(false);
    }
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void ask(draft);
  }

  return (
    <>
      <header className="page-heading" data-enter>
        <div>
          <p className="section-kicker">销售与促销解读</p>
          <h1>经营问答</h1>
          <p className="page-subtitle">了解销量、促销利润和数据缺口，或点击推荐问题查看简报。</p>
        </div>
      </header>
      <div className="chat-grid">
        <aside className="panel prompt-panel" aria-labelledby="prompt-title">
          <div className="panel-header"><div><h2 id="prompt-title">推荐问题</h2><p>点击问题，查看结论和依据。</p></div></div>
          <div className="prompt-list">
            {questions.map((item) => {
              const Icon = topicIcons[item.id];
              return (
                <button key={item.id} type="button" disabled={pending} onClick={() => void ask(item.question, item.id)}>
                  <span className="prompt-icon"><Icon size={16} aria-hidden /></span>
                  <span><small>{item.category}</small><b>{item.question}</b></span>
                  <ArrowRight size={14} className="prompt-arrow" aria-hidden />
                </button>
              );
            })}
          </div>
        </aside>
        <section className="panel chat-panel" aria-labelledby="chat-title" ref={chatPanel}>
          <div className="panel-header">
            <div className="assistant-id"><span className="assistant-logo"><Sparkles size={19} aria-hidden /></span><div><h2 id="chat-title">经营助手</h2><p>销售与活动 · 演示数据</p></div></div>
            <button type="button" className="button quiet" disabled={pending || (turns.length === 0 && !draft)} onClick={() => { setTurns([]); setDraft(""); input.current?.focus(); }}><Plus size={16} aria-hidden />新对话</button>
          </div>
          <div className="transcript" ref={transcript} role="log" aria-label="经营问答记录" tabIndex={0}>
            {turns.length === 0 && (
              <div className="chat-empty">
                <span><MessageCircle size={27} aria-hidden /></span>
                <h3>想了解哪项销售或促销结果？</h3>
                <p>看看预测准不准、哪场活动更赚钱，或多给券会发生什么。</p>
                <button className="button quiet" type="button" onClick={() => void ask(questions[0].question, "fit")}>查看销量预测准不准 <ArrowRight size={15} aria-hidden /></button>
              </div>
            )}
            {turns.map((turn, index) => (
              <div className="chat-turn" key={index}>
                <p className="user-message">{turn.question}</p>
                {turn.answer && <AnswerCard answer={turn.answer} />}
                {turn.error && <p className="inline-note warning" role="alert">{turn.error}</p>}
                {!turn.answer && !turn.error && <p className="loading-message">正在整理答案…</p>}
              </div>
            ))}
          </div>
          <div className="composer">
            <form onSubmit={send}>
              <input ref={input} aria-label="输入经营问题" placeholder="例如，哪场活动比平时多赚得最多？" value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={300} />
              <button className="button primary send-button" type="submit" aria-label="发送问题" disabled={!draft.trim() || pending}><ArrowUp size={19} aria-hidden /></button>
            </form>
            <small>回答依据为工作台里的演示数据。</small>
          </div>
        </section>
      </div>
    </>
  );
}
