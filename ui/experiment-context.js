(function () {
  "use strict";
  const S = window.ExperimentStore;
  if (!S) return;
  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  function refresh() {
    const url = new URL(window.location.href);
    const id = url.searchParams.get("experiment") || url.searchParams.get("experimentEvidence");
    const record = id && S.summary(id);
    const execution = document.getElementById("executionExperimentSummary");
    const budget = document.getElementById("budgetExperimentSummary");
    for (const mount of [execution, budget].filter(Boolean)) {
      mount.hidden = !record;
      if (!record) continue;
      const d = record.design;
      const target = new URL(window.ScenarioNavigation?.href("ab-test-lab.html") || "ab-test-lab.html", window.location.href);
      target.searchParams.set("experiment", record.id);
      const href = target.pathname.split("/").pop() + target.search;
      const text = mount === execution
        ? `实验 V${record.version}：${S.statusLabel(record.status)}。A/B 规则保持锁定；本页销量预测不会修改实验分组或替代实验回流结论。`
        : `实验 B 方案价格 ¥${d.variants.B.price}、单位变动成本 ¥${d.variants.B.unitVariableCost}；推广申请${record.rollout?.status === "approved" ? "已批准" : "尚未批准"}。本页保留现有活动预算口径，B 方案的推广预算需按新价格、玩法和范围另行测算。`;
      mount.innerHTML = `<strong>${esc(d.name)}</strong><p>${esc(text)}</p><a href="${esc(href)}">查看实验设计与回流分析 ↗</a>`;
    }
  }
  window.addEventListener?.("pageshow", refresh);
  window.addEventListener?.("storage", refresh);
  refresh();
})();
