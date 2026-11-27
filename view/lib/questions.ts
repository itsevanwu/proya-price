export const questions = [
  { id: "fit", category: "拟合与回测", question: "拟合 R² 很高，为什么还要看回测？" },
  { id: "checks", category: "数据检查", question: "哪些数据检查项需要优先处理？" },
  { id: "activity", category: "活动增量", question: "哪个活动的增量利润最高？" },
  { id: "simulation", category: "反事实模拟", question: "加大优惠力度，利润会更高吗？" },
  { id: "diagnostics", category: "模型诊断", question: "最大 R-hat 代表什么？" },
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
