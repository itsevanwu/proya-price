import type { Metadata } from "next";
import { Chat } from "@/components/chat";
import { respond } from "@/lib/assistant";
import { findQuestion } from "@/lib/questions";

export const metadata: Metadata = { title: "模型问答" };

export default async function AssistantPage({ searchParams }: { searchParams: Promise<{ question?: string | string[] }> }) {
  const { question: id } = await searchParams;
  const question = findQuestion(id);
  const initial = question ? { question: question.question, answer: respond(question.question, question.id) } : undefined;
  return <Chat key={question?.id ?? "new-chat"} initial={initial} />;
}
