/* Render the static data-readiness dashboard from APP_DATA so the mock snapshot stays separate from page code. */
(function () {
  "use strict";

  const dashboard = window.APP_DATA && window.APP_DATA.dataDashboardDemo;
  if (!dashboard) throw new Error("Missing APP_DATA.dataDashboardDemo configuration.");

  const escapeHtml = value => String(value ?? "").replace(/[&<>\"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[character]);
  const byId = id => document.getElementById(id);

  byId("dataStats").innerHTML = dashboard.stats.map(stat => `
    <div class="data-stat">
      <div class="data-stat-label">${escapeHtml(stat.label)}</div>
      <div class="data-stat-value">${escapeHtml(stat.value)}</div>
      <div class="data-stat-note">${escapeHtml(stat.note)}</div>
    </div>`).join("");

  byId("dataFlow").innerHTML = dashboard.flow.map((stage, index) => `
    <li class="data-flow-stage">
      <span class="flow-order">${String(index + 1).padStart(2, "0")}</span>
      <span class="flow-title">${escapeHtml(stage.title === "执行与回流" ? "实时监控和反馈迭代" : stage.title)}</span>
      <span class="flow-detail">${escapeHtml(stage.detail)}</span>
      <span class="flow-state">${escapeHtml(stage.state)}</span>
    </li>`).join("");

  const datasetRows = byId("datasetRows");
  const datasetCount = byId("datasetCount");
  const filterButtons = [...document.querySelectorAll("[data-filter]")];

  function renderDatasets(filter) {
    const records = filter === "all"
      ? dashboard.datasets
      : dashboard.datasets.filter(dataset => dataset.status === filter);
    datasetRows.innerHTML = records.map(dataset => `
      <tr>
        <td>${escapeHtml(dataset.name)}<span class="table-caption">${escapeHtml(dataset.coverage)}</span></td>
        <td><span class="scope-copy">${escapeHtml(dataset.scope)}</span></td>
        <td><span class="source-status ${escapeHtml(dataset.status)}">${escapeHtml(dataset.statusLabel)}</span></td>
        <td><span class="source-meta">${escapeHtml(dataset.source)}</span></td>
        <td>${escapeHtml(dataset.cadence)}</td>
        <td>${escapeHtml(dataset.updatedAt)}</td>
      </tr>`).join("");
    datasetCount.textContent = `显示 ${records.length} / ${dashboard.datasets.length} 个数据域`;
    filterButtons.forEach(button => {
      button.setAttribute("aria-pressed", String(button.dataset.filter === filter));
    });
  }

  filterButtons.forEach(button => {
    button.addEventListener("click", () => renderDatasets(button.dataset.filter));
  });
  renderDatasets("all");

  byId("qualityMetrics").innerHTML = dashboard.qualityMetrics.map(metric => {
    const score = Math.max(0, Math.min(100, Number(metric.value) || 0));
    return `
      <div class="quality-metric">
        <div class="quality-metric-head"><span class="quality-metric-name">${escapeHtml(metric.label)}</span><span class="quality-metric-value">${score.toFixed(1)}%</span></div>
        <div class="quality-meter" role="meter" aria-label="${escapeHtml(metric.label)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${score.toFixed(1)}">
          <div class="quality-meter-fill" style="--score:${score}%"></div>
        </div>
        <span class="quality-metric-note">${escapeHtml(metric.note)}</span>
      </div>`;
  }).join("");

  byId("alertCount").textContent = `${dashboard.qualityAlerts.length} 项待处理`;
  byId("qualityAlerts").innerHTML = dashboard.qualityAlerts.map(alert => `
    <div class="quality-alert ${escapeHtml(alert.level)}">
      <span class="alert-mark" aria-hidden="true"></span>
      <div><div class="quality-alert-title">${escapeHtml(alert.title)}</div><div class="quality-alert-detail">${escapeHtml(alert.detail)}</div></div>
    </div>`).join("");

  byId("agentReadiness").innerHTML = dashboard.agents.map(agent => `
    <article class="agent-card">
      <span class="agent-card-top"><span class="agent-name">${escapeHtml(agent.key === "execution" ? "实时监控和反馈迭代" : agent.name)}</span><span class="agent-status ${escapeHtml(agent.tone)}">${escapeHtml(agent.status)}</span></span>
      <p class="agent-ready-copy">${escapeHtml(agent.ready)}</p>
      <p class="agent-gap-copy"><strong>数据缺口：</strong>${escapeHtml(agent.missing)}</p>
    </article>`).join("");
})();
