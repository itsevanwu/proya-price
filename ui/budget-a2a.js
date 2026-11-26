/* Browser-local A2A walkthrough; all proposals come from the shared budget model. */
(function () {
  "use strict";
  const APP = window.APP_DATA;
  const MODEL = window.BudgetAllocationModel;
  const A2A = window.BudgetA2AModel;
  const NAV = window.ScenarioNavigation;
  const $ = id => document.getElementById(id);
  const escape = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const money = value => `¥${Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 0 })}`;
  const precise = value => `¥${Number(value).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const signed = value => `${value < -0.005 ? "−" : value > 0.005 ? "+" : ""}${money(Math.abs(value))}`;
  const units = value => `${Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 1 })} 件`;
  const initialActivity = NAV?.get().activityId || APP.meta.currentActivityId;
  const initialDay = APP.executionForecastDemo.defaultObservedDays;
  let portfolio, session, sessionPortfolio, sessionBudget;
  let current = -1, revealed = -1, selectedCandidate = "";
  let timer = null, playing = false;

  function pause() {
    if (timer !== null) window.clearTimeout(timer);
    timer = null;
    playing = false;
  }

  function invalidate() {
    pause();
    session = null;
    current = revealed = -1;
    $("a2aJoint").hidden = true;
    $("a2aWorkspace").hidden = true;
    $("a2aError").hidden = true;
  }

  function fail(error) {
    invalidate();
    $("a2aError").textContent = error.message || "请检查本轮预算与渠道条件。";
    $("a2aError").hidden = false;
  }

  function validate() {
    const value = $("a2aBudget").value.trim();
    const budget = Number(value);
    if (!value || !Number.isFinite(budget) || budget < 0 || budget > 100000 || budget % MODEL.step !== 0) {
      throw new Error("追加预算请输入 0–100,000 元之间、以 100 元为一档的金额。");
    }
    portfolio.candidates.forEach(candidate => {
      if (!Number.isFinite(candidate.maxAdditionalSpend) || candidate.maxAdditionalSpend < 0 || candidate.maxAdditionalSpend > 100000 || candidate.maxAdditionalSpend % MODEL.step !== 0) {
        throw new Error(`${candidate.channel}的追加投放上限需为 0–100,000 元之间的 100 元整数档。`);
      }
      if (!Number.isInteger(candidate.maxAdditionalUnits) || candidate.maxAdditionalUnits < 0) {
        throw new Error(`${candidate.channel}的新增可售量上限需为非负整数。`);
      }
    });
    return budget;
  }

  function constraints() {
    $("a2aConstraintRows").innerHTML = portfolio.candidates.map(row => `<tr>
      <td><input type="checkbox" class="budget-checkbox" data-candidate="${escape(row.id)}" data-field="enabled" aria-label="${escape(row.channel)}参与预算分配"${row.enabled ? " checked" : ""}></td>
      <th scope="row">${escape(row.channel)}</th>
      <td><input class="budget-input" type="number" min="0" max="100000" step="100" value="${row.maxAdditionalSpend}" data-candidate="${escape(row.id)}" data-field="maxAdditionalSpend" aria-label="${escape(row.channel)}追加投放上限，元"></td>
      <td><input class="budget-input" type="number" min="0" step="1" value="${row.maxAdditionalUnits}" data-candidate="${escape(row.id)}" data-field="maxAdditionalUnits" aria-label="${escape(row.channel)}新增可售量上限，件"></td>
    </tr>`).join("");
  }

  function prepare(rebuild = false, keep = true) {
    invalidate();
    try {
      if (rebuild || !portfolio) {
        const previous = new Map((portfolio?.candidates || []).map(row => [row.id, row]));
        portfolio = MODEL.createPortfolio({ activityId: $("a2aActivity").value, asOf: Number($("a2aDay").value) });
        if (keep) portfolio.candidates.forEach(row => {
          const prior = previous.get(row.id);
          if (prior) ["enabled", "maxAdditionalSpend", "maxAdditionalUnits"].forEach(key => { row[key] = prior[key]; });
        });
        constraints();
      }
      sessionBudget = validate();
      sessionPortfolio = JSON.parse(JSON.stringify(portfolio));
      session = A2A.build({ portfolio: sessionPortfolio, budget: sessionBudget });
      if (!portfolio.candidates.some(row => row.id === selectedCandidate)) {
        selectedCandidate = portfolio.candidates.find(row => row.activityId === portfolio.activityId)?.id || portfolio.candidates[0]?.id || "";
      }
      if (rebuild) NAV?.set({ activityId: portfolio.activityId, productKey: portfolio.productKey });
      $("a2aError").hidden = true;
      $("a2aWorkspace").hidden = false;
      $("a2aBasis").textContent = `销量与投放取各渠道最近 4 个完整可售周，广告响应更新至 Day${portfolio.asOf}；共用广告弹性 ${portfolio.adElasticity.toFixed(3)}。当前活动替换其所在渠道的玩法，其余渠道沿用原方案。金额按 100 元档位比较。`;
      render();
    } catch (error) { fail(error); }
  }

  function renderRail() {
    const shortLabels = session.stages.length === 1 ? ["直接达成共识"]
      : session.stages.length === 2 ? ["独立提案", "联合建议"] : ["独立提案", "质询与重算", "联合建议"];
    $("a2aStages").innerHTML = session.stages.map((stage, index) => `<button type="button" data-stage="${index}"${index > revealed ? " disabled" : ""}${current === index ? ' aria-current="step"' : ""}${index < revealed ? ' class="is-done"' : ""} aria-label="第${index + 1}阶段：${escape(stage.label)}"><span>${index < revealed ? "✓" : `0${index + 1}`}</span>${shortLabels[index]}</button>`).join("");
  }

  function renderMessage(message) {
    const finance = message.agent === "finance";
    return `<article class="a2a-message ${finance ? "finance" : "market"}">
      <span class="a2a-message-avatar" aria-hidden="true">${finance ? "F" : "M"}</span>
      <div class="a2a-message-meta">${finance ? "财务 Agent" : "市场 Agent"}<small>${escape(message.kind)}</small></div>
      <h3>${escape(message.title)}</h3><p class="a2a-message-body">${escape(message.body)}</p>
      <div class="a2a-evidence-chips">${(message.evidence || []).map(item => {
        const clickable = item.candidateId && portfolio.candidates.some(row => row.id === item.candidateId);
        const tag = clickable ? "button" : "div";
        return `<${tag} class="a2a-evidence-chip"${clickable ? ` type="button" data-evidence="${escape(item.candidateId)}"` : ""}><span>${escape(item.label)}${clickable ? " ↗" : ""}</span><strong>${escape(item.value)}</strong>${item.detail ? `<small>${escape(item.detail)}</small>` : ""}</${tag}>`;
      }).join("")}</div></article>`;
  }

  function renderRound() {
    if (current < 0) {
      const issues = session.issues.length ? session.issues : [{ title: "两侧判断是否一致？", detail: "复核历史比例起点与利润择优方案；如果结果一致，直接形成联合建议。" }];
      $("a2aRound").innerHTML = `<p class="a2a-ready-lede">本轮从历史投放比例出发，双方将围绕实际测算交换意见。每次预算调整，都同时核验利润与渠道约束。</p>${issues.map((issue, index) => `<div class="a2a-issue"><span>0${index + 1}</span><div><h3>${escape(issue.title)}</h3><p>${escape(issue.candidateId ? `结合${portfolio.candidates.find(row => row.id === issue.candidateId)?.channel || "渠道"}的销量响应、单位贡献与可售量，比较不同配置的投入和收益。` : "核对可行投入、预计新增利润与应保留的预算，形成共同判断。")}</p></div></div>`).join("")}<p class="a2a-ready-note">右侧为待评估起点。点击“开始协商”自动播放，也可以逐轮查看。</p>`;
      return;
    }
    const stage = session.stages[current];
    $("a2aRound").innerHTML = stage.messages.map(renderMessage).join("")
      + (stage.changes.length ? `<div class="a2a-changes"><strong>本轮资金调整</strong>${stage.changes.map(change => `<div class="a2a-change"><span>${escape(change.channel)}</span><span>${money(change.before)} → ${money(change.after)}</span><b>${signed(change.delta)}</b></div>`).join("")}</div>` : "")
      + `<p class="a2a-round-summary">${escape(stage.summary)}</p>`;
  }

  function currentEvaluation() { return current < 0 ? session.reference : session.stages[current].evaluation; }

  function renderPlan() {
    const evaluated = currentEvaluation();
    const gain = evaluated.incrementalProfit - session.reference.incrementalProfit;
    $("a2aPlanStage").textContent = current < 0 ? "待评估起点" : current === session.stages.length - 1 ? "联合建议" : `第 ${current + 1} 轮方案`;
    $("a2aProfit").textContent = signed(evaluated.incrementalProfit);
    $("a2aProfit").className = evaluated.incrementalProfit < -0.005 ? "tone-negative" : "";
    $("a2aGain").textContent = current < 0 ? "按历史投放比例形成，等待两侧复核" : `较历史比例${gain < -0.005 ? "减少" : "增加"} ${money(Math.abs(gain))} 新增利润`;
    $("a2aSpend").textContent = money(evaluated.spend);
    $("a2aReserve").textContent = money(sessionBudget - evaluated.spend);
    const max = Math.max(100, ...evaluated.rows.map(row => row.spend), ...session.reference.rows.map(row => row.spend));
    $("a2aAllocations").innerHTML = evaluated.rows.map(row => {
      const original = session.reference.rows.find(item => item.id === row.id).spend;
      return `<button class="a2a-allocation" type="button" data-evidence="${escape(row.id)}" aria-pressed="${row.id === selectedCandidate}"><span class="a2a-allocation-line"><span>${escape(row.channel)}${!row.enabled ? "<small>未参与</small>" : ""}</span><strong>${money(row.spend)}</strong></span><span class="a2a-allocation-bars"><i><span style="width:${100 * original / max}%"></span></i><small>${money(original)}</small><i class="current"><span style="width:${100 * row.spend / max}%"></span></i><small class="current">${money(row.spend)}</small></span></button>`;
    }).join("");
    renderEvidence();
  }

  function renderEvidence() {
    const row = currentEvaluation().rows.find(item => item.id === selectedCandidate);
    if (!row) return;
    const points = MODEL.curve({ portfolio: sessionPortfolio, candidateId: row.id, steps: 45 });
    const width = 270, height = 138, left = 15, right = 12, top = 16, bottom = 24;
    const maxSpend = Math.max(100, row.maxAdditionalSpend);
    const low = Math.min(0, ...points.map(point => point.incrementalProfit));
    const high = Math.max(1, ...points.map(point => point.incrementalProfit));
    const yMin = low - (high - low) * .07, yMax = high + (high - low) * .1;
    const x = value => left + value / maxSpend * (width - left - right);
    const y = value => top + (yMax - value) / (yMax - yMin) * (height - top - bottom);
    const polyline = points.map(point => `${x(point.spend).toFixed(2)},${y(point.incrementalProfit).toFixed(2)}`).join(" ");
    const firstInvalid = points.find(point => !point.feasible);
    $("a2aEvidenceContent").innerHTML = `<h3>${escape(row.channel)} · ${escape(row.enabled ? "当前追加测算" : "本轮未参与")}</h3><dl><dt>成交价 / 单位变动成本</dt><dd>${precise(row.price)} / ${precise(row.unitVariableCost)}</dd><dt>基准 4 周销量 / 投放</dt><dd>${units(row.baselineQuantity)} / ${money(row.baselineSpend)}</dd><dt>当前预计新增销量</dt><dd>${units(row.incrementalQuantity)}</dd><dt>当前预计新增经营利润</dt><dd>${precise(row.incrementalProfit)}</dd><dt>再加 100 元的利润变化</dt><dd>${row.marginalProfit === null ? row.enabled ? "已达渠道约束" : "未参与" : precise(row.marginalProfit)}</dd><dt>追加投放 / 可售量上限</dt><dd>${money(row.maxAdditionalSpend)} / ${units(row.maxAdditionalUnits)}</dd></dl>
      <svg class="a2a-curve" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escape(row.channel)}追加预算与新增经营利润响应"><title>${escape(row.channel)}追加预算与新增经营利润；圆点为当前方案</title>${firstInvalid ? `<rect x="${x(firstInvalid.spend)}" y="${top}" width="${Math.max(0, x(row.maxAdditionalSpend) - x(firstInvalid.spend))}" height="${height - top - bottom}" fill="#f1f3f7"/>` : ""}<line x1="${left}" x2="${width - right}" y1="${y(0)}" y2="${y(0)}" stroke="#e1e6ef"/><polyline points="${polyline}" stroke="#8591c6" fill="none" stroke-width="1.8"/><circle cx="${x(row.spend)}" cy="${y(row.incrementalProfit)}" r="3.5" fill="#4f5bd5" stroke="#fff" stroke-width="1.5"/><text x="${left}" y="${height - 5}" fill="#9aa4b6" font-size="8">0 元</text><text x="${width - right}" y="${height - 5}" fill="#9aa4b6" font-size="8" text-anchor="end">${money(row.maxAdditionalSpend)}</text></svg><p>曲线展示追加投放与新增经营利润，圆点为当前方案。${firstInvalid ? "灰色部分超出渠道约束。" : ""}各渠道共用本轮广告响应假设。</p>`;
  }

  function renderJoint() {
    const finalView = current === session.stages.length - 1;
    $("a2aJoint").hidden = !finalView;
    if (!finalView) return;
    $("a2aConclusion").textContent = session.conclusion;
    const changes = session.final.evaluation.rows.filter(row => row.spend !== session.final.referenceAllocations[row.id]);
    const allocationReason = changes.length ? changes.map(row => `${row.channel} ${money(session.final.referenceAllocations[row.id])} → ${money(row.spend)}`).join("；") : "双方方案一致，保持当前配置。";
    $("a2aJointReasons").innerHTML = `<p><strong>配置依据：</strong>${escape(allocationReason)}</p><p><strong>共同确认：</strong>所有渠道满足投放与新增可售量上限；在当前响应假设和 100 元档位下比较利润。</p><p><strong>后续复核：</strong>广告响应仍为规划假设。实际销量回流后，更新参数并重新判断；价格、成本或可售量变化也需重新协商。</p>`;
    $("a2aDraftNote").textContent = "将此建议载入经营授权，继续核验范围与启动方案。";
  }

  function render() {
    if (!session) return;
    const last = session.stages.length - 1;
    const complete = current === last;
    renderRail(); renderRound(); renderPlan(); renderJoint();
    $("a2aSessionState").textContent = current < 0 ? "等待开始" : complete ? "已形成共识" : playing ? "协商中" : "逐轮查看";
    $("a2aMarketStatus").textContent = current < 0 ? "已就绪" : complete ? "已确认" : "交换意见";
    $("a2aFinanceStatus").textContent = current < 0 ? "已就绪" : complete ? "已确认" : "核验方案";
    $("a2aNext").disabled = complete;
    $("a2aNext").textContent = current < 0 ? "逐轮查看" : "下一轮";
    $("a2aPlay").textContent = playing ? "暂停播放" : complete ? "重新播放 ↻" : current < 0 ? "开始协商 →" : "继续播放 →";
    $("a2aProgressNote").textContent = current < 0 ? "最多三轮；意见一致时直接形成共识。" : complete ? "联合建议已形成，可回看各阶段的判断。" : `第 ${current + 1} / ${session.stages.length} 阶段 · 每轮方案均已核算`;
  }

  function advance() {
    if (!session) return;
    if (current < session.stages.length - 1) current++;
    revealed = Math.max(revealed, current);
    if (current === session.stages.length - 1) pause();
    render();
  }

  function schedule() {
    if (!playing || !session) return;
    timer = window.setTimeout(() => {
      timer = null;
      advance();
      if (playing) schedule();
    }, 4200);
  }

  function closeRules() {
    $("a2aRulesPanel").hidden = true;
    $("a2aRulesToggle").setAttribute("aria-expanded", "false");
  }
  $("a2aRulesToggle").addEventListener("click", () => {
    const open = $("a2aRulesPanel").hidden;
    if (open && playing) { pause(); render(); }
    $("a2aRulesPanel").hidden = !open;
    $("a2aRulesToggle").setAttribute("aria-expanded", String(open));
  });
  ["a2aRulesPanel", "a2aRulesToggle"].forEach(id => $(id).addEventListener("keydown", event => {
    if (event.key !== "Escape" || $("a2aRulesPanel").hidden) return;
    closeRules();
    $("a2aRulesToggle").focus?.();
  }));

  $("a2aPlay").addEventListener("click", () => {
    if (!session) return;
    if (playing) { pause(); render(); return; }
    if (current === session.stages.length - 1) current = revealed = -1;
    playing = true;
    advance();
    schedule();
  });
  $("a2aNext").addEventListener("click", () => { pause(); advance(); });
  $("a2aStages").addEventListener("click", event => {
    const button = event.target.closest("[data-stage]");
    const index = Number(button?.dataset.stage);
    if (!session || !button || !Number.isInteger(index) || index < 0 || index > revealed) return;
    pause(); current = index; render();
  });
  function selectEvidence(event) {
    const button = event.target.closest("[data-evidence]");
    if (!session || !button || !portfolio.candidates.some(row => row.id === button.dataset.evidence)) return;
    selectedCandidate = button.dataset.evidence;
    $("a2aEvidence").open = true;
    renderPlan();
    $("a2aEvidence").scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }
  $("a2aRound").addEventListener("click", selectEvidence);
  $("a2aAllocations").addEventListener("click", selectEvidence);
  $("a2aBudget").addEventListener("input", invalidate);
  $("a2aBudget").addEventListener("change", () => prepare());
  ["a2aActivity", "a2aDay"].forEach(id => $(id).addEventListener("change", () => prepare(true)));
  $("a2aConstraintRows").addEventListener("input", invalidate);
  $("a2aConstraintRows").addEventListener("change", event => {
    const input = event.target;
    const row = portfolio?.candidates.find(candidate => candidate.id === input.dataset.candidate);
    const field = input.dataset.field;
    if (!row || !["enabled", "maxAdditionalSpend", "maxAdditionalUnits"].includes(field)) return;
    row[field] = field === "enabled" ? input.checked : input.value.trim() === "" ? NaN : Number(input.value);
    prepare();
  });
  $("a2aReset").addEventListener("click", () => {
    $("a2aActivity").value = initialActivity;
    $("a2aDay").value = String(initialDay);
    $("a2aBudget").value = "20000";
    selectedCandidate = "";
    prepare(true, false);
  });
  $("a2aAuthorization").addEventListener("click", event => {
    if (!session || current !== session.stages.length - 1) { event.preventDefault(); return; }
    try {
      if (!window.AuthorizationStore) throw new Error("授权草稿存储未加载，请刷新页面后重试。");
      window.AuthorizationStore.saveDraft({ portfolio: sessionPortfolio, allocations: session.final.allocations, budget: sessionBudget });
      if (!window.AuthorizationStore.available()) {
        event.preventDefault();
        $("a2aDraftNote").textContent = "浏览器未能保存跨页草稿。请允许本地存储后重试，当前建议仍可查看。";
      }
    } catch (error) { event.preventDefault(); $("a2aDraftNote").textContent = error.message; }
  });
  window.addEventListener?.("pagehide", pause);
  $("a2aActivity").innerHTML = APP.activities.map(activity => `<option value="${escape(activity.id)}">${escape(activity.title)}</option>`).join("");
  $("a2aActivity").value = initialActivity;
  $("a2aDay").value = String(initialDay);
  prepare(true, false);
}());
