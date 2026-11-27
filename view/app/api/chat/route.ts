import { respond } from "@/lib/assistant";
import { findQuestion } from "@/lib/questions";

export async function POST(request: Request) {
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return Response.json({ error: "请输入一个经营问题。" }, { status: 400 });
  const { message, questionId, previousTopic } = body as Record<string, unknown>;
  const question = findQuestion(questionId);
  if (typeof message !== "string" || !message.trim() || message.trim().length > 300 || (questionId != null && !question)) {
    return Response.json({ error: "请输入 1 至 300 个字符的问题，或选择推荐问题。" }, { status: 400 });
  }
  return Response.json(respond(message.trim(), question?.id, findQuestion(previousTopic)?.id));
}
