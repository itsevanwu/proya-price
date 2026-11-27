/* Local experiment design, approval and analysis.
 * historical() is a deterministic, unit-level fixture for the concept demo. It is
 * not a feed from a commerce platform. New experiments never receive its rows.
 * Inference uses randomization units, including non-buyers, not group totals.
 */
(function () {
  "use strict";
  const DAY = 86400000;
  const EPS = 1e-6;
  const STATES = ["draft", "pending", "authorized", "start_pending", "running", "completed", "stopped"];
  const copy = value => JSON.parse(JSON.stringify(value));
  const finite = value => typeof value === "number" && Number.isFinite(value);
  const near = (a, b) => Math.abs(a - b) <= 1e-5 * Math.max(1, Math.abs(a), Math.abs(b));
  const sum = values => values.reduce((a, b) => a + b, 0);
  const groupNames = ["A", "B"];
  let serial = 0;

  function dateTime(value, label = "日期") {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error(`${label}须为 YYYY-MM-DD 格式。`);
    const time = Date.parse(`${value}T00:00:00Z`);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== value || value.startsWith("0000")) throw new Error(`${label}无效。`);
    return time;
  }
  function addDays(date, days) { return new Date(dateTime(date) + days * DAY).toISOString().slice(0, 10); }
  function nonnegative(value, label, positive = false) {
    if (!finite(value) || (positive ? value <= 0 : value < 0)) throw new Error(`${label}须为${positive ? "正" : "非负"}有限数值。`);
    return value;
  }
  function integer(value, label, min = 0, max = Number.MAX_SAFE_INTEGER) {
    if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${label}须为 ${min} 至 ${max} 的整数。`);
    return value;
  }

  function sampleSize({ variance, minAbsoluteEffect, allocationB = 0.5 } = {}) {
    nonnegative(variance, "历史方差", true);
    nonnegative(minAbsoluteEffect, "最小可检测差异", true);
    if (!finite(allocationB) || allocationB < 0.1 || allocationB > 0.9) throw new Error("B 组分流比例须在 10% 至 90% 之间。");
    const factor = (1.96 + 0.8416) ** 2 * variance / minAbsoluteEffect ** 2;
    const total = Math.ceil(factor / (allocationB * (1 - allocationB)));
    const targets = { A: Math.ceil(total * (1 - allocationB)), B: Math.ceil(total * allocationB) };
    return { nPerArm: Math.ceil(2 * factor), targets, total: targets.A + targets.B, confidence: 0.95, power: 0.8 };
  }

  function sourceActivity(id) {
    const app = window.APP_DATA;
    const activity = app?.activities?.find(row => row.id === id);
    if (!activity) throw new Error("未找到对应活动。");
    const product = activity.categoryRows.find(row => String(row.mainCode || row.key) === "10015006") || activity.categoryRows[0];
    const costs = window.MarketScenarioUtils?.activityCosts(activity, product);
    if (!costs?.valid) throw new Error("活动的统一财务成本尚未就绪。");
    const price = Number(activity.calculationRecords?.[0]?.extremeFinalPrice);
    if (!(price > 0)) throw new Error("活动缺少有效成交价。");
    return { activity, product, costs, price };
  }

  function variant(source, label) {
    return {
      label, sourceActivityId: source.activity.id, price: source.price,
      unitVariableCost: source.costs.unitVariableCost, fixedCost: source.costs.fixedCost,
      mechanic: source.activity.calculationRecords?.[0]?.playNames?.join(" + ") || source.activity.title
    };
  }

  function deriveDesign(input) {
    const design = copy(input);
    const power = sampleSize({ variance: design.estimatedVariance, minAbsoluteEffect: design.mde, allocationB: design.allocationB });
    design.targetPerArm = power.nPerArm;
    design.targetByArm = power.targets;
    design.totalDays = design.enrollmentDays + design.observationDays;
    design.endDate = addDays(design.startDate, design.totalDays - 1);
    design.expectedParticipants = Math.round(design.expectedDailyUsers * design.testFraction * design.enrollmentDays);
    design.fixedCost = (1 - design.allocationB) * design.variants.A.fixedCost + design.allocationB * design.variants.B.fixedCost;
    design.plannedExpense = design.fixedCost + design.adCostPerUser * design.expectedParticipants;
    return design;
  }

  function validateDesign(design) {
    if (!design || !["price", "activity"].includes(design.type)) throw new Error("请选择调价实验或活动实验。");
    if (typeof design.name !== "string" || !design.name.trim()) throw new Error("请填写实验名称。");
    if (design.unit !== "user") throw new Error("本页按稳定用户随机分组；门店或地区实验须使用对应聚类分析。");
    dateTime(design.startDate, "开始日期");
    integer(design.enrollmentDays, "入组周期", 1, 90);
    integer(design.observationDays, "完整观察期", 1, 90);
    nonnegative(design.expectedDailyUsers, "每日符合条件的用户数", true);
    if (!finite(design.testFraction) || design.testFraction <= 0 || design.testFraction > 1) throw new Error("实验参与比例须大于 0 且不超过 100%。");
    nonnegative(design.businessThreshold, "推广业务门槛");
    nonnegative(design.budget, "实验费用上限");
    nonnegative(design.maxLoss, "累计亏损边界");
    integer(design.stockLimit, "实验供货上限", 1);
    nonnegative(design.priceFloor, "批准价格下限", true);
    nonnegative(design.adCostPerUser, "每位入组用户广告费用");
    const source = sourceActivity(design.activityId);
    if (design.channel !== source.activity.channel || design.productKey !== String(source.product.mainCode || source.product.key)) throw new Error("实验商品、渠道与选定活动不一致。");
    for (const name of groupNames) {
      const row = design.variants?.[name];
      if (!row || typeof row.mechanic !== "string" || !row.mechanic.trim()) throw new Error(`${name} 组缺少玩法说明。`);
      nonnegative(row.price, `${name} 组价格`, true);
      nonnegative(row.unitVariableCost, `${name} 组单位成本`);
      nonnegative(row.fixedCost, `${name} 组固定费用`);
      const base = sourceActivity(row.sourceActivityId);
      if (base.activity.channel !== design.channel) throw new Error("A/B 两组须属于同一批准渠道。");
      if (!near(row.unitVariableCost, base.costs.unitVariableCost) || !near(row.fixedCost, base.costs.fixedCost)) throw new Error(`${name} 组成本须使用对应活动的统一财务口径。`);
      if (row.price < design.priceFloor) throw new Error(`${name} 组价格低于实验批准价格下限。`);
    }
    if (design.type === "price" && (design.variants.A.mechanic !== design.variants.B.mechanic
      || design.variants.A.sourceActivityId !== design.variants.B.sourceActivityId
      || design.variants.A.unitVariableCost !== design.variants.B.unitVariableCost)) throw new Error("调价实验须保持两组玩法与单位成本一致。");
    const expected = deriveDesign(design);
    for (const field of ["targetPerArm", "totalDays", "endDate", "expectedParticipants", "fixedCost", "plannedExpense"]) {
      if (typeof expected[field] === "number" ? !near(expected[field], design[field]) : expected[field] !== design[field]) throw new Error("实验设计的样本、日期或费用摘要已过期，请重新保存草稿。");
    }
    if (JSON.stringify(expected.targetByArm) !== JSON.stringify(design.targetByArm)) throw new Error("目标样本与分流比例不一致。");
    return design;
  }

  function designCheck(design) {
    validateDesign(design);
    const reasons = [];
    if (design.expectedParticipants * (1 - design.allocationB) < design.targetByArm.A
      || design.expectedParticipants * design.allocationB < design.targetByArm.B) reasons.push("预计入组量不足以达到目标样本，请增加参与比例或入组周期。");
    if (design.plannedExpense > design.budget + EPS) reasons.push("预计广告与固定费用超过实验费用上限。");
    if (design.type === "price" && design.variants.A.price === design.variants.B.price) reasons.push("调价实验的 A/B 价格相同，请明确待检验差异。");
    if (design.type === "activity" && design.variants.A.price === design.variants.B.price
      && design.variants.A.mechanic === design.variants.B.mechanic) reasons.push("尚未选择不同的候选活动玩法。");
    return { allowed: !reasons.length, reasons };
  }

  function createDraft({ activityId = window.APP_DATA?.meta?.currentActivityId, type = "price", today = "2026-10-21", id } = {}) {
    dateTime(today);
    const source = sourceActivity(activityId);
    const a = variant(source, "A · 原方案");
    let b = variant(source, "B · 候选方案");
    if (type === "price") b.price = Math.round(source.price * 0.95 * 100) / 100;
    if (type === "activity") {
      const alternative = window.APP_DATA.activities.find(row => row.channel === source.activity.channel && row.id !== activityId);
      if (alternative) b = variant(sourceActivity(alternative.id), "B · 候选活动");
    }
    const design = deriveDesign({
      name: `${source.activity.channel}${type === "price" ? "价格调整" : "活动玩法"}实验`,
      type, activityId, productKey: String(source.product.mainCode || source.product.key),
      productLabel: source.product.product || "红宝石面霜", channel: source.activity.channel,
      unit: "user", testFraction: 0.2, allocationB: 0.5, expectedDailyUsers: 5000,
      startDate: today, enrollmentDays: 14, observationDays: 7,
      estimatedVariance: 1500, mde: 2, businessThreshold: 2,
      budget: 15000, maxLoss: 10000, stockLimit: 5000,
      priceFloor: Math.floor(Math.min(a.price, b.price) * 0.95),
      adCostPerUser: 0.6, variants: { A: a, B: b }
    });
    validateDesign(design);
    return { id: id || `exp-${today}-${++serial}`, version: 1, status: "draft", design,
      approval: null, pending: null, startApproval: null, rollout: null,
      records: [], asOfDay: 0, audit: [], source: "local-draft" };
  }

  function validateExperiment(experiment, lock = true) {
    if (!experiment || typeof experiment.id !== "string" || !STATES.includes(experiment.status)) throw new Error("实验记录或状态无效。");
    integer(experiment.version, "实验版本", 1);
    validateDesign(experiment.design);
    if (!Array.isArray(experiment.records) || !Array.isArray(experiment.audit)) throw new Error("实验缺少数据与操作记录。");
    if (lock) {
      for (const snapshot of [experiment.pending, experiment.approval, experiment.startApproval].filter(Boolean)) {
        if (snapshot.version !== experiment.version || JSON.stringify(snapshot.design) !== JSON.stringify(experiment.design)) throw new Error("实验规则与批准快照不一致；请复制为新实验后重新审批。");
      }
      if (["authorized", "start_pending", "running", "completed", "stopped"].includes(experiment.status) && !experiment.approval) throw new Error("实验状态缺少对应的范围授权。");
      if (["running", "completed"].includes(experiment.status) && !experiment.startApproval) throw new Error("实验尚未获准启动。");
    }
    return experiment;
  }

  function updateDraft(experiment, patch = {}) {
    validateExperiment(experiment);
    if (experiment.status !== "draft") throw new Error("已提交或启动的实验不可原地改动，请复制为新实验。");
    const next = copy(experiment);
    next.design = deriveDesign({ ...next.design, ...copy(patch), variants: {
      A: { ...next.design.variants.A, ...patch.variants?.A },
      B: { ...next.design.variants.B, ...patch.variants?.B }
    } });
    validateDesign(next.design);
    next.version += 1;
    next.approval = next.pending = next.startApproval = next.rollout = null;
    next.records = [];
    next.asOfDay = 0;
    return next;
  }

  function copyDraft(experiment, { today = "2026-10-21", type = experiment.design.type, id } = {}) {
    validateExperiment(experiment);
    const next = createDraft({ activityId: experiment.design.activityId, type, today, id });
    if (type === experiment.design.type) {
      next.design = deriveDesign({ ...copy(experiment.design), startDate: today, name: `${experiment.design.name} · 新实验` });
    }
    next.parentExperimentId = experiment.id;
    next.audit = [{ action: "copy", at: today, note: "由已有实验复制设计；回流、审批与结论未沿用。" }];
    return next;
  }

  function normalCdf(value) {
    const x = Math.abs(value);
    const t = 1 / (1 + 0.2316419 * x);
    const density = Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
    const tail = density * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return value >= 0 ? 1 - tail : tail;
  }

  function validateRows(experiment, records, { financialThroughDay = Infinity } = {}) {
    const d = experiment.design;
    if (!Array.isArray(records) || records.length > 100000) throw new Error("回流须为不超过 100000 行的用户级记录。");
    const ids = new Set();
    records.forEach((row, index) => {
      const prefix = `第 ${index + 1} 条回流`;
      if (!row || typeof row.userId !== "string" || !row.userId || ids.has(row.userId)) throw new Error(`${prefix}的用户标识缺失或重复。`);
      ids.add(row.userId);
      if (!groupNames.includes(row.assignedGroup)) throw new Error(`${prefix}缺少 A/B 随机分组。`);
      if (row.designVersion !== experiment.version) throw new Error(`${prefix}的设计版本与批准版本不一致。`);
      integer(row.enrolledDay, `${prefix}入组日`, 1, d.enrollmentDays);
      if (row.observationDays !== d.observationDays || row.matureDay !== row.enrolledDay + d.observationDays) throw new Error(`${prefix}未采用相同的完整观察窗口。`);
      if (typeof row.complete !== "boolean") throw new Error(`${prefix}缺少数据完整性标记。`);
      // adSpend is a one-off, attributed acquisition expense incurred on the
      // enrollment day. It is not future seven-day advertising expenditure.
      nonnegative(row.adSpend, `${prefix}入组时广告费用`);
      if (row.matureDay > financialThroughDay) return;
      for (const key of ["grossQuantity", "refundQuantity", "quantity"]) integer(row[key], `${prefix}${key}`);
      for (const key of ["grossRevenue", "refundRevenue", "revenue", "merchandiseCost", "adSpend", "fixedCostAllocation", "refundHandlingCost", "cost"]) nonnegative(row[key], `${prefix}${key}`);
      const v = d.variants[row.assignedGroup];
      if (row.refundQuantity > row.grossQuantity || row.quantity !== row.grossQuantity - row.refundQuantity
        || !near(row.grossRevenue, v.price * row.grossQuantity)
        || !near(row.refundRevenue, v.price * row.refundQuantity)
        || !near(row.revenue, row.grossRevenue - row.refundRevenue)
        || !near(row.merchandiseCost, v.unitVariableCost * row.quantity)) throw new Error(`${prefix}的净销量、退款、成交价或商品成本口径不一致。`);
      if (!near(row.fixedCostAllocation, v.fixedCost / d.expectedParticipants)) throw new Error(`${prefix}的固定费用未按批准计划分摊。`);
      const cost = row.merchandiseCost + row.adSpend + row.fixedCostAllocation + row.refundHandlingCost;
      if (!near(row.cost, cost)) throw new Error(`${prefix}的费用合计不一致，广告及固定费用只能计入一次。`);
    });
    return records;
  }

  function groupSummary(rows, assigned, finalFixedCost = null) {
    const n = rows.length;
    const allocated = sum(rows.map(row => row.fixedCostAllocation));
    const fee = finalFixedCost === null ? allocated : finalFixedCost;
    const correctionPerUser = n ? (fee - allocated) / n : 0;
    const profitValues = rows.map(row => row.revenue - row.cost - correctionPerUser);
    const profit = n ? sum(profitValues) : -fee;
    const mean = n ? profit / n : null;
    const variance = n > 1 ? sum(profitValues.map(value => (value - mean) ** 2)) / (n - 1) : null;
    const totals = {};
    for (const key of ["quantity", "revenue", "cost", "grossQuantity", "refundQuantity", "grossRevenue", "refundRevenue", "merchandiseCost", "adSpend", "fixedCostAllocation", "refundHandlingCost"]) totals[key] = sum(rows.map(row => row[key]));
    totals.cost += fee - allocated;
    totals.fixedCostAllocation = fee;
    return { n, assigned, ...totals, profit, mean, variance, fixedCostFinalized: finalFixedCost !== null,
      margin: totals.revenue > EPS ? profit / totals.revenue : null };
  }

  function effectOf(groups) {
    const a = groups.A, b = groups.B;
    if (!a.n || !b.n) return { difference: null, relativeLift: null, se: null, lower: null, upper: null };
    const difference = b.mean - a.mean;
    const relativeLift = Math.abs(a.mean) > 1e-6 ? difference / Math.abs(a.mean) : null;
    const se = a.n >= 30 && b.n >= 30 ? Math.sqrt(a.variance / a.n + b.variance / b.n) : null;
    return { difference, relativeLift, se, lower: se === null ? null : difference - 1.96 * se, upper: se === null ? null : difference + 1.96 * se };
  }

  function analyze(experiment, { day = experiment.asOfDay, records = experiment.records } = {}) {
    validateExperiment(experiment, false);
    const d = experiment.design;
    integer(experiment.asOfDay, "回流截止日", 0, d.totalDays);
    integer(day, "查看日", 0, Math.min(d.totalDays, experiment.asOfDay));
    const quality = [];
    const flag = (key, label, status, detail) => quality.push({ key, label, status, detail });
    let ruleError = "", dataError = "";
    const visible = Array.isArray(records) ? records.filter(row => row && row.enrolledDay <= day) : records;
    try {
      validateExperiment(experiment);
      if (visible?.length && !experiment.startApproval) throw new Error("尚未获准启动，不能分析已执行回流。");
    } catch (error) { ruleError = error.message; }
    try { validateRows(experiment, visible, { financialThroughDay: day }); } catch (error) { dataError = error.message; }
    flag("rules", "批准版本与分组规则", ruleError ? "fail" : ["running", "completed", "stopped"].includes(experiment.status) ? "pass" : "pending", ruleError || "A/B 价格、玩法、分流和观察期按同一版本锁定。");
    // A broken input never becomes a statistical result by silently dropping rows.
    const usable = dataError ? [] : visible;
    const assigned = usable.filter(row => row.enrolledDay <= day);
    const mature = assigned.filter(row => row.matureDay <= day && row.complete);
    const expectedMature = assigned.filter(row => row.matureDay <= day);
    const counts = Object.fromEntries(groupNames.map(group => [group, assigned.filter(row => row.assignedGroup === group).length]));
    const finalFees = day === d.totalDays && assigned.length > 0 && mature.length === assigned.length;
    const finalFee = group => finalFees ? d.variants[group].fixedCost * (group === "A" ? 1 - d.allocationB : d.allocationB) : null;
    const groups = Object.fromEntries(groupNames.map(group => [group, groupSummary(mature.filter(row => row.assignedGroup === group), counts[group], finalFee(group))]));
    const effect = effectOf(groups);
    const n = assigned.length;
    const z = n ? (counts.B - n * d.allocationB) / Math.sqrt(n * d.allocationB * (1 - d.allocationB)) : null;
    const p = z === null ? null : Math.max(0, Math.min(1, 2 * (1 - normalCdf(Math.abs(z)))));
    const srm = { z, p, threshold: 0.001, observedA: counts.A, observedB: counts.B, expectedB: d.allocationB, failed: p !== null && p < 0.001 };
    const sampleReached = groups.A.n >= d.targetByArm.A && groups.B.n >= d.targetByArm.B;
    const periodComplete = day >= d.totalDays;
    const progress = { assigned: n, mature: mature.length, targetTotal: d.targetByArm.A + d.targetByArm.B,
      targetByArm: copy(d.targetByArm), sampleReached,
      ratio: Math.min(1, Math.min(groups.A.n / d.targetByArm.A, groups.B.n / d.targetByArm.B)),
      elapsedDays: day, totalDays: d.totalDays, periodComplete };
    flag("srm", "随机分组比例", !n ? "pending" : srm.failed ? "fail" : "pass", !n ? "等待用户入组。" : `A ${counts.A} 人 / B ${counts.B} 人；SRM 检验 p=${p < 0.001 ? "<0.001" : p.toFixed(3)}。`);
    flag("completeness", "订单与退款完整性", dataError || expectedMature.length !== mature.length ? "fail" : n ? "pass" : "pending", dataError || (expectedMature.length !== mature.length ? "已到观察期的用户仍有缺失回流，暂不形成经营结论。" : "完整记录含未购买用户；净额已扣除同窗口退款。"));
    flag("window", "相同观察窗口", dataError ? "fail" : mature.length ? "pass" : "pending", `每位用户完整观察 ${d.observationDays} 天；未成熟用户不进入效果均值与区间。`);
    flag("sample", "成熟样本进度", sampleReached ? "pass" : "pending", `A ${groups.A.n}/${d.targetByArm.A}，B ${groups.B.n}/${d.targetByArm.B}；按成熟用户计。`);
    flag("period", "预设实验周期", periodComplete ? "pass" : "pending", periodComplete ? "入组期与最后一批用户观察期均已结束。" : "每日差异仅用于查看进展，不提前宣布胜出。");
    const incurredExpense = assigned.length ? d.fixedCost + sum(assigned.map(row => row.adSpend)) : 0;
    const grossQuantity = groups.A.grossQuantity + groups.B.grossQuantity;
    const totalProfit = groups.A.profit + groups.B.profit;
    // All acquisition expense is paid when users enter. The contribution from
    // immature windows is not yet counted, so this is a conservative cash-like
    // loss check until their complete outcomes arrive; no future sales leak in.
    const observedProfit = groups.A.revenue + groups.B.revenue - groups.A.merchandiseCost - groups.B.merchandiseCost
      - groups.A.refundHandlingCost - groups.B.refundHandlingCost - incurredExpense;
    const boundaries = [];
    if (incurredExpense > d.budget + EPS) boundaries.push("实验费用超过批准上限");
    if (grossQuantity > d.stockLimit) boundaries.push("发货数量超过供货上限");
    if (observedProfit < -d.maxLoss - EPS) boundaries.push("已回流贡献扣除已发生费用后跌破亏损边界");
    flag("guardrails", "预算、供货与亏损边界", boundaries.length ? "fail" : n ? "pass" : "pending", boundaries.join("；") || "广告在入组时发生；亏损检查扣除整笔固定费用及全部已发生广告费，未成熟收入暂不计入。");
    let decision = { key: "empty", label: "等待实验回流", detail: "设计审批通过并启动后，导入用户级回流再分析。" };
    if (quality.some(row => row.status === "fail")) decision = { key: "invalid", label: "先处理数据或边界问题", detail: "当前结果不可用于推广判断，请查看质量与授权边界检查。" };
    else if (n) {
      if (experiment.status === "stopped") decision = { key: "stopped", label: "实验已停止", detail: "停止后的回流用于复盘；不据此直接批准推广。" };
      else if (!periodComplete || experiment.status !== "completed") decision = { key: "running", label: "继续观察，尚未形成结论", detail: "需按预设周期完成实验及退款观察，再判断推广。" };
      else if (!sampleReached || effect.lower === null) decision = { key: "inconclusive", label: "证据不足", detail: "成熟样本尚未达到预设目标，保留原方案或另行设计实验。" };
      else if (effect.lower >= d.businessThreshold) decision = { key: "supported", label: "支持提交推广审批", detail: "95% 区间下限达到推广业务门槛；推广范围仍需单独审批。" };
      else if (effect.upper < d.businessThreshold) decision = { key: "not_met", label: "未达到推广标准", detail: "当前证据不支持达到预设的最低利润改善要求。" };
      else decision = { key: "inconclusive", label: "证据不足", detail: "效果区间跨越推广业务门槛，暂不能确认值得推广。" };
    }
    const daily = [];
    for (let current = 1; current <= day; current += 1) {
      const returned = usable.filter(row => row.matureDay <= current && row.complete);
      const pair = Object.fromEntries(groupNames.map(group => [group, groupSummary(returned.filter(row => row.assignedGroup === group), 0,
        current === d.totalDays ? finalFee(group) : null)]));
      const value = effectOf(pair);
      daily.push({ day: current, nA: pair.A.n, nB: pair.B.n, ...value,
        profitA: pair.A.profit, profitB: pair.B.profit, quantityA: pair.A.quantity, quantityB: pair.B.quantity,
        revenueA: pair.A.revenue, revenueB: pair.B.revenue });
    }
    decision.canRollout = decision.key === "supported";
    return { groups, effect, quality, decision, daily, progress, day, totalDays: d.totalDays, srm,
      incurredExpense, grossQuantity, totalProfit, observedProfit, fixedCostFinalized: finalFees,
      businessThreshold: d.businessThreshold };
  }

  function snapshot(experiment, today, approver = "经营负责人") {
    return { version: experiment.version, design: copy(experiment.design), at: today, approver };
  }
  function assertState(experiment, statuses, verb) {
    if (!statuses.includes(experiment.status)) throw new Error(`当前状态不能${verb}。`);
  }
  function assertDesignReady(experiment) {
    const checked = designCheck(experiment.design);
    if (!checked.allowed) throw new Error(checked.reasons.join("；"));
  }
  function validateRollout(experiment, payload, today) {
    if (!payload) throw new Error("请填写推广范围。");
    nonnegative(payload.budget, "推广预算", true);
    integer(payload.days, "推广周期", 1, 365);
    integer(payload.audience, "推广用户数", 1);
    const startDate = payload.startDate || today;
    dateTime(startDate, "推广开始日期");
    if (today && dateTime(startDate) < dateTime(today)) throw new Error("推广开始日期不可早于申请日期。");
    const endDate = addDays(startDate, payload.days - 1);
    if (payload.endDate && payload.endDate !== endDate) throw new Error("推广结束日期与批准周期不一致。");
    return { budget: payload.budget, days: payload.days, audience: payload.audience, startDate, endDate,
      channel: experiment.design.channel, productKey: experiment.design.productKey,
      variant: copy(experiment.design.variants.B), experimentId: experiment.id, version: experiment.version };
  }

  function transition(experiment, action, payload = {}, today = "2026-10-21") {
    validateExperiment(experiment);
    dateTime(today);
    const next = copy(experiment);
    let note = "";
    switch (action) {
      case "submit":
        assertState(next, ["draft"], "提交审批"); assertDesignReady(next);
        if (dateTime(today) > dateTime(next.design.startDate)) throw new Error("实验开始日期已过，请先调整草稿日期。");
        next.pending = snapshot(next, today, payload.approver); next.status = "pending"; note = "提交实验范围、A/B 方案和停止条件审批。"; break;
      case "approve":
        assertState(next, ["pending"], "批准范围"); assertDesignReady(next);
        if (!next.pending) throw new Error("缺少待审批设计快照。");
        next.approval = snapshot(next, today, payload.approver); next.pending = null; next.status = "authorized"; note = "批准固定实验版本；启动仍需单独审批。"; break;
      case "reject":
        assertState(next, ["pending", "start_pending"], "退回");
        next.status = "draft"; next.pending = next.approval = next.startApproval = next.rollout = null;
        next.records = []; next.asOfDay = 0; note = payload.reason || "退回草稿，重新提交范围审批。"; break;
      case "requestStart":
        assertState(next, ["authorized"], "申请启动"); assertDesignReady(next);
        if (dateTime(today) < dateTime(next.design.startDate) || dateTime(today) > dateTime(addDays(next.design.startDate, next.design.enrollmentDays - 1))) throw new Error("当前日期不在批准的入组期内。");
        next.pending = snapshot(next, today, payload.approver); next.status = "start_pending"; note = "申请按批准规则启动实验。"; break;
      case "approveStart":
        assertState(next, ["start_pending"], "批准启动"); assertDesignReady(next);
        if (!next.pending) throw new Error("缺少启动申请快照。");
        if (dateTime(today) < dateTime(next.design.startDate) || dateTime(today) > dateTime(addDays(next.design.startDate, next.design.enrollmentDays - 1))) throw new Error("当前日期不在批准的入组期内。");
        next.startApproval = snapshot(next, today, payload.approver); next.pending = null; next.status = "running";
        note = "已记录启动批准，等待执行回流；未向外部平台发送操作。"; break;
      case "ingest": {
        assertState(next, ["running", "stopped"], "导入回流");
        if (!next.startApproval) throw new Error("须先获准启动实验，才可导入执行回流。");
        integer(payload.asOfDay, "回流截止日", 0, next.design.totalDays);
        const maximum = Math.max(0, Math.min(next.design.totalDays, Math.floor((dateTime(today) - dateTime(next.design.startDate)) / DAY) + 1));
        if (payload.asOfDay > maximum) throw new Error("回流截止日不能超过当前日期。");
        validateRows(next, payload.records);
        if (payload.records.some(row => row.enrolledDay > payload.asOfDay || (row.complete && row.matureDay > payload.asOfDay))) throw new Error("导入快照包含截止日之后的入组或成熟结果。");
        const incoming = new Map(payload.records.map(row => [row.userId, row]));
        for (const row of next.records) {
          const update = incoming.get(row.userId);
          if (!update) throw new Error("完整回流快照不可遗漏已入组用户，请包含未购买和未成熟用户。");
          if (update.assignedGroup !== row.assignedGroup || update.enrolledDay !== row.enrolledDay) throw new Error("已入组用户不可更换分组或入组日期。");
        }
        if (next.status === "stopped") {
          const stoppedDay = Math.floor((dateTime(next.stoppedAt, "停止日期") - dateTime(next.design.startDate)) / DAY) + 1;
          if (payload.records.some(row => row.enrolledDay > stoppedDay)) throw new Error("已停止实验只接收停止前入组用户的观察回流，不新增入组。");
        }
        if (payload.asOfDay < next.asOfDay) throw new Error("回流截止日不可倒退；查看历史请使用分析日滑块。");
        next.records = copy(payload.records); next.asOfDay = payload.asOfDay;
        note = `导入 ${next.records.length} 条用户记录，替换本次完整回流快照。`; break;
      }
      case "complete":
        assertState(next, ["running"], "完成实验");
        if (dateTime(today) < dateTime(next.design.endDate) || next.asOfDay < next.design.totalDays) throw new Error("尚未到预设结束日期或完整回流截止日。");
        next.status = "completed"; note = "按预设周期结束；结论仍须通过数据与样本检查。"; break;
      case "stop":
        assertState(next, ["authorized", "start_pending", "running"], "停止实验");
        next.status = "stopped"; next.stoppedAt = today; next.pending = null; note = payload.reason || "停止新增入组，保留原分组并继续接收观察回流。"; break;
      case "requestRollout": {
        assertState(next, ["completed"], "申请推广");
        const result = analyze(next);
        if (result.decision.key !== "supported") throw new Error("当前实验结果尚不支持推广审批。");
        if (next.rollout?.status === "approved") throw new Error("已有批准推广范围；修改范围须发起新的推广申请。");
        if (next.rollout?.status === "pending") throw new Error("已有待审批推广申请，请先撤回或退回后再调整范围。");
        next.rollout = { status: "pending", scope: validateRollout(next, payload, today), requestedAt: today,
          evidence: { day: next.asOfDay, effect: copy(result.effect), nA: result.groups.A.n, nB: result.groups.B.n },
          design: copy(next.design), requestedScope: validateRollout(next, payload, today), approvedAt: null, approver: null };
        next.businessDecision = null;
        note = "提交具体推广预算、周期与对象审批。"; break;
      }
      case "approveRollout":
        assertState(next, ["completed"], "批准推广");
        if (next.rollout?.status !== "pending" || JSON.stringify(next.rollout.design) !== JSON.stringify(next.design)
          || next.rollout.scope.version !== next.version
          || JSON.stringify(next.rollout.requestedScope) !== JSON.stringify(next.rollout.scope)) throw new Error("推广申请或实验依据已发生变化，请重新提交。");
        if (analyze(next).decision.key !== "supported") throw new Error("当前实验依据不支持推广。");
        validateRollout(next, next.rollout.scope);
        if (dateTime(today) > dateTime(next.rollout.scope.startDate)) throw new Error("推广申请开始日期已过，请退回后重新提交具体周期。");
        next.rollout.status = "approved"; next.rollout.approvedAt = today; next.rollout.approver = payload.approver || "经营负责人";
        note = "记录具体推广范围的批准；尚未向外部平台发布。"; break;
      case "rejectRollout":
        if (next.rollout?.status !== "pending") throw new Error("没有待审批的推广申请。");
        next.rollout.status = "rejected"; next.rollout.reason = payload.reason || "保留原方案，暂不推广。";
        note = next.rollout.reason; break;
      case "keepControl":
        assertState(next, ["completed"], "记录经营决策");
        if (next.rollout?.status === "approved") throw new Error("已有已批准推广范围，不能通过保留原方案静默撤回。");
        if (next.rollout?.status === "pending") throw new Error("请先退回待审批推广申请，再记录保留原方案。");
        next.businessDecision = { action: "keepControl", at: today, note: payload.reason || "保留 A 组原方案。" };
        note = next.businessDecision.note; break;
      default: throw new Error("未知实验操作。");
    }
    next.audit.push({ action, at: today, note, version: next.version });
    validateExperiment(next);
    return next;
  }

  function random(seed) {
    let state = seed >>> 0;
    return () => { state = (1664525 * state + 1013904223) >>> 0; return state / 4294967296; };
  }

  function historical() {
    let experiment = createDraft({ activityId: window.APP_DATA.activities[0].id, type: "price", today: "2026-09-01", id: "exp-price-history-202609" });
    // Both prices are explicit experimental treatments; only B is changed.
    experiment.design = deriveDesign({ ...experiment.design, name: "红宝石面霜 · 调价效果验证",
      expectedDailyUsers: 12000 / (0.2 * 14), variants: {
        A: { ...experiment.design.variants.A }, B: { ...experiment.design.variants.B, price: experiment.design.variants.A.price - 10 }
      } });
    for (const action of ["submit", "approve", "requestStart", "approveStart"]) experiment = transition(experiment, action, {}, "2026-09-01");
    const outcome = random(817349), assignment = random(55011);
    const records = [];
    // Block randomization keeps assignment independent of all purchase draws.
    // Each record is a fixed seven-day observation, including zero purchases.
    for (let i = 0; i < 6000; i += 1) {
      const labels = assignment() < 0.5 ? ["A", "B"] : ["B", "A"];
      for (const group of labels) {
        const v = experiment.design.variants[group];
        const enrolledDay = 1 + Math.floor(i * 14 / 6000);
        const bought = outcome() < (group === "A" ? 0.14 : 0.205);
        const grossQuantity = bought ? (outcome() < 0.1 ? 2 : 1) : 0;
        const refundQuantity = grossQuantity && outcome() < 0.04 ? grossQuantity : 0;
        const quantity = grossQuantity - refundQuantity;
        const merchandiseCost = quantity * v.unitVariableCost;
        const adSpend = experiment.design.adCostPerUser;
        const fixedCostAllocation = v.fixedCost / experiment.design.expectedParticipants;
        const refundHandlingCost = refundQuantity * 2.5;
        records.push({ userId: `h-${records.length + 1}`, assignedGroup: group,
          designVersion: experiment.version, enrolledDay, observationDays: 7, matureDay: enrolledDay + 7, complete: true,
          grossQuantity, refundQuantity, quantity, grossRevenue: grossQuantity * v.price,
          refundRevenue: refundQuantity * v.price, revenue: quantity * v.price,
          merchandiseCost, adSpend, fixedCostAllocation, refundHandlingCost,
          cost: merchandiseCost + adSpend + fixedCostAllocation + refundHandlingCost });
      }
    }
    experiment = transition(experiment, "ingest", { records, asOfDay: 21 }, "2026-09-21");
    experiment = transition(experiment, "complete", {}, "2026-09-21");
    experiment.source = "deterministic-unit-fixture";
    return experiment;
  }

  window.ExperimentModel = { createDraft, historical, updateDraft, copyDraft, transition,
    analyze, sampleSize, validateDesign, validateExperiment, validateRows, designCheck,
    preflight: experiment => { validateExperiment(experiment); return designCheck(experiment.design); }, addDays };
})();
