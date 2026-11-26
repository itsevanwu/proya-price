/* Experiment approvals do not grant or alter budget-allocation permissions. */
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const enabled = new URL(window.location.href).searchParams.get("kind") === "experiment";
  if (!enabled) return;
  const M = window.ExperimentModel, S = window.ExperimentStore, NAV = window.ScenarioNavigation;
  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const money = value => "¥" + Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
  const number = value => Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 0 });
  let experiment;
  $("budgetAuthorizationContent").hidden = true;
  $("experimentAuthorizationContent").hidden = false;
  function fail(error) { $("expAuthError").textContent = error.message || "请核对实验审批对象。"; $("expAuthError").hidden = false; }
  function perform(callback) { try { callback(); $("expAuthError").hidden = true; } catch (error) { fail(error); } }
  function render() {
    const d = experiment.design, rollout = experiment.rollout;
    M.validateExperiment(experiment);
    $("expAuthSelect").innerHTML = S.list().map(row => `<option value="${esc(row.id)}">${esc(row.name)} · ${esc(S.statusLabel(row.status))}</option>`).join("");
    $("expAuthSelect").value = experiment.id;
    $("expAuthStatus").textContent = S.statusLabel(experiment.status);
    $("expAuthName").textContent = d.name;
    $("expAuthScope").textContent = `${d.channel} · ${d.productLabel} · ${d.startDate} 至 ${d.endDate}`;
    $("expAuthVersion").textContent = "实验 V" + experiment.version;
    $("expAuthSummary").textContent = `符合条件用户中的 ${d.testFraction * 100}% 参与实验；A/B 按 ${((1 - d.allocationB) * 100).toFixed(0)}:${(d.allocationB * 100).toFixed(0)} 稳定随机分组。每位用户完整观察 ${d.observationDays} 天。`;
    $("expAuthVariants").innerHTML = ["A", "B"].map(group => {
      const v = d.variants[group];
      return `<tr><th>${esc(v.label)}</th><td>${money(v.price)}</td><td>${money(v.unitVariableCost)}</td><td>${((group === "A" ? 1 - d.allocationB : d.allocationB) * 100).toFixed(0)}%</td><td>${esc(v.mechanic)}</td></tr>`;
    }).join("");
    $("expAuthLimits").innerHTML = `<p class="auth-note">广告与固定费用上限 ${money(d.budget)} · 计划费用 ${money(d.plannedExpense)} · 累计亏损边界 ${money(d.maxLoss)} · 价格下限 ${money(d.priceFloor)} · 发货上限 ${number(d.stockLimit)} 件。</p>
      <p class="auth-note">目标成熟样本 A ${number(d.targetByArm.A)} / B ${number(d.targetByArm.B)}；业务门槛 ${money(d.businessThreshold)} / 用户，按固定周期与 95% 区间判断。</p>
      <p class="auth-note">范围批准后仍需确认启动；运行中不得自行改变价格、玩法、分组比例或判断指标。</p>`;
    const checked = M.designCheck(d);
    const result = M.analyze(experiment);
    $("expAuthChecks").innerHTML = checked.reasons.length
      ? checked.reasons.map(reason => `<p class="auth-check fail">${esc(reason)}</p>`).join("")
      : `<p class="auth-check pass">实验设计、样本计划与费用边界通过检查。</p>`;
    const pendingRollout = rollout?.status === "pending";
    const labels = {
      draft: ["实验设计尚未提交", "请回 Lab 保存设计并提交实验范围审批。"],
      pending: ["批准本实验的范围与规则", "批准对象为左侧 A/B 版本及经营边界，之后单独确认启动。"],
      authorized: ["实验范围已批准", "请回 Lab 提交启动方案；本次范围批准尚不代表启动已获准。"],
      start_pending: ["批准按当前版本启动", "本次批准锁定分组、价格、玩法与观察期。"],
      running: ["启动方案已批准", "回流按批准版本分析；扩大范围需新的审批。"],
      stopped: ["实验已停止新入组", "已有用户仍按原规则完成观察；新实验须重新设计并审批。"],
      completed: ["实验已完成", "查看 Lab 的效果分析；具体推广方案须独立审批。"]
    };
    const [title, note] = labels[experiment.status];
    $("expAuthDecisionTitle").textContent = pendingRollout ? "批准本次推广方案" : title;
    $("expAuthDecisionNote").textContent = pendingRollout ? "核对下方的 B 方案、预算、用户规模和起止日期。批准仅适用于当前申请范围。" : note;
    $("expApproveScope").hidden = experiment.status !== "pending";
    $("expApproveStart").hidden = experiment.status !== "start_pending";
    $("expApproveRollout").hidden = !pendingRollout;
    $("expApproveRollout").disabled = result.decision.key !== "supported";
    $("expReject").hidden = !pendingRollout && !["pending", "start_pending"].includes(experiment.status);
    $("expStop").hidden = !["authorized", "start_pending", "running"].includes(experiment.status);
    $("expRolloutPanel").hidden = !rollout;
    if (rollout) {
      const scope = rollout.scope;
      $("expRolloutSummary").innerHTML = `<p><strong>${rollout.status === "approved" ? "已批准的推广范围" : rollout.status === "pending" ? "待批准的推广范围" : "已退回的推广范围"}</strong></p>
        <p>${esc(scope.channel)} · ${esc(d.productLabel)} · B 方案 ${money(scope.variant.price)}，${esc(scope.variant.mechanic)}。</p>
        <p>预算 ${money(scope.budget)} · 计划覆盖 ${number(scope.audience)} 位符合条件用户 · ${esc(scope.startDate || rollout.requestedAt)} 至 ${esc(scope.endDate || M.addDays(rollout.requestedAt, scope.days - 1))}（${scope.days} 天）。</p>
        <p>实验每用户利润差异 ${money(rollout.evidence.effect.difference)}，95% 区间 ${money(rollout.evidence.effect.lower)} 至 ${money(rollout.evidence.effect.upper)}。</p>
        <p class="auth-note">推广期间与原实验单用户观察期不同，收益需在预算页按新范围重测；此批准记录不代表已向平台投放。</p>`;
    }
    $("expAuthAudit").innerHTML = experiment.audit.slice().reverse().map(row => `<li><strong>${esc(row.at)} · V${row.version || experiment.version}</strong><span>${esc(row.note)}</span></li>`).join("");
    $("expAuthStorage").textContent = S.available() ? "实验审批与预算授权分开保留，均以当前版本及范围为准。" : "浏览器本地存储不可用，跨页审批无法同步。";
    const target = new URL(window.location.href); target.searchParams.set("experiment", experiment.id);
    window.history.replaceState(window.history.state, "", target.href);
    NAV?.set({ activityId: d.activityId, productKey: d.productKey });
    const lab = new URL(NAV?.href("ab-test-lab.html") || "ab-test-lab.html", window.location.href);
    lab.searchParams.set("experiment", experiment.id);
    $("expAuthLabLink").setAttribute("href", lab.pathname.split("/").pop() + lab.search);
  }
  function use(id) { experiment = S.load(id); if (!experiment) throw new Error("未找到对应实验。请从 Lab 选择实验后进入授权。"); render(); }
  function act(action) {
    const latest = S.load(experiment.id);
    if (latest && JSON.stringify(latest) !== JSON.stringify(experiment)) { experiment = latest; render(); throw new Error("实验已更新，请重新核对本次审批对象。"); }
    experiment = M.transition(experiment, action, {}, S.today()); S.save(experiment); render();
  }
  $("expAuthSelect").addEventListener("change", () => perform(() => use($("expAuthSelect").value)));
  $("expApproveScope").addEventListener("click", () => perform(() => act("approve")));
  $("expApproveStart").addEventListener("click", () => perform(() => act("approveStart")));
  $("expApproveRollout").addEventListener("click", () => perform(() => act("approveRollout")));
  $("expReject").addEventListener("click", () => perform(() => act(experiment.rollout?.status === "pending" ? "rejectRollout" : "reject")));
  $("expStop").addEventListener("click", () => perform(() => act("stop")));
  perform(() => { const seed = S.seed(); use(new URL(window.location.href).searchParams.get("experiment") || seed); });
})();
