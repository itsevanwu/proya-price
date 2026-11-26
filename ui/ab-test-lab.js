/* Experiment workspace. Outcome analysis always uses unit-level returned rows. */
(function () {
  "use strict";
  const M = window.ExperimentModel, S = window.ExperimentStore, NAV = window.ScenarioNavigation;
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const number = value => Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 0 });
  const money = value => value === null || value === undefined ? "—" : "¥" + Number(value).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const signed = value => value == null ? "—" : (value > 0 ? "+" : value < 0 ? "−" : "") + money(Math.abs(value));
  const pct = value => value == null ? "—" : (100 * value).toFixed(1) + "%";
  let experiment, analysis, step = 5, day = 0, dirty = false;
  const activities = window.APP_DATA.activities;
  const fields = ["labName", "labHypothesis", "labActivity", "labBusinessThreshold", "labVariantBPrice", "labMechanic", "labAllocation", "labSplitB", "labStartDate", "labDuration", "labMde", "labHistoricalSd", "labExpectedDaily", "labBudget", "labMaxLoss", "labPriceFloor", "labStockLimit"];
  const csvFields = ["userId", "assignedGroup", "designVersion", "enrolledDay", "matureDay", "observationDays", "complete", "grossQuantity", "refundQuantity", "quantity", "grossRevenue", "refundRevenue", "revenue", "merchandiseCost", "adSpend", "fixedCostAllocation", "refundHandlingCost", "cost"];
  function showError(error) { $("labError").textContent = error.message || "请检查实验设置。"; $("labError").hidden = false; }
  function perform(callback) { try { callback(); $("labError").hidden = true; } catch (error) { showError(error); } }
  function num(id) { const raw = $(id).value.trim(); if (!raw || !Number.isFinite(Number(raw))) throw new Error("请补齐有效数值：" + $(id).getAttribute("id")); return Number(raw); }
  function save() { S.save(experiment); }
  function fresh() {
    const latest = S.load(experiment.id);
    if (latest && JSON.stringify(latest) !== JSON.stringify(experiment)) {
      experiment = latest; dirty = false; day = experiment.asOfDay; render(true);
      throw new Error("实验审批或回流已在其他页面更新，请核对当前版本后操作。");
    }
  }
  function expLink(page, purpose = "") {
    const target = new URL(NAV?.href(page) || page, window.location.href);
    target.searchParams.set("experiment", experiment.id);
    if (page.startsWith("authorization")) target.searchParams.set("kind", "experiment");
    if (purpose) target.searchParams.set("purpose", purpose);
    return target.pathname.split("/").pop() + target.search + target.hash;
  }
  function selectStep(value) {
    step = Math.max(1, Math.min(6, Number(value) || 1));
    for (let i = 1; i <= 6; i++) $("labStage" + i).hidden = i !== step;
    $("labSteps").querySelectorAll("[data-step]").forEach(button => {
      button.className = "lab-step" + (Number(button.dataset.step) === step ? " is-active" : "");
      if (Number(button.dataset.step) === step) button.setAttribute("aria-current", "step"); else button.removeAttribute("aria-current");
    });
  }
  function syncContext() {
    const target = new URL(window.location.href); target.searchParams.set("experiment", experiment.id);
    window.history.replaceState(window.history.state, "", target.href);
    NAV?.set({ activityId: experiment.design.activityId, productKey: experiment.design.productKey });
    $("labAuthorizationLink").setAttribute("href", expLink("authorization.html"));
    $("labExecutionLink").setAttribute("href", expLink("execution-agent.html"));
    $("labRolloutAuthorizationLink").setAttribute("href", expLink("authorization.html", "rollout"));
    $("labBudgetLink").setAttribute("href", (NAV?.href("budget-allocation.html") || "budget-allocation.html") + "&experimentEvidence=" + encodeURIComponent(experiment.id));
  }
  function checks(rows) {
    return rows.map(row => `<div class="lab-check ${row.status === "pass" ? "pass" : row.status === "fail" ? "fail" : "warn"}"><strong>${esc(row.label)}</strong><p>${esc(row.detail)}</p></div>`).join("");
  }
  function availableActivities(type) {
    return type === "activity" ? activities.filter(row => activities.some(other => other.id !== row.id && other.channel === row.channel)) : activities;
  }
  function fillForm() {
    const d = experiment.design;
    $("labActivity").innerHTML = availableActivities(d.type).map(row => `<option value="${esc(row.id)}">${esc(row.title)} · ${esc(row.channel)}</option>`).join("");
    $("labActivity").value = d.activityId;
    $("labMechanic").innerHTML = activities.filter(row => row.channel === d.channel && row.id !== d.activityId).map(row => `<option value="${esc(row.id)}">${esc(row.title)}</option>`).join("");
    $("labMechanic").value = d.variants.B.sourceActivityId;
    const values = {
      labName: d.name, labHypothesis: d.hypothesis || (d.type === "price" ? "检验候选价格带来的销量变化能否抵消单位利润变化，并改善每位入组用户的活动贡献利润。" : "检验候选活动整体能否在计入玩法成本后，提高每位入组用户的活动贡献利润。"),
      labBusinessThreshold: d.businessThreshold, labVariantBPrice: d.variants.B.price,
      labAllocation: d.testFraction * 100, labSplitB: d.allocationB * 100, labStartDate: d.startDate,
      labDuration: d.enrollmentDays, labMde: d.mde, labHistoricalSd: Math.sqrt(d.estimatedVariance).toFixed(4),
      labExpectedDaily: d.expectedDailyUsers, labBudget: d.budget, labMaxLoss: d.maxLoss,
      labPriceFloor: d.priceFloor, labStockLimit: d.stockLimit
    };
    Object.entries(values).forEach(([id, value]) => { $(id).value = String(value); });
    $("labPriceFields").hidden = d.type !== "price"; $("labMechanicFields").hidden = d.type !== "activity";
    $("labTypeName").textContent = d.type === "price" ? "调价实验" : "活动实验";
    $("labGoalNote").textContent = d.type === "price" ? "本轮只检验价格变化，商品成本与玩法保持一致。" : "本轮比较现有渠道的两套完整活动方案，价格与玩法成本按各自财务口径核算；结论属于整套方案。";
  }
  function designPatch() {
    const activityId = $("labActivity").value;
    const base = M.createDraft({ activityId, type: experiment.design.type, today: $("labStartDate").value, id: "form-basis" }).design;
    if (base.type === "price") base.variants.B.price = num("labVariantBPrice");
    else {
      const selected = M.createDraft({ activityId: $("labMechanic").value, type: "activity", today: base.startDate, id: "mechanic-basis" }).design.variants.A;
      base.variants.B = { ...selected, label: "B · 候选活动" };
    }
    if (num("labHistoricalSd") <= 0) throw new Error("历史标准差须为正数。");
    if (!$("labHypothesis").value.trim()) throw new Error("请填写本次实验的业务假设。");
    return { ...base, name: $("labName").value.trim(), hypothesis: $("labHypothesis").value.trim(),
      businessThreshold: num("labBusinessThreshold"), testFraction: num("labAllocation") / 100,
      allocationB: num("labSplitB") / 100, enrollmentDays: num("labDuration"), observationDays: 7,
      estimatedVariance: num("labHistoricalSd") ** 2, mde: num("labMde"), expectedDailyUsers: num("labExpectedDaily"),
      budget: num("labBudget"), maxLoss: num("labMaxLoss"), priceFloor: num("labPriceFloor"), stockLimit: num("labStockLimit") };
  }
  function chartEmpty(id, message) { $(id).innerHTML = `<text x="400" y="90" text-anchor="middle" fill="#8590a0" font-size="14">${esc(message)}</text>`; }
  function renderEffect() {
    const e = analysis.effect;
    if (e.lower == null || e.upper == null) return chartEmpty("labEffectChart", "等待足够的完整用户观察记录");
    const gate = experiment.design.businessThreshold;
    const lo = Math.min(0, e.lower, gate), hi = Math.max(0, e.upper, gate);
    const span = Math.max(hi - lo, 1), x = value => 70 + (value - lo + span * .12) / (span * 1.24) * 660;
    $("labEffectChart").innerHTML = `<title>B 相对 A 的每位用户利润差异，95%大样本置信区间</title>
      <line x1="70" x2="730" y1="105" y2="105" stroke="#dce1eb"/>
      <line x1="${x(0)}" x2="${x(0)}" y1="32" y2="128" stroke="#8b93a5" stroke-dasharray="4 4"/>
      <text x="${x(0)}" y="150" text-anchor="middle" font-size="12" fill="#858d9f">无改善 0</text>
      <line x1="${x(gate)}" x2="${x(gate)}" y1="32" y2="128" stroke="#ad8652" stroke-dasharray="5 4"/>
      <text x="${x(gate)}" y="22" text-anchor="middle" font-size="12" fill="#9b784b">推广门槛 ${money(gate)}</text>
      <line x1="${x(e.lower)}" x2="${x(e.upper)}" y1="80" y2="80" stroke="#4f5bd5" stroke-width="5" stroke-linecap="round"/>
      <circle cx="${x(e.difference)}" cy="80" r="7" fill="#4f5bd5" stroke="#fff" stroke-width="2"/>
      <text x="${x(e.lower)}" y="62" text-anchor="middle" font-size="12" fill="#626d8d">${signed(e.lower)}</text>
      <text x="${x(e.upper)}" y="62" text-anchor="middle" font-size="12" fill="#626d8d">${signed(e.upper)}</text>
      <text x="${x(e.difference)}" y="174" text-anchor="middle" font-size="12" fill="#4f5bd5">估计改善 ${signed(e.difference)} / 用户</text>`;
  }
  function renderTrend() {
    const rows = analysis.daily.filter(row => row.nA && row.nB);
    if (!rows.length) return chartEmpty("labTrend", "完整观察期结束后开始显示成熟用户结果");
    const values = rows.flatMap(row => [row.profitA / row.nA, row.profitB / row.nB]);
    const max = Math.max(1, ...values) * 1.1, min = Math.min(0, ...values);
    const x = n => 62 + (n - 1) / Math.max(1, experiment.design.totalDays - 1) * 690;
    const y = n => 210 - (n - min) / (max - min) * 170;
    const out = ["<title>截至当日成熟用户的平均活动贡献利润</title>"];
    for (let i = 0; i <= 4; i++) {
      const value = min + (max - min) * i / 4;
      out.push(`<line x1="62" x2="752" y1="${y(value)}" y2="${y(value)}" stroke="#e7ebf2"/><text x="52" y="${y(value) + 4}" text-anchor="end" fill="#8991a2" font-size="11">${value.toFixed(1)}</text>`);
    }
    for (const group of ["A", "B"]) {
      const path = rows.map((row, index) => `${index ? "L" : "M"}${x(row.day).toFixed(1)},${y(row["profit" + group] / row["n" + group]).toFixed(1)}`).join(" ");
      out.push(`<path d="${path}" fill="none" stroke="${group === "A" ? "#9aa3b4" : "#4f5bd5"}" stroke-width="3"/>`);
    }
    [1, experiment.design.enrollmentDays, experiment.design.totalDays].forEach(n => out.push(`<text x="${x(n)}" y="235" text-anchor="middle" fill="#8991a2" font-size="11">Day ${n}</text>`));
    out.push('<text x="62" y="20" fill="#8991a2" font-size="11">元 / 成熟入组用户（截至当日累计）</text>');
    $("labTrend").innerHTML = out.join("");
  }
  function renderTables() {
    const g = analysis.groups;
    const metrics = [["完整观察用户（含未购）", "n", number], ["净销量（件）", "quantity", number], ["净销售收入", "revenue", money], ["商品、赠品与玩法成本", "merchandiseCost", money], ["广告费用", "adSpend", money], ["固定费用分摊", "fixedCostAllocation", money], ["退货处理成本", "refundHandlingCost", money], ["活动贡献利润", "profit", money], ["活动贡献利润率", "margin", pct], ["每位用户活动贡献利润", "mean", money]];
    $("labAnalysisRows").innerHTML = metrics.map(([label, key, format]) => {
      const a = g.A[key], b = g.B[key];
      return `<tr><th scope="row">${label}</th><td>${g.A.n ? format(a) : "—"}</td><td>${g.B.n ? format(b) : "—"}</td><td>${!g.A.n || !g.B.n || a == null || b == null ? "—" : key === "margin" ? ((b - a) * 100).toFixed(2) + " 个百分点" : key === "n" || key === "quantity" ? number(b - a) : signed(b - a)}</td></tr>`;
    }).join("");
    $("labDailyRows").innerHTML = analysis.daily.map(row => `<tr><th>Day ${row.day}</th><td>${number(row.nA)}</td><td>${number(row.nB)}</td><td>${number(row.quantityA)}</td><td>${number(row.quantityB)}</td><td>${money(row.profitA)}</td><td>${money(row.profitB)}</td></tr>`).join("") || '<tr><td colspan="7">尚无回流记录。</td></tr>';
    const records = experiment.records.filter(row => row.enrolledDay <= day && row.matureDay <= day && row.complete);
    $("labRawRows").innerHTML = records.slice(0, 20).map(row => `<tr><td>Day ${row.matureDay}</td><th>${esc(row.userId)}</th><td>${esc(row.assignedGroup)}</td><td>${money(row.revenue)}</td><td>${money(row.cost)}</td><td>${money(row.revenue - row.cost)}</td></tr>`).join("") || '<tr><td colspan="6">等待完整用户观察记录。</td></tr>';
    $("labDataNote").textContent = `日表为截至当日累计成熟样本，明细展示前 20 条完整记录。当前切片 ${records.length} 条；其余记录可导出查看。`;
  }
  function render(form = false) {
    day = Math.max(0, Math.min(day, experiment.asOfDay));
    analysis = M.analyze(experiment, { day });
    const d = experiment.design, p = analysis.progress, e = analysis.effect;
    $("labExperiment").innerHTML = S.list().map(row => `<option value="${esc(row.id)}">${esc(row.name)} · ${esc(S.statusLabel(row.status))}</option>`).join("");
    $("labExperiment").value = experiment.id;
    $("labStatus").textContent = S.statusLabel(experiment.status) + " · V" + experiment.version;
    $("labHeadline").textContent = analysis.decision.label;
    $("labSummary").textContent = analysis.decision.detail;
    $("labEffect").textContent = signed(e.difference);
    $("labEffectNote").textContent = e.relativeLift == null ? "B 相对 A；按完整观察的入组用户计算" : `相对 A ${pct(e.relativeLift)} · 包含未购买用户`;
    $("labInterval").textContent = e.lower == null ? "等待完整样本" : `${signed(e.lower)} ~ ${signed(e.upper)}`;
    $("labSampleProgress").textContent = `${number(p.mature)} / ${number(p.targetTotal)}`;
    $("labRecommendation").textContent = analysis.decision.key === "supported" ? "可提交推广" : analysis.decision.key === "invalid" ? "先检查异常" : analysis.decision.key === "not_met" ? "保留原方案" : analysis.decision.key === "stopped" ? "停止后复盘" : "继续收集证据";
    $("labVariants").innerHTML = ["A", "B"].map(group => {
      const v = d.variants[group];
      return `<article class="lab-variant-card"><span class="lab-variant-label">${esc(v.label)}</span><h3>${money(v.price)} <small>/ 件</small></h3><p>${esc(v.mechanic)}</p><small>${esc(d.channel)} · ${pct(group === "A" ? 1 - d.allocationB : d.allocationB)} 分组 · 单位变动成本 ${money(v.unitVariableCost)}</small></article>`;
    }).join("");
    if (form) fillForm();
    fields.forEach(id => { $(id).disabled = experiment.status !== "draft"; });
    $("labLockedNote").hidden = !dirty && experiment.status === "draft";
    $("labLockedNote").textContent = dirty ? "设计有未保存修改。保存后生成新版本，才能提交审批。" : "本实验版本已锁定；修改价格、玩法、分组或指标，请复制为下一轮实验。";
    $("labSaveDesign").disabled = $("labSaveDesign2").disabled = experiment.status !== "draft";
    $("labSamplePlan").textContent = `目标 A ${number(d.targetByArm.A)} 人 / B ${number(d.targetByArm.B)} 人；预计入组 ${number(d.expectedParticipants)} 人。${d.startDate} 开始入组，${d.endDate} 完成最后一批观察。最小可检测差异 ${money(d.mde)} / 用户；推广门槛 ${money(d.businessThreshold)} / 用户。`;
    const checked = M.designCheck(d);
    $("labPreflightChecks").innerHTML = checks(checked.allowed ? [{ label: "方案与费用检查通过", status: "pass", detail: `计划广告与固定费用 ${money(d.plannedExpense)}，上限 ${money(d.budget)}；A/B 均符合价格下限。` }] : checked.reasons.map(reason => ({ label: "需调整设计", status: "fail", detail: reason })));
    $("labAuthorizationSummary").textContent = `V${experiment.version} · ${esc(d.channel)} · 参与 ${pct(d.testFraction)}，组内 B ${pct(d.allocationB)}。费用上限 ${money(d.budget)}，累计亏损边界 ${money(d.maxLoss)}，价格下限 ${money(d.priceFloor)}，供货 ${number(d.stockLimit)} 件。`;
    $("labSubmitApproval").disabled = experiment.status !== "draft" || dirty || !checked.allowed;
    $("labRequestStart").disabled = experiment.status !== "authorized" || dirty;
    $("labStop").disabled = !["authorized", "start_pending", "running"].includes(experiment.status);
    $("labDaySelect").innerHTML = Array.from({ length: experiment.asOfDay + 1 }, (_, n) => `<option value="${n}">${n ? "Day " + n : "尚未回流"}</option>`).join("");
    $("labDaySelect").value = String(day);
    $("labDaySelect").disabled = !experiment.asOfDay;
    $("labRunProgress").textContent = `截至 Day ${day}：已入组 ${number(p.assigned)} 人，完成 ${d.observationDays} 天观察 ${number(p.mature)} 人；预设完整窗口 ${p.totalDays} 天。`;
    $("labQualityChecks").innerHTML = checks(analysis.quality);
    $("labAnalysisStatus").textContent = analysis.decision.label;
    $("labAnalysisChecks").innerHTML = checks(analysis.quality.filter(row => ["sample", "period", "guardrails"].includes(row.key)));
    $("labAnalysisNote").textContent = "主要比较按每位完整观察用户计算的利润，组总额用于核算明细。两组人数不同，不能直接用总利润差判断效果。区间为用户级独立样本的大样本近似，正式结论只在固定窗口结束后形成。" + (analysis.fixedCostFinalized ? "终期已按批准比例完整归集两组固定费用。" : "中期固定费用按成熟样本暂分摊，终期完整归集。");
    $("labEconomicsBreakdown").textContent = `净销售收入 − 商品、赠品与玩法成本 − 广告 − 固定费用 − 退货处理成本 = 活动贡献利润。各组利润率以利润合计除以净收入合计。`;
    $("labImportFile").disabled = !["running", "stopped"].includes(experiment.status) || !experiment.startApproval;
    $("labExportData").disabled = !experiment.records.length;
    $("labCompleteExperiment").disabled = experiment.status !== "running" || experiment.asOfDay < d.totalDays || S.today() < d.endDate;
    $("labImportNote").textContent = "CSV 按每位随机入组用户一行，含零购买用户；导入为完整回流快照，须保留此前用户与分组。adSpend 为入组时一次性归属的广告费；fixedCostAllocation 按批准计划分摊，终期统一归集。列名：" + csvFields.join(", ") + "。";
    $("labDecisionSummary").textContent = `${analysis.decision.label}。${analysis.decision.detail}`;
    $("labDecisionChecks").innerHTML = checks([{ label: "经营改善门槛", status: analysis.decision.key === "supported" ? "pass" : "pending", detail: `95% 区间下限需达到 ${money(d.businessThreshold)} / 用户，且样本、周期与质量检查通过。` }, { label: "推广权限单独审批", status: experiment.rollout?.status === "approved" ? "pass" : "pending", detail: "实验启动权限不包含全量推广；本次推广预算、人数、周期和 B 方案独立批准。" }]);
    $("labRequestRollout").disabled = analysis.decision.key !== "supported" || dirty || ["pending", "approved"].includes(experiment.rollout?.status);
    $("labKeepControl").disabled = experiment.status !== "completed" || experiment.rollout?.status === "approved";
    $("labBudgetLink").hidden = experiment.rollout?.status !== "approved";
    $("labDecisionRecord").textContent = experiment.businessDecision?.note || (experiment.rollout ? `推广申请：${experiment.rollout.status === "approved" ? "已批准" : experiment.rollout.status === "pending" ? "待审批" : "已退回"}，预算 ${money(experiment.rollout.scope.budget)}，周期 ${experiment.rollout.scope.days} 天，计划覆盖 ${number(experiment.rollout.scope.audience)} 人。` : "尚未提交推广申请。");
    $("labAuditList").innerHTML = experiment.audit.slice().reverse().map(row => `<div class="lab-audit-entry"><strong>${esc(row.at)} · V${row.version || experiment.version}</strong><p>${esc(row.note)}</p></div>`).join("");
    $("labStorageNotice").hidden = S.available();
    $("labStorageNotice").textContent = "本地存储不可用，当前实验只在本页保留，跨页审批无法同步。";
    renderTables(); renderTrend(); renderEffect(); syncContext(); selectStep(step);
  }
  function use(id) { const loaded = S.load(id); if (!loaded) throw new Error("未找到实验记录。"); experiment = loaded; dirty = false; day = experiment.asOfDay; step = experiment.status === "draft" ? 1 : ["pending", "authorized", "start_pending"].includes(experiment.status) ? 3 : experiment.status === "completed" ? 5 : 4; render(true); }
  function transition(action, payload = {}) {
    fresh(); if (dirty) throw new Error("请先保存实验设计，再执行此动作。");
    experiment = M.transition(experiment, action, payload, S.today()); save(); day = experiment.asOfDay; render(true);
  }
  function newExperiment(type) {
    const list = availableActivities(type); const activityId = list.some(row => row.id === experiment.design.activityId) ? experiment.design.activityId : list[0]?.id;
    experiment = M.createDraft({ activityId, type, today: S.today(), id: S.uniqueId(type) }); save(); use(experiment.id);
  }
  function saveDesign() {
    fresh(); experiment = M.updateDraft(experiment, designPatch());
    experiment.audit.push({ action: "saveDesign", at: S.today(), version: experiment.version, note: "保存实验目标、分组、样本与费用边界。" });
    dirty = false; save(); render(true);
  }
  $("labExperiment").addEventListener("change", () => perform(() => use($("labExperiment").value)));
  $("labNewPrice").addEventListener("click", () => perform(() => newExperiment("price")));
  $("labNewActivity").addEventListener("click", () => perform(() => newExperiment("activity")));
  $("labSteps").addEventListener("click", event => { const button = event.target.closest("[data-step]"); if (button) selectStep(button.dataset.step); });
  fields.forEach(id => $(id).addEventListener("input", () => { dirty = true; $("labLockedNote").hidden = false; $("labLockedNote").textContent = "设计有未保存修改，保存后才能提交审批。"; $("labSubmitApproval").disabled = true; }));
  $("labActivity").addEventListener("change", () => perform(() => {
    const base = M.createDraft({ activityId: $("labActivity").value, type: experiment.design.type, today: S.today(), id: "preview" }).design;
    $("labVariantBPrice").value = String(base.variants.B.price); $("labPriceFloor").value = String(base.priceFloor);
    $("labMechanic").innerHTML = activities.filter(row => row.channel === base.channel && row.id !== base.activityId).map(row => `<option value="${esc(row.id)}">${esc(row.title)}</option>`).join("");
    $("labMechanic").value = base.variants.B.sourceActivityId; dirty = true;
  }));
  $("labSaveDesign").addEventListener("click", () => perform(saveDesign)); $("labSaveDesign2").addEventListener("click", () => perform(saveDesign));
  $("labSubmitApproval").addEventListener("click", () => perform(() => { transition("submit"); selectStep(3); }));
  $("labRequestStart").addEventListener("click", () => perform(() => transition("requestStart")));
  $("labStop").addEventListener("click", () => perform(() => transition("stop")));
  $("labCompleteExperiment").addEventListener("click", () => perform(() => { transition("complete"); selectStep(5); }));
  $("labDaySelect").addEventListener("change", () => perform(() => { day = Number($("labDaySelect").value); render(); }));
  $("labRequestRollout").addEventListener("click", () => perform(() => {
    if (analysis.decision.key !== "supported") throw new Error("当前查看阶段尚不支持推广判断。");
    transition("requestRollout", { budget: num("labRolloutBudget"), days: num("labRolloutDays"), audience: num("labRolloutAudience") });
  }));
  $("labKeepControl").addEventListener("click", () => perform(() => transition("keepControl")));
  $("labCreateFollowup").addEventListener("click", () => perform(() => { fresh(); experiment = M.copyDraft(experiment, { today: S.today(), id: S.uniqueId(experiment.design.type) }); save(); use(experiment.id); }));

  // CSV import/export stay local; a complete snapshot must retain assignment identities.
  function parseCsv(text) {
    const rows = []; let row = [], value = "", quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '"') { if (quoted && text[i + 1] === '"') { value += '"'; i++; } else quoted = !quoted; }
      else if (!quoted && (ch === "," || ch === "\n")) { row.push(value.replace(/\r$/, "")); value = ""; if (ch === "\n") { rows.push(row); row = []; } }
      else value += ch;
    }
    if (quoted) throw new Error("CSV 引号未闭合。");
    if (value || row.length) { row.push(value.replace(/\r$/, "")); rows.push(row); }
    const header = (rows.shift() || []).map(s => s.replace(/^\uFEFF/, "").trim());
    if (csvFields.some(field => !header.includes(field)) || new Set(header).size !== header.length) throw new Error("CSV 缺少必需列或包含重复列，请使用回流字段格式。");
    return rows.filter(values => values.some(v => v.trim())).map(values => {
      if (values.length !== header.length) throw new Error("CSV 行的字段数量与表头不一致。");
      return Object.fromEntries(csvFields.map(field => {
        const raw = values[header.indexOf(field)].trim();
        if (!raw) throw new Error("CSV 字段不能为空：" + field);
        if (["userId", "assignedGroup"].includes(field)) return [field, raw];
        if (field === "complete") { if (!["true", "false", "1", "0"].includes(raw)) throw new Error("complete 须为 true/false。"); return [field, raw === "true" || raw === "1"]; }
        return [field, Number(raw)];
      }));
    });
  }
  $("labImportFile").addEventListener("change", async event => {
    const file = event.target.files?.[0]; if (!file) return;
    try {
      fresh(); const records = parseCsv(await file.text());
      const asOfDay = Math.max(0, Math.min(experiment.design.totalDays, Math.floor((Date.parse(S.today()) - Date.parse(experiment.design.startDate)) / 86400000) + 1));
      transition("ingest", { records, asOfDay }); selectStep(4);
      $("labError").hidden = true;
    } catch (error) { showError(error); } finally { event.target.value = ""; }
  });
  $("labExportData").addEventListener("click", () => perform(() => {
    const clean = value => '"' + String(value).replace(/"/g, '""') + '"';
    const returned = experiment.records.filter(row => row.enrolledDay <= day && row.matureDay <= day && row.complete);
    const csv = "\uFEFF" + [csvFields.join(","), ...returned.map(row => csvFields.map(field => clean(row[field])).join(","))].join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = experiment.id + "-day" + day + ".csv"; link.click(); URL.revokeObjectURL(url);
  }));
  window.addEventListener?.("pageshow", () => { if (!experiment || dirty) return; const latest = S.load(experiment.id); if (latest) { experiment = latest; day = latest.asOfDay; render(true); } });
  perform(() => {
    const seed = S.seed();
    use(new URL(window.location.href).searchParams.get("experiment") || seed);
    const draft = window.MarketExperimentHandoff?.createDraft({ today: S.today(), id: S.uniqueId("price") });
    if (draft) {
      S.save(draft);
      window.MarketExperimentHandoff.consume(draft);
      use(draft.id);
    }
  });
})();
