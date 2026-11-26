/* Budget planning view: fixed commercial terms, incremental advertising and profit. */
(function () {
  "use strict";
  const APP = window.APP_DATA;
  const MODEL = window.BudgetAllocationModel;
  const NAV = window.ScenarioNavigation;
  if (!APP || !MODEL) throw new Error("Budget planning data or model is missing.");
  const byId = id => document.getElementById(id);
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
  const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });
  const decimal = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
  const money = value => `¥${number.format(value)}`;
  const preciseMoney = value => `¥${Number(value).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const signedMoney = value => `${value > 0 ? "+" : value < 0 ? "−" : ""}¥${number.format(Math.abs(value))}`;
  const tone = value => value > 0.005 ? "tone-positive" : value < -0.005 ? "tone-negative" : "tone-muted";
  const activities = APP.activities || [];
  const initialActivity = NAV?.get().activityId || APP.meta.currentActivityId;
  let portfolio;
  let result;
  let selectedCandidate = "";

  function validateControls() {
    const raw = byId("budgetAmount").value.trim();
    const budget = Number(raw);
    if (!raw || !Number.isFinite(budget) || budget < 0 || budget > 100000 || budget % MODEL.step !== 0) {
      throw new Error("追加预算请输入 0–100,000 元之间、以 100 元为一档的金额。");
    }
    for (const candidate of portfolio.candidates) {
      if (!Number.isFinite(candidate.maxAdditionalSpend) || candidate.maxAdditionalSpend < 0
        || candidate.maxAdditionalSpend > 100000 || candidate.maxAdditionalSpend % MODEL.step !== 0) {
        throw new Error(`${candidate.channel}的追加投放上限需为 0–100,000 元之间的 100 元整数档。`);
      }
      if (!Number.isInteger(candidate.maxAdditionalUnits) || candidate.maxAdditionalUnits < 0) {
        throw new Error(`${candidate.channel}的新增可售量上限需为非负整数。`);
      }
    }
    return budget;
  }

  function rebuildPortfolio(keepConditions = true) {
    const previous = new Map((portfolio?.candidates || []).map(candidate => [candidate.id, candidate]));
    portfolio = MODEL.createPortfolio({
      activityId: byId("budgetActivity").value,
      asOf: Number(byId("budgetAsOf").value)
    });
    if (keepConditions) {
      portfolio.candidates.forEach(candidate => {
        const prior = previous.get(candidate.id);
        if (!prior) return;
        for (const key of ["enabled", "maxAdditionalSpend", "maxAdditionalUnits"]) candidate[key] = prior[key];
      });
    }
    if (!portfolio.candidates.some(candidate => candidate.id === selectedCandidate)) {
      selectedCandidate = portfolio.candidates.find(candidate => candidate.activityId === portfolio.activityId)?.id || portfolio.candidates[0]?.id;
    }
    if (NAV) NAV.set({ activityId: portfolio.activityId, productKey: portfolio.productKey });
    renderConditions();
    renderBasis();
    calculate();
  }

  function renderConditions() {
    byId("budgetConstraintRows").innerHTML = portfolio.candidates.map(candidate => `<tr>
      <td><input class="budget-checkbox" type="checkbox" data-budget-field="enabled" data-candidate-id="${escapeHtml(candidate.id)}" aria-label="${escapeHtml(candidate.channel)}参与预算分配"${candidate.enabled ? " checked" : ""}></td>
      <th scope="row">${escapeHtml(candidate.channel)}</th>
      <td><input class="budget-input" type="number" min="0" max="100000" step="100" value="${candidate.maxAdditionalSpend}" data-budget-field="maxAdditionalSpend" data-candidate-id="${escapeHtml(candidate.id)}" aria-label="${escapeHtml(candidate.channel)}追加投放上限，元"></td>
      <td><input class="budget-input" type="number" min="0" step="1" value="${candidate.maxAdditionalUnits}" data-budget-field="maxAdditionalUnits" data-candidate-id="${escapeHtml(candidate.id)}" aria-label="${escapeHtml(candidate.channel)}新增可售量上限，件"></td>
    </tr>`).join("");
  }

  function renderBasis() {
    byId("budgetBasisRows").innerHTML = portfolio.candidates.map(candidate => `<tr>
      <th scope="row">${escapeHtml(candidate.channel)}<small class="budget-cell-note">${escapeHtml(candidate.label)}</small></th>
      <td>${preciseMoney(candidate.price)}</td><td>${preciseMoney(candidate.unitVariableCost)}</td>
      <td>${decimal.format(candidate.baselineQuantity)} 件</td><td>${money(candidate.baselineSpend)}</td>
    </tr>`).join("");
    byId("budgetModelBasis").textContent = `销量与原投放基准均取各渠道最近 4 个完整可售周。广告弹性为 ${portfolio.adElasticity.toFixed(3)}，使用更新至 Day${portfolio.asOf} 的回流估计；投入增加 1%，销量约变化 ${portfolio.adElasticity.toFixed(3)}%。渠道销量差异已包含在各自基准中。`;
    byId("budgetCurveSelect").innerHTML = portfolio.candidates.map(candidate =>
      `<option value="${escapeHtml(candidate.id)}">${escapeHtml(candidate.channel)}</option>`
    ).join("");
    byId("budgetCurveSelect").value = selectedCandidate;
  }

  function renderSummary() {
    const evaluated = result.evaluation;
    byId("allocatedBudget").textContent = money(evaluated.spend);
    byId("incrementalProfit").textContent = signedMoney(evaluated.incrementalProfit);
    byId("profitGain").textContent = signedMoney(result.profitGain);
    byId("unallocatedBudget").textContent = money(result.unallocated);
    const used = evaluated.rows.filter(row => row.spend > 0);
    const strongest = used.slice().sort((a, b) => b.spend - a.spend).slice(0, 2).map(row => row.channel).join("、");
    byId("budgetSummary").textContent = evaluated.spend > 0
      ? `建议向 ${used.length} 个渠道追加 ${money(evaluated.spend)}，重点配置于${strongest}；预计新增经营利润 ${money(evaluated.incrementalProfit)}，较按原投放比例分配多 ${money(result.profitGain)}。${result.unallocated > 0 ? `其余 ${money(result.unallocated)} 保留，当前条件下继续投入不会提高组合利润。` : ""}`
      : "本轮建议保留全部预算：当前预算与分配条件下，没有能提高经营利润的可行追加投放。";
  }

  function renderAllocation() {
    const reference = new Map(result.referenceEvaluation.rows.map(row => [row.id, row]));
    const rows = result.evaluation.rows;
    const maxSpend = Math.max(100, ...rows.map(row => row.spend), ...result.referenceEvaluation.rows.map(row => row.spend));
    byId("budgetBars").innerHTML = rows.map(row => {
      const original = reference.get(row.id).spend;
      return `<div class="budget-bar-row${selectedCandidate === row.id ? " is-selected" : ""}">
        <button class="budget-bar-name" type="button" data-budget-candidate="${escapeHtml(row.id)}" aria-pressed="${selectedCandidate === row.id}"><strong>${escapeHtml(row.channel)}</strong><small>${row.enabled ? "查看利润响应" : "本轮未参与"}</small></button>
        <div class="budget-bar-pair">
          <div class="budget-bar-track" aria-label="按原投放比例 ${money(original)}"><span class="budget-bar-fill reference" style="width:${original / maxSpend * 100}%"></span></div><span class="budget-bar-value">${money(original)}</span>
          <div class="budget-bar-track" aria-label="建议追加 ${money(row.spend)}"><span class="budget-bar-fill recommended" style="width:${row.spend / maxSpend * 100}%"></span></div><span class="budget-bar-value recommended">${money(row.spend)}</span>
        </div>
      </div>`;
    }).join("");
    byId("budgetRows").innerHTML = rows.map(row => `<tr${selectedCandidate === row.id ? ' class="is-selected"' : ""}>
      <th scope="row"><button class="budget-channel-button" type="button" data-budget-candidate="${escapeHtml(row.id)}" aria-pressed="${selectedCandidate === row.id}">${escapeHtml(row.channel)}</button><small class="budget-cell-note">${escapeHtml(row.label)}</small></th>
      <td>${money(reference.get(row.id).spend)}</td><td class="budget-value">${money(row.spend)}</td>
      <td>${decimal.format(row.incrementalQuantity)} 件</td><td class="${tone(row.incrementalProfit)}">${signedMoney(row.incrementalProfit)}</td>
      <td class="${row.marginalProfit === null ? "tone-muted" : tone(row.marginalProfit)}">${row.marginalProfit === null ? row.enabled ? "已达分配上限" : "未参与" : signedMoney(row.marginalProfit)}</td>
    </tr>`).join("");
  }

  function renderCurve() {
    if (!result) return;
    const selected = result.evaluation.rows.find(row => row.id === selectedCandidate);
    const reference = result.referenceEvaluation.rows.find(row => row.id === selectedCandidate);
    if (!selected) return;
    byId("budgetCurveSelect").value = selectedCandidate;
    const points = MODEL.curve({ portfolio, candidateId: selectedCandidate, steps: 40 }).filter(point => point.feasible);
    // Include exact feasible allocation points so the markers always lie on the rendered line.
    points.push({ spend: selected.spend, incrementalProfit: selected.incrementalProfit },
      { spend: reference.spend, incrementalProfit: reference.incrementalProfit });
    points.sort((a, b) => a.spend - b.spend);
    const width = 680, height = 300, left = 77, right = 24, top = 25, bottom = 251;
    const maxX = Math.max(100, selected.maxAdditionalSpend);
    const profits = [0, ...points.map(point => point.incrementalProfit)];
    const minY = Math.min(...profits);
    const maxY = Math.max(100, ...profits);
    const padding = (maxY - minY) * 0.12;
    const low = minY < 0 ? minY - padding : 0;
    const high = maxY + padding;
    const x = value => left + value / maxX * (width - left - right);
    const y = value => bottom - (value - low) / (high - low) * (bottom - top);
    const svg = [`<title>${escapeHtml(selected.channel)}追加预算与新增经营利润</title>`];
    const feasibleEnd = Math.max(0, ...points.map(point => point.spend));
    if (feasibleEnd < maxX) {
      svg.push(`<rect x="${x(feasibleEnd)}" y="${top}" width="${x(maxX) - x(feasibleEnd)}" height="${bottom - top}" fill="#f3f4f7"/>`);
    }
    for (let i = 0; i <= 4; i += 1) {
      const value = low + (high - low) * i / 4;
      svg.push(`<line x1="${left}" x2="${width - right}" y1="${y(value)}" y2="${y(value)}" stroke="#e8ecf0"/>`);
      svg.push(`<text x="${left - 10}" y="${y(value) + 4}" text-anchor="end" fill="#7b8496" font-size="11">${number.format(value)}</text>`);
      const spend = maxX * i / 4;
      svg.push(`<text x="${x(spend)}" y="${bottom + 21}" text-anchor="middle" fill="#7b8496" font-size="11">${number.format(spend)}</text>`);
    }
    svg.push(`<line x1="${left}" x2="${width - right}" y1="${y(0)}" y2="${y(0)}" stroke="#b8c3cf" stroke-dasharray="4 4"/>`);
    svg.push(`<text x="${left}" y="13" fill="#7b8496" font-size="10">新增经营利润（元）</text><text x="${width - right}" y="${height - 7}" text-anchor="end" fill="#7b8496" font-size="10">追加投放（元）</text>`);
    if (points.length > 1) {
      const path = points.map((point, index) => `${index === 0 ? "M" : "L"}${x(point.spend).toFixed(2)},${y(point.incrementalProfit).toFixed(2)}`).join(" ");
      svg.push(`<path d="${path}" fill="none" stroke="#23785f" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`);
    }
    for (const [row, color, label, radius] of [[reference, "#9ca4b7", "原比例分配", 6], [selected, "#4f5bd5", "建议分配", 4.5]]) {
      svg.push(`<circle cx="${x(row.spend)}" cy="${y(row.incrementalProfit)}" r="${radius}" fill="#fff" stroke="${color}" stroke-width="2.5"><title>${label}：追加 ${money(row.spend)}，新增经营利润 ${money(row.incrementalProfit)}</title></circle>`);
    }
    byId("budgetCurve").innerHTML = svg.join("");
    byId("budgetCurveNote").textContent = selected.enabled
      ? `${selected.channel}：原比例追加 ${money(reference.spend)} → 建议追加 ${money(selected.spend)}。${selected.marginalProfit === null ? "已触及本轮分配上限。" : `在建议金额上再加 100 元，预计新增利润变化 ${signedMoney(selected.marginalProfit)}；全局分配还需比较其他渠道的机会。`}${feasibleEnd < maxX ? "灰色区域超出本轮分配约束。" : ""}`
      : `${selected.channel}本轮未参与分配；可在下方分配条件中重新启用。`;
  }

  function showError(error) {
    result = null;
    byId("budgetError").textContent = error.message || "请检查预算与分配条件后重新计算。";
    byId("budgetError").hidden = false;
    byId("budgetResults").hidden = true;
    if (byId("budgetAuthorizationLink")) byId("budgetAuthorizationLink").hidden = true;
  }

  function calculate() {
    try {
      const budget = validateControls();
      result = MODEL.optimize({ portfolio, budget });
      if (!result.evaluation.feasible || !result.referenceEvaluation.feasible) {
        throw new Error("当前条件没有形成有效的分配结果，请调整预算或分配上限。");
      }
      byId("budgetError").hidden = true;
      byId("budgetResults").hidden = false;
      if (byId("budgetAuthorizationLink")) byId("budgetAuthorizationLink").hidden = false;
      window.AuthorizationStore?.saveDraft({ portfolio, allocations: result.allocations, budget });
      window.AuthorizationContext?.refresh();
      renderSummary();
      renderAllocation();
      renderCurve();
    } catch (error) {
      showError(error);
    }
  }

  function selectCandidate(id) {
    if (!result || !portfolio.candidates.some(candidate => candidate.id === id)) return;
    selectedCandidate = id;
    renderAllocation();
    renderCurve();
  }

  byId("budgetActivity").innerHTML = activities.map(activity =>
    `<option value="${escapeHtml(activity.id)}">${escapeHtml(activity.title)}</option>`
  ).join("");
  byId("budgetActivity").value = initialActivity;
  byId("budgetAsOf").value = String(APP.executionForecastDemo.defaultObservedDays);
  byId("budgetAmount").addEventListener("change", calculate);
  byId("budgetRecalculate").addEventListener("click", calculate);
  for (const id of ["budgetActivity", "budgetAsOf"]) {
    byId(id).addEventListener("change", () => {
      try { rebuildPortfolio(); } catch (error) { showError(error); }
    });
  }
  byId("budgetReset").addEventListener("click", () => {
    byId("budgetActivity").value = initialActivity;
    byId("budgetAsOf").value = String(APP.executionForecastDemo.defaultObservedDays);
    byId("budgetAmount").value = "20000";
    selectedCandidate = "";
    try { rebuildPortfolio(false); } catch (error) { showError(error); }
  });
  byId("budgetConstraintRows").addEventListener("change", event => {
    const input = event.target;
    const candidate = portfolio.candidates.find(row => row.id === input.dataset.candidateId);
    const key = input.dataset.budgetField;
    if (!candidate || !["enabled", "maxAdditionalSpend", "maxAdditionalUnits"].includes(key)) return;
    candidate[key] = key === "enabled" ? input.checked : input.value.trim() === "" ? NaN : Number(input.value);
    calculate();
  });
  byId("budgetCurveSelect").addEventListener("change", () => selectCandidate(byId("budgetCurveSelect").value));
  for (const id of ["budgetBars", "budgetRows"]) {
    byId(id).addEventListener("click", event => {
      const button = event.target.closest("[data-budget-candidate]");
      if (button) selectCandidate(button.dataset.budgetCandidate);
    });
  }
  try { rebuildPortfolio(false); } catch (error) { showError(error); }
})();
