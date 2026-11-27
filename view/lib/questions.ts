export const questions = [
  { id: "fit", category: "销量预测", question: "过去销量对得上，后面的预测就准吗？" },
  { id: "checks", category: "数据检查", question: "哪些销售和成本记录要先补齐？" },
  { id: "activity", category: "活动利润", question: "哪场活动带来的额外利润最多？" },
  { id: "simulation", category: "促销预测", question: "多叠一张券，会多卖也多赚吗？" },
  { id: "diagnostics", category: "结果可靠性", question: "哪些经营分析结果要谨慎使用？" },
] as const;

export type Topic = (typeof questions)[number]["id"];
export type Answer = {
  topic: Topic | null;
  category: string;
  title: string;
  takeaway: string;
  metrics?: { label: string; value: string }[];
  points?: string[];
  source?: { label: string; href: string };
};

export function findQuestion(id: unknown) {
  return questions.find((question) => question.id === id);
}
