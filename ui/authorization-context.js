/* Read-only authorization summaries on planning and execution pages. */
(function () {
  "use strict";
  const STORE = window.AuthorizationStore;
  if (!STORE) return;
  const money = value => "¥" + Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 0 });
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
  function refresh() {
    const activityId = window.ScenarioNavigation?.get().activityId || window.APP_DATA?.meta.currentActivityId;
    const record = STORE.load(activityId);
    const execution = document.getElementById("executionAuthorizationSummary");
    const budget = document.getElementById("budgetAuthorizationSummary");
    const link = window.ScenarioNavigation?.href("authorization.html") || "authorization.html";
    const stateNote = record && ({
      draft: "尚未提交范围授权，不能启动或调配。",
      pending: "范围授权待经营者批准，不能启动或调配。",
      authorized: "范围已获批准，具体启动方案仍待审批。",
      start_pending: "具体启动方案待经营者批准，尚不能调配。",
      running: (record.feedback?.totalSpent || 0) > 0
        ? "已有实际投放，新的调配须先核验各渠道已用金额与剩余额度。"
        : "同价、同玩法且预计增利的范围内调配可推进；改变范围须重新审批。",
      review_required: "新增调整尚未获批，原批准方案保留；等待经营者复核。",
      stopped: "新增动作已暂停；恢复原方案须重新审批启动。",
      revoked: "授权已撤销，新的动作须重新完成范围授权与启动审批。"
    }[record.status] || "当前授权状态待核验。");
    if (execution) {
      execution.innerHTML = record
        ? `<strong>${escapeHtml(STORE.statusLabel(record.status))} · V${record.version}</strong>
          <p>追加预算上限 ${money(record.policy.maxBudget)} · ${escapeHtml(record.policy.startDate)} 至 ${escapeHtml(record.policy.endDate)} · 最大可承受增量亏损 ${money(record.policy.maxLoss)}。</p>
          <p>${record.policy.endDate < STORE.today() ? "授权期限已结束，新的执行动作须重新授权。" : record.policy.startDate > STORE.today() ? "尚未进入授权执行期，当前不能启动或调配。" : stateNote}</p>
          <a class="page-action" href="${escapeHtml(link)}">查看授权包与审批记录 ↗</a>`
        : `<strong>当前组合尚未取得经营授权</strong><p>先确认预算与执行范围，再审批具体启动方案。</p><a class="page-action" href="${escapeHtml(link)}">进入经营授权 ↗</a>`;
    }
    if (budget) {
      budget.hidden = !record;
      if (record) {
        const draft = STORE.draft(activityId);
        const changed = draft && (JSON.stringify(draft.allocations) !== JSON.stringify(record.allocations)
          || JSON.stringify(draft.portfolio) !== JSON.stringify(record.portfolio)
          || draft.budget !== record.policy.maxBudget);
        budget.innerHTML = `已保存授权包 V${record.version}：${escapeHtml(STORE.statusLabel(record.status))}。${changed
          ? "当前预算建议与授权包不同；进入经营授权后载入新方案，再重新审批。"
          : "预算测算与执行授权分别保留，启动方案须单独批准。"} <a href="${escapeHtml(link)}">查看授权 ↗</a>`;
      }
    }
  }
  window.AuthorizationContext = { refresh };
  refresh();
  window.addEventListener?.("storage", refresh);
  window.addEventListener?.("pageshow", refresh);
})();
