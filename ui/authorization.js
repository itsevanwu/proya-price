/* Operating delegation: approve an envelope, then approve the initial plan. */
(function () {
  "use strict";
  if (new URL(window.location.href).searchParams.get("kind") === "experiment") return;
  const MODEL = window.AuthorizationModel;
  const BUDGET = window.BudgetAllocationModel;
  const STORE = window.AuthorizationStore;
  const NAV = window.ScenarioNavigation;
  if (!MODEL || !BUDGET || !STORE) throw new Error("经营授权模块未完整加载。");
  const $ = id => document.getElementById(id);
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
  const money = value => "¥" + Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 0 });
  const decimal = value => Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 1 });
  const copy = value => JSON.parse(JSON.stringify(value));
  const activityId = NAV?.get().activityId || window.APP_DATA.meta.currentActivityId;
  let pkg;
  let dirty = false;
  let adjustment = {};
  let prices = {};
  let message = "";
  const actionLabels = {
    draft: ["确认本轮交给 Agent 的范围", "提交后，经营者先批准范围，再审批具体启动方案。"],
    pending: ["待经营者批准授权范围", "本次批准额度、渠道、期限与风险边界；启动仍需单独审批。"],
    authorized: ["授权范围已批准", "核对左侧渠道预算与预计利润，提交具体启动方案。"],
    start_pending: ["待经营者批准启动方案", "批准对象为当前版本、当前渠道预算与固定价格玩法。"],
    running: ["启动方案已批准", "Agent 可在边界内提议预计增利的预算调配；变更范围重新审批。"],
    review_required: ["新增动作待复核", "待审调整尚未应用，原批准方案保留。改变价格或玩法须先回财务与市场重测。"],
    stopped: ["已暂停新增动作", "未撤销原批准方案。边界恢复后，须重新提交启动方案。"],
    revoked: ["授权已撤销", "新的动作须重新完成范围授权与启动审批。"]
  };

  function endDate(start) {
    return new Date(Date.parse(start + "T00:00:00Z") + 27 * 86400000).toISOString().slice(0, 10);
  }
  function createFromDraft(prior = null) {
    let draft = STORE.draft(activityId);
    if (!draft) {
      const portfolio = BUDGET.createPortfolio({ activityId, asOf: 3 });
      const budget = 20000;
      draft = { portfolio, allocations: BUDGET.optimize({ portfolio, budget }).allocations, budget };
    }
    const start = prior?.policy.startDate || STORE.today();
    const next = MODEL.createPackage({ ...draft, startDate: start, endDate: endDate(start) });
    if (prior) {
      next.version = prior.version + 1;
      next.audit = copy(prior.audit);
      next.receipts = copy(prior.receipts || []);
      next.history = [...copy(prior.history || []), ...(prior.approval ? [copy(prior.approval)] : [])];
      if (prior.feedback) next.feedback = copy(prior.feedback);
    }
    next.audit.push({
      id: next.audit.length + 1, action: "loadBudget", version: next.version,
      date: STORE.today(), note: prior
        ? "已载入最新预算为新版本草案，原批准不适用于本版本；累计实际支出保留。"
        : "已载入当前活动的四周预算方案，等待范围授权。"
    });
    return next;
  }
  function numberInput(element, label) {
    if (!element || element.value.trim() === "" || !Number.isFinite(Number(element.value))) {
      throw new Error(label + "请输入有效数字。");
    }
    return Number(element.value);
  }
  function policyFromInputs() {
    const channels = copy(pkg.policy.channels);
    $("authPolicyRows").querySelectorAll("[data-policy-field]").forEach(input => {
      const rule = channels.find(row => row.id === input.dataset.channel);
      rule[input.dataset.policyField] = input.dataset.policyField === "enabled"
        ? input.checked : numberInput(input, "渠道授权条件");
    });
    return {
      startDate: $("authStartDate").value, endDate: $("authEndDate").value,
      maxBudget: numberInput($("authMaxBudget"), "追加预算上限"),
      maxLoss: numberInput($("authMaxLoss"), "增量亏损上限"), channels
    };
  }
  function storageNote() {
    $("authStorageNotice").textContent = STORE.available()
      ? "审批记录保留在本浏览器。经营者按钮用于确认当前展示的方案。"
      : "浏览器未提供本地保存能力；本次记录仅在当前页面保留，跨页无法同步。";
  }
  function save() { STORE.save(pkg); storageNote(); }
  function error(error) {
    $("authError").textContent = error.message || "请检查方案与授权条件。";
    $("authError").hidden = false;
  }
  function perform(callback) {
    try {
      callback();
      $("authError").hidden = true;
    } catch (caught) { error(caught); }
  }
  function ensureFresh() {
    const latest = STORE.load(activityId);
    if (latest && JSON.stringify(latest) !== JSON.stringify(pkg)) {
      pkg = latest;
      message = "已载入其他页面更新的授权记录。";
      render();
      throw new Error("授权记录已更新，请核对当前版本后重新操作。");
    }
  }
  function run(action, payload = {}) {
    ensureFresh();
    if (dirty && !["stop", "revoke", "reject"].includes(action)) {
      throw new Error("授权条件尚未保存，请先保存新版本，再提交审批。");
    }
    pkg = MODEL.transition(pkg, action, payload, STORE.today());
    message = pkg.audit.at(-1)?.note || "";
    save();
    render();
  }

  function renderPolicy() {
    $("authStartDate").value = pkg.policy.startDate;
    $("authEndDate").value = pkg.policy.endDate;
    $("authMaxBudget").value = String(pkg.policy.maxBudget);
    $("authMaxLoss").value = String(pkg.policy.maxLoss);
    $("authPolicyRows").innerHTML = pkg.policy.channels.map(rule => {
      const channel = pkg.portfolio.candidates.find(row => row.id === rule.id);
      const input = (field, value, step, min = 0) => `<input class="auth-input" type="number" min="${min}" step="${step}" value="${value}" data-policy-field="${field}" data-channel="${escapeHtml(rule.id)}" aria-label="${escapeHtml(channel.channel)}${{ maxSpend: "投放上限", priceFloor: "成交价下限", maxAdditionalUnits: "新增可售量上限" }[field]}">`;
      return `<tr><td><input type="checkbox" data-policy-field="enabled" data-channel="${escapeHtml(rule.id)}"${rule.enabled ? " checked" : ""} aria-label="授权${escapeHtml(channel.channel)}"></td><th scope="row">${escapeHtml(channel.channel)}</th>
        <td>${input("maxSpend", rule.maxSpend, 100)}</td><td>${input("priceFloor", rule.priceFloor, .01, .01)}</td><td>${input("maxAdditionalUnits", rule.maxAdditionalUnits, 1)}</td></tr>`;
    }).join("");
  }
  function renderButtons() {
    const states = {
      authSubmit: ["draft", "revoked", "stopped"], authApprove: ["pending"],
      authRequestStart: ["authorized", "stopped"], authApproveStart: ["start_pending"],
      authReject: ["pending", "start_pending", "review_required"],
      authRevoke: ["authorized", "start_pending", "running", "review_required", "stopped"],
      authStop: ["running", "review_required", "start_pending"]
    };
    Object.entries(states).forEach(([id, values]) => {
      const button = $(id);
      button.hidden = !values.includes(pkg.status)
        || (["authRequestStart", "authRevoke"].includes(id) && !pkg.approval)
        || (id === "authSubmit" && pkg.status === "stopped" && Boolean(pkg.approval));
      button.disabled = dirty && !["authStop", "authRevoke", "authReject"].includes(id);
    });
    $("authSavePolicy").disabled = !dirty;
    $("authCheckAdjustment").disabled = pkg.status !== "running" || dirty;
    $("authSuggestAdjustment").disabled = pkg.status !== "running" || dirty || (pkg.feedback?.totalSpent || 0) > 0;
    $("authSaveFeedback").disabled = !["running", "review_required", "stopped"].includes(pkg.status) || dirty;
  }
  function renderAdjustments() {
    adjustment = { ...pkg.allocations };
    prices = Object.fromEntries(pkg.portfolio.candidates.map(row => [row.id, row.price]));
    $("authAdjustmentRows").innerHTML = pkg.portfolio.candidates.map(row => `<tr>
      <th scope="row">${escapeHtml(row.channel)}</th><td>${money(pkg.allocations[row.id] || 0)}</td>
      <td><input class="auth-input" type="number" min="0" max="100000" step="100" value="${pkg.allocations[row.id] || 0}" data-adjust-field="spend" data-channel="${escapeHtml(row.id)}" aria-label="${escapeHtml(row.channel)}调整后预算"></td>
      <td><input class="auth-input" type="number" min="0.01" step="0.01" value="${row.price}" data-adjust-field="price" data-channel="${escapeHtml(row.id)}" aria-label="${escapeHtml(row.channel)}提议成交价"></td></tr>`).join("");
  }
  function render() {
    dirty = false;
    const checked = MODEL.check(pkg);
    const evaluated = checked.evaluation;
    const [title, note] = actionLabels[pkg.status];
    $("authStatus").textContent = STORE.statusLabel(pkg.status);
    $("authStatus").className = "auth-status " + (["stopped", "revoked", "review_required"].includes(pkg.status)
      ? "is-paused" : pkg.status === "running" ? "is-approved" : "");
    $("authBudgetKpi").textContent = money(pkg.policy.maxBudget);
    $("authExpiryKpi").textContent = pkg.policy.endDate;
    $("authLossKpi").textContent = money(pkg.policy.maxLoss);
    $("authVersion").textContent = "授权包 V" + pkg.version;
    $("authDecisionTitle").textContent = title;
    $("authDecisionNote").textContent = pkg.status === "running" && (pkg.feedback?.totalSpent || 0) > 0
      ? "启动方案已批准。已有实际投放，新的调配须先核验各渠道已用金额与剩余额度。"
      : note;
    $("authSummary").textContent = `本轮计划追加 ${money(evaluated.spend)}，预计新增经营利润 ${money(evaluated.incrementalProfit)}；预算余额 ${money(Math.max(0, pkg.policy.maxBudget - evaluated.spend))}。`;
    $("authPlanBasis").textContent = `统一价格与成本 · ${pkg.policy.startDate} 至 ${pkg.policy.endDate}（四周）· 响应参数更新至 Day${pkg.portfolio.asOf}。新增经营利润已扣除追加广告投放，原固定费用不重复扣除。`;
    $("authPlanRows").innerHTML = evaluated.rows.map(row => `<tr>
      <th scope="row">${escapeHtml(row.channel)}<small class="auth-note">${escapeHtml(row.label)}</small></th>
      <td>${pkg.approval ? money(pkg.approval.allocations[row.id] || 0) : "待批准"}</td>
      <td>${money(row.spend)}</td><td class="${row.incrementalProfit >= 0 ? "tone-positive" : "tone-negative"}">${money(row.incrementalProfit)}</td></tr>`).join("");
    const timely = MODEL.check(pkg, { today: STORE.today(), realizedProfit: pkg.feedback?.realizedProfit ?? null });
    const reasons = [...checked.reasons, ...timely.reasons];
    const unique = [...new Set(reasons)];
    $("authChecks").innerHTML = unique.length
      ? unique.map(reason => `<p class="auth-check fail">${escapeHtml(reason)}</p>`).join("")
      : `<p class="auth-check pass">当前方案符合预算、渠道、价格、供货与期限边界。</p>`;
    $("authPending").innerHTML = pkg.pending
      ? `<strong>待审动作尚未应用</strong><p>${pkg.pending.reasons.map(escapeHtml).join("；")}</p><p>${pkg.portfolio.candidates.map(row => `${escapeHtml(row.channel)}：${money(pkg.pending.allocations[row.id] || 0)}${pkg.pending.prices?.[row.id] !== undefined && pkg.pending.prices[row.id] !== row.price ? `，拟改价 ${money(pkg.pending.prices[row.id])}` : ""}`).join(" · ")}</p><p><a href="${escapeHtml(NAV?.href("finance-agent.html") || "finance-agent.html")}">返回财务玩法审批</a> · <a href="${escapeHtml(NAV?.href("budget-allocation.html") || "budget-allocation.html")}">重新测算预算方案</a></p>`
      : "";
    $("authPending").hidden = !pkg.pending;
    $("authAdjustmentResult").textContent = message + ((pkg.feedback?.totalSpent || 0) > 0
      ? " 已有实际投放，新的调配需核验各渠道剩余额度，不能直接重分配整轮预算。" : "");
    const draft = STORE.draft(activityId);
    const changed = draft && (JSON.stringify(draft.allocations) !== JSON.stringify(pkg.allocations)
      || JSON.stringify(draft.portfolio) !== JSON.stringify(pkg.portfolio)
      || draft.budget !== pkg.policy.maxBudget);
    $("authDraftNotice").hidden = !changed;
    $("authDraftNotice").textContent = changed
      ? "预算页有不同的方案。点击“载入最新预算方案”会生成待审批的新版本，原批准记录保留。"
      : "";
    $("authSpent").value = pkg.feedback ? String(pkg.feedback.totalSpent) : "";
    $("authRealizedProfit").value = pkg.feedback ? String(pkg.feedback.realizedProfit) : "";
    $("authFeedbackSummary").textContent = pkg.feedback
      ? `最近回流：本轮累计追加投放 ${money(pkg.feedback.totalSpent)}，累计实际增量经营利润 ${money(pkg.feedback.realizedProfit)}。`
      : "尚未录入实际回流；止损判断不会使用预计利润代替实际利润。";
    $("authAuditList").innerHTML = pkg.audit.slice().reverse().map(item => `<li><strong>V${item.version} · ${escapeHtml(item.date)}</strong><span>${escapeHtml(item.note)}</span></li>`).join("");
    const snapshot = pkg.approval?.baseline || pkg.baseline;
    $("authSnapshot").innerHTML = `<p>本轮原始预测：追加 ${money(snapshot.spend)}，预计新增经营利润 ${money(snapshot.incrementalProfit)}，新增净销量 ${decimal(snapshot.incrementalQuantity)} 件。此快照保留供后续复核。</p>
      ${(pkg.history || []).map(item => `<details><summary>已归档 V${item.version}：预算上限 ${money(item.policy.maxBudget)} · 原预测新增经营利润 ${money(item.baseline.incrementalProfit)}</summary><p>${item.portfolio.candidates.map(row => `${escapeHtml(row.channel)} ${money(item.allocations[row.id] || 0)}`).join(" · ")}</p></details>`).join("")}
      ${(pkg.receipts || []).map(item => `<details><summary>V${item.version} · ${escapeHtml(item.date)} 范围内调配</summary><p>${pkg.portfolio.candidates.map(row => `${escapeHtml(row.channel)} ${money(item.allocations[row.id] || 0)}`).join(" · ")}</p><p>预计新增经营利润 ${money(item.previousProfit)} → ${money(item.incrementalProfit)}</p></details>`).join("")}`;
    renderPolicy();
    renderAdjustments();
    renderButtons();
    storageNote();
  }

  const actions = {
    authSubmit: "submit", authApprove: "approve", authRequestStart: "requestStart",
    authApproveStart: "approveStart", authReject: "reject", authStop: "stop", authRevoke: "revoke"
  };
  Object.entries(actions).forEach(([id, action]) => $(id).addEventListener("click", () => perform(() => run(action))));
  function markDirty() {
    dirty = true;
    $("authDecisionNote").textContent = "授权条件有未保存修改。保存后生成新版本，原批准不适用于新版本。";
    renderButtons();
  }
  ["authStartDate", "authEndDate", "authMaxBudget", "authMaxLoss"].forEach(id => $(id).addEventListener("input", markDirty));
  $("authPolicyRows").addEventListener("input", markDirty);
  $("authStartDate").addEventListener("change", () => {
    perform(() => { $("authEndDate").value = endDate($("authStartDate").value); markDirty(); });
  });
  $("authSavePolicy").addEventListener("click", () => perform(() => {
    ensureFresh();
    pkg = MODEL.transition(pkg, "revise", { policy: policyFromInputs() }, STORE.today());
    message = "已保存新版本，须重新完成范围授权与启动审批。";
    save(); render();
  }));
  $("authReloadBudget").addEventListener("click", () => perform(() => {
    ensureFresh();
    pkg = createFromDraft(pkg);
    message = "已载入最新预算，新版本等待授权。";
    save(); render();
  }));
  $("authAdjustmentRows").addEventListener("input", event => {
    const input = event.target;
    if (!input.dataset.channel) return;
    const value = input.value.trim() === "" ? NaN : Number(input.value);
    if (input.dataset.adjustField === "spend") adjustment[input.dataset.channel] = value;
    if (input.dataset.adjustField === "price") prices[input.dataset.channel] = value;
  });
  $("authSuggestAdjustment").addEventListener("click", () => perform(() => {
    ensureFresh();
    if (pkg.status !== "running" || dirty) throw new Error("请先批准当前版本的启动方案。");
    if ((pkg.feedback?.totalSpent || 0) > 0) throw new Error("已有实际投放，请先核验各渠道已用金额与剩余额度。");
    const portfolio = copy(pkg.portfolio);
    portfolio.candidates.forEach(row => {
      const rule = pkg.policy.channels.find(item => item.id === row.id);
      row.enabled = rule.enabled;
      row.maxAdditionalSpend = rule.maxSpend;
      row.maxAdditionalUnits = rule.maxAdditionalUnits;
    });
    const result = BUDGET.optimize({ portfolio, budget: pkg.policy.maxBudget });
    adjustment = { ...result.allocations };
    prices = Object.fromEntries(pkg.portfolio.candidates.map(row => [row.id, row.price]));
    $("authAdjustmentRows").querySelectorAll("[data-adjust-field]").forEach(input => {
      input.value = String(input.dataset.adjustField === "spend" ? adjustment[input.dataset.channel] || 0 : prices[input.dataset.channel]);
    });
    const gain = result.evaluation.incrementalProfit - MODEL.check(pkg).evaluation.incrementalProfit;
    $("authAdjustmentResult").textContent = gain > .000001
      ? `建议调配预计增加经营利润 ${money(gain)}。点击“校验并提交调配”检查边界并记录。`
      : "当前组合已达到本轮授权条件下的最优测算结果，无需调配。";
  }));
  $("authCheckAdjustment").addEventListener("click", () => perform(() => run("adjust", { allocations: adjustment, prices })));
  $("authSaveFeedback").addEventListener("click", () => perform(() => run("recordFeedback", {
    totalSpent: numberInput($("authSpent"), "本轮累计追加投放"),
    realizedProfit: numberInput($("authRealizedProfit"), "本轮实际增量经营利润")
  })));
  perform(() => {
    pkg = STORE.load(activityId) || createFromDraft();
    MODEL.check(pkg);
    save(); render();
  });
})();
