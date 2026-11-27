export const dashboardTabs = [
  { id: "fit", label: "拟合与回测" },
  { id: "drivers", label: "销量与活动" },
  { id: "diagnostics", label: "模型诊断" },
  { id: "data", label: "数据检查" },
] as const;

export type DashboardTab = (typeof dashboardTabs)[number]["id"];
