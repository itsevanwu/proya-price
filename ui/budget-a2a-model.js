/* Traceable negotiation simulation. Every proposal is measured by the shared
 * allocation engine; this module does not replace its optimizer or invent
 * channel-specific response estimates. */
(function () {
  "use strict";

  const MODEL = window.BudgetAllocationModel;
  if (!MODEL) throw new Error("预算协商所需的共同计算模型未加载。");
  const STEP = MODEL.step;
  const EPSILON = 1e-8;
  const number = value => Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
  const money = value => `¥${number(value)}`;
  const units = value => `${number(value)} 件`;
  const copy = allocations => ({ ...allocations });
  const same = (left, right, candidates) => candidates.every(row => left[row.id] === right[row.id]);

  function changesBetween(previous, next, candidates) {
    if (!previous) return [];
    return candidates.filter(row => previous[row.id] !== next[row.id]).map(row => ({
      id: row.id,
      channel: row.channel,
      before: previous[row.id],
      after: next[row.id],
      delta: next[row.id] - previous[row.id]
    }));
  }

  function totals(evaluation, budget) {
    return [
      { label: "追加投入", value: money(evaluation.spend), detail: "各渠道追加投放金额合计" },
      { label: "预计新增销量", value: units(evaluation.incrementalQuantity), detail: "相对原有四周销量基准的增量" },
      { label: "预计新增经营利润", value: money(evaluation.incrementalProfit), detail: "新增贡献减去本轮追加投放" },
      { label: "保留预算", value: money(budget - evaluation.spend), detail: "本轮预算上限减去建议投入" }
    ];
  }

  function changedEvidence(changes, evaluation) {
    return changes.slice().sort((left, right) => Math.abs(right.delta) - Math.abs(left.delta)).slice(0, 3).map(change => {
      const row = evaluation.rows.find(item => item.id === change.id);
      return {
        label: `${change.channel}追加预算`,
        value: `${money(change.before)} → ${money(change.after)}`,
        detail: `调整后预计新增 ${units(row.incrementalQuantity)}，新增经营利润 ${money(row.incrementalProfit)}`,
        candidateId: change.id
      };
    });
  }

  function openingChallenge({ changes, reference, final, budget }) {
    const donor = changes.filter(change => change.delta < 0).sort((a, b) => a.delta - b.delta)[0];
    const receiver = changes.filter(change => change.delta > 0).sort((a, b) => b.delta - a.delta)[0];
    if (donor && receiver) {
      return `为什么继续向${donor.channel}追加 ${money(donor.before)}？在同一 ${money(budget)} 预算上限下，建议将它降至 ${money(donor.after)}，将${receiver.channel}由 ${money(receiver.before)} 增至 ${money(receiver.after)}。完整新组合预计新增经营利润 ${money(final.evaluation.incrementalProfit)}，比历史比例多 ${money(final.profitGain)}；这项差额来自全部渠道调整。`;
    }
    if (donor) {
      const original = reference.rows.find(row => row.id === donor.id);
      return `为什么仍向${donor.channel}追加 ${money(donor.before)}？这一起点下，该渠道预计新增经营利润 ${money(original.incrementalProfit)}；建议调整为 ${money(donor.after)}。完整新组合投入 ${money(final.evaluation.spend)}，预计新增经营利润 ${money(final.evaluation.incrementalProfit)}，保留 ${money(final.unallocated)}。`;
    }
    return `建议按当前边际收益调整渠道配置。完整新组合投入 ${money(final.evaluation.spend)}，预计新增经营利润 ${money(final.evaluation.incrementalProfit)}，较历史比例增加 ${money(final.profitGain)}。`;
  }

  function capacityLimits({ portfolio, final }) {
    return final.evaluation.rows.filter(row => row.enabled).map(row => {
      const next = MODEL.evaluate({ portfolio, allocations: { ...final.allocations, [row.id]: row.spend + STEP } });
      const measured = next.rows.find(candidate => candidate.id === row.id);
      return !measured.feasible && measured.incrementalProfit > row.incrementalProfit + EPSILON
        ? { row, reason: measured.reason } : null;
    }).filter(Boolean);
  }

  function stage({ id, label, allocations, previous, portfolio, budget, messages, summary }) {
    const evaluation = MODEL.evaluate({ portfolio, allocations });
    if (!evaluation.feasible || evaluation.spend > budget + EPSILON) {
      throw new Error("协商提案超出预算或渠道约束，无法生成可执行方案。");
    }
    return {
      id, label, allocations: copy(allocations), evaluation, messages, summary,
      changes: changesBetween(previous, allocations, portfolio.candidates)
    };
  }

  // Move in 100-yuan steps toward the optimum. A transfer is atomic, so a
  // saturated budget never briefly overspends. Failed moves are never adopted.
  // Convex/non-concave custom responses can lack a monotone local path; in that
  // case the final global proposal is shown directly, without a fake midpoint.
  function intermediate({ portfolio, budget, start, target }) {
    let allocations = copy(start);
    let evaluation = MODEL.evaluate({ portfolio, allocations });
    const distance = portfolio.candidates.reduce((total, row) => total + Math.abs(target[row.id] - start[row.id]) / STEP, 0);
    const halfway = Math.floor(distance / 2);
    if (halfway < 1) return null;
    let moved = 0;

    while (moved < halfway) {
      const donors = portfolio.candidates.filter(row => allocations[row.id] > target[row.id]);
      const receivers = portfolio.candidates.filter(row => allocations[row.id] < target[row.id]);
      const proposals = [];
      donors.forEach(row => proposals.push({ ...allocations, [row.id]: allocations[row.id] - STEP }));
      if (evaluation.spend + STEP <= budget + EPSILON) {
        receivers.forEach(row => proposals.push({ ...allocations, [row.id]: allocations[row.id] + STEP }));
      }
      donors.forEach(donor => receivers.forEach(receiver => proposals.push({
        ...allocations,
        [donor.id]: allocations[donor.id] - STEP,
        [receiver.id]: allocations[receiver.id] + STEP
      })));
      let best = null;
      for (const proposed of proposals) {
        const measured = MODEL.evaluate({ portfolio, allocations: proposed });
        if (!measured.feasible || measured.spend > budget + EPSILON) continue;
        const improvement = measured.incrementalProfit - evaluation.incrementalProfit;
        if (improvement < -EPSILON || (improvement <= EPSILON && measured.spend > evaluation.spend + EPSILON)) continue;
        if (!best || measured.incrementalProfit > best.evaluation.incrementalProfit + EPSILON
          || (Math.abs(measured.incrementalProfit - best.evaluation.incrementalProfit) <= EPSILON
            && measured.spend < best.evaluation.spend)) {
          best = { allocations: proposed, evaluation: measured };
        }
      }
      if (!best) break;
      moved += portfolio.candidates.reduce((total, row) => total + Math.abs(best.allocations[row.id] - allocations[row.id]) / STEP, 0);
      allocations = best.allocations;
      evaluation = best.evaluation;
    }
    if (same(allocations, start, portfolio.candidates) || same(allocations, target, portfolio.candidates)) return null;
    return { allocations, evaluation };
  }

  function issuesFor({ portfolio, budget, reference, final }) {
    const changes = changesBetween(final.referenceAllocations, final.allocations, portfolio.candidates);
    if (!changes.length) return [];
    const issues = [];
    const donors = changes.filter(row => row.delta < 0).sort((a, b) => a.delta - b.delta);
    const receivers = changes.filter(row => row.delta > 0).sort((a, b) => b.delta - a.delta);
    if (donors.length && receivers.length) {
      const donor = donors[0];
      const receiver = receivers[0];
      issues.push({
        title: "沿用历史比例，还是重新分配？",
        detail: `${donor.channel}由 ${money(donor.before)} 调为 ${money(donor.after)}，${receiver.channel}由 ${money(receiver.before)} 调为 ${money(receiver.after)}；完整组合预计比历史比例多 ${money(final.profitGain)} 新增经营利润。`,
        candidateId: receiver.id
      });
    }
    if (final.evaluation.spend < reference.spend - EPSILON) {
      issues.push({
        title: "预算是否需要全部投入？",
        detail: `历史比例起点投入 ${money(reference.spend)}；最优对案投入 ${money(final.evaluation.spend)}、保留 ${money(final.unallocated)}，预计新增经营利润由 ${money(reference.incrementalProfit)} 变为 ${money(final.evaluation.incrementalProfit)}。预算 ${money(budget)} 是上限。`,
        ...(donors[0] ? { candidateId: donors[0].id } : {})
      });
    }
    for (const row of final.evaluation.rows) {
      if (issues.length >= 3) break;
      if (!row.enabled || row.spend === 0 || !changes.some(change => change.id === row.id)) continue;
      const next = MODEL.evaluate({ portfolio, allocations: { ...final.allocations, [row.id]: row.spend + STEP } });
      const measured = next.rows.find(candidate => candidate.id === row.id);
      if (measured.feasible || measured.incrementalProfit <= row.incrementalProfit + EPSILON) continue;
      issues.push({
        title: `${row.channel}还能继续追加吗？`,
        detail: `当前追加 ${money(row.spend)}、预计新增 ${units(row.incrementalQuantity)}；再加 ${money(STEP)} 将${measured.reason}。本轮追加投放上限 ${money(row.maxAdditionalSpend)}，新增可售量上限 ${units(row.maxAdditionalUnits)}。`,
        candidateId: row.id
      });
    }
    if (!issues.length) {
      issues.push({
        title: "历史比例起点是否已达到共同目标？",
        detail: `同一价格、成本与广告响应下，最优对案将新增经营利润由 ${money(reference.incrementalProfit)} 调整为 ${money(final.evaluation.incrementalProfit)}，投入由 ${money(reference.spend)} 调整为 ${money(final.evaluation.spend)}。`
      });
    }
    return issues;
  }

  function build({ portfolio, budget } = {}) {
    // Optimize first so malformed inputs follow the same validation rules and
    // final is the complete, unmodified result from the established tool.
    const final = MODEL.optimize({ portfolio, budget });
    const reference = final.referenceEvaluation;
    const candidates = portfolio.candidates;
    const issues = issuesFor({ portfolio, budget, reference, final });
    const consensus = same(final.referenceAllocations, final.allocations, candidates);
    const assumptions = [
      "本页为基于当前数据与响应模型的协商模拟，尚未连接两个独立运行的 Agent。",
      "双方共同目标：在预算与渠道约束内，提高预计新增经营利润；历史投放比例只作为待评估起点。",
      `沿用现有四周追加投放模型，价格与活动玩法固定，以 ${money(STEP)} 为一档比较；预算是上限，可保留余额。`,
      `各渠道共用广告弹性 ${number(portfolio.adElasticity)}；这是基于回流更新的规划假设，并非各渠道独立因果估计，也不是统计预测区间。`,
      "销量与投放基准来自各渠道最近四个完整可售周；成交价和单位变动成本沿用财务与市场的统一口径。",
      "新增经营利润等于新增销量乘以单位贡献，再减追加投放；原活动固定费用不重复扣除。"
    ];
    const conclusion = consensus
      ? `双方直接达成共识：历史比例起点已与最优方案一致，建议投入 ${money(final.evaluation.spend)}，预计新增经营利润 ${money(final.evaluation.incrementalProfit)}，保留 ${money(final.unallocated)}。`
      : `双方围绕共同利润目标收敛：建议投入 ${money(final.evaluation.spend)}，预计新增经营利润 ${money(final.evaluation.incrementalProfit)}，较历史比例起点增加 ${money(final.profitGain)}，保留 ${money(final.unallocated)}。`;
    if (consensus) {
      return {
        stages: [stage({
          id: "consensus", label: "直接达成共识", allocations: final.allocations, portfolio, budget,
          messages: [
            { agent: "market", kind: "提案", title: "历史比例形成待评估起点", body: "按历史投放比例形成待评估起点，并遵守本轮渠道上限与新增可售量约束。共同目标仍是提高新增经营利润。", evidence: totals(reference, budget) },
            { agent: "finance", kind: "共识", title: "当前配置与最优对案一致", body: `在当前价格、成本和渠道约束下，历史比例起点无需调整。核定投入 ${money(final.evaluation.spend)}，预计新增经营利润 ${money(final.evaluation.incrementalProfit)}，保留 ${money(final.unallocated)}。`, evidence: totals(final.evaluation, budget) }
          ], summary: conclusion
        })], final, reference, issues, conclusion, assumptions
      };
    }

    const allChanges = changesBetween(final.referenceAllocations, final.allocations, candidates);
    const stages = [stage({
      id: "opening", label: "双方提交初始提案", allocations: final.referenceAllocations, portfolio, budget,
      messages: [
        { agent: "market", kind: "提案", title: "按历史比例提出待评估起点", body: "按历史投放比例形成待评估起点。比例保留了原投放结构，但并不代表新增预算的最优去向；请财务按共同利润目标复核。", evidence: totals(reference, budget) },
        { agent: "finance", kind: "对案", title: "调整低效投入，提出最优对案", body: openingChallenge({ changes: allChanges, reference, final, budget }), evidence: [...changedEvidence(allChanges, final.evaluation), ...totals(final.evaluation, budget)] }
      ],
      summary: `当前展示历史比例待评估起点：投入 ${money(reference.spend)}，预计新增经营利润 ${money(reference.incrementalProfit)}。财务对案尚未全部采纳。`
    })];

    const partial = intermediate({ portfolio, budget, start: final.referenceAllocations, target: final.allocations });
    if (partial) {
      const changes = changesBetween(final.referenceAllocations, partial.allocations, candidates);
      const growing = changes.filter(change => change.delta > 0).sort((a, b) => b.delta - a.delta)[0];
      const focused = growing || changes.slice().sort((a, b) => a.delta - b.delta)[0];
      const focusedRow = partial.evaluation.rows.find(row => row.id === focused.id);
      const capacityEvidence = {
        label: `${focused.channel}新增可售量上限`, value: units(focusedRow.maxAdditionalUnits),
        detail: `当前预计新增 ${units(focusedRow.incrementalQuantity)}，未超过本轮可售量`, candidateId: focused.id
      };
      const question = growing
        ? `${focused.channel}由 ${money(focused.before)} 加到 ${money(focused.after)}，预计新增 ${units(focusedRow.incrementalQuantity)}。它的新增可售量上限是 ${units(focusedRow.maxAdditionalUnits)}，当前配置能承接吗？完整组合的利润改善了多少？`
        : `先将${focused.channel}由 ${money(focused.before)} 降至 ${money(focused.after)}。调整后预计新增 ${units(focusedRow.incrementalQuantity)}，本轮新增可售量上限 ${units(focusedRow.maxAdditionalUnits)}；保留这部分资金后，组合利润是否改善？`;
      stages.push(stage({
        id: "revision", label: "按证据调整部分预算", allocations: partial.allocations,
        previous: final.referenceAllocations, portfolio, budget,
        messages: [
          { agent: "market", kind: "修订", title: growing ? `${focused.channel}能承接这部分追加吗？` : `减少${focused.channel}投入后，收益如何？`, body: question, candidateId: focused.id, evidence: [...changedEvidence(changes, partial.evaluation), capacityEvidence] },
          { agent: "finance", kind: "回应", title: "可售量满足，利润已核定", body: `${focused.channel}预计新增 ${units(focusedRow.incrementalQuantity)}，低于或等于 ${units(focusedRow.maxAdditionalUnits)} 的可售量上限；该渠道预计新增经营利润 ${money(focusedRow.incrementalProfit)}。当前完整组合投入 ${money(partial.evaluation.spend)}，预计新增经营利润 ${money(partial.evaluation.incrementalProfit)}，较起点增加 ${money(partial.evaluation.incrementalProfit - reference.incrementalProfit)}。`, candidateId: focused.id, evidence: [...totals(partial.evaluation, budget), capacityEvidence] }
        ],
        summary: `部分调整后投入 ${money(partial.evaluation.spend)}，预计新增经营利润 ${money(partial.evaluation.incrementalProfit)}；所有渠道均满足本轮约束。`
      }));
    }

    const previous = stages[stages.length - 1].allocations;
    const accepted = allChanges.slice().sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 3)
      .map(change => `${change.channel}由 ${money(change.before)} 调为 ${money(change.after)}`).join("，");
    const limits = capacityLimits({ portfolio, final });
    const capacityNote = limits.length
      ? `${limits[0].row.channel}当前追加 ${money(limits[0].row.spend)}，预计新增 ${units(limits[0].row.incrementalQuantity)}；再加 ${money(STEP)} 会${limits[0].reason}，本轮在此停止追加。`
      : "各渠道预计新增销量均在本轮可售量内。";
    stages.push(stage({
      id: "agreement", label: "形成联合预算建议", allocations: final.allocations, previous, portfolio, budget,
      messages: [
        { agent: "market", kind: "共识", title: "接受渠道调整，确认承接范围", body: `相对历史比例起点，接受${accepted}。${capacityNote}完整组合预计新增 ${units(final.evaluation.incrementalQuantity)}。`, evidence: changedEvidence(allChanges, final.evaluation) },
        { agent: "finance", kind: "共识", title: "核定投入、利润与保留预算", body: `核定本轮投入 ${money(final.evaluation.spend)}，预计新增经营利润 ${money(final.evaluation.incrementalProfit)}，较历史比例增加 ${money(final.profitGain)}，保留 ${money(final.unallocated)}。${final.unallocated > EPSILON ? "预算是上限；在当前响应、预算档位与渠道约束下，保留这部分资金符合本轮利润目标。" : "本轮预算全部配置，参与渠道、投放上限与新增可售量均满足要求。"}`, evidence: totals(final.evaluation, budget) }
      ], summary: conclusion
    }));
    return { stages, final, reference, issues, conclusion, assumptions };
  }

  window.BudgetA2AModel = { build };
}());
