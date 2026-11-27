export const dashboardTabs = [
  { id: "fit", label: "销量预测" },
  { id: "drivers", label: "销量与活动" },
  { id: "diagnostics", label: "结果可靠性" },
  { id: "data", label: "数据检查" },
] as const;

export type DashboardTab = (typeof dashboardTabs)[number]["id"];
