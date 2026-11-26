/* Additional advertising allocation at fixed activity prices and mechanics.
 * Market history supplies the four-week baseline; the execution model supplies
 * a shared advertising elasticity. This normalized response is a planning
 * assumption, not a channel-specific causal fit to these weekly histories.
 */
(function () {
  "use strict";

  const APP = window.APP_DATA;
  const MARKET = APP && APP.marketAgentDemo;
  const UTILS = window.MarketScenarioUtils;
  const ADAPTER = window.EXECUTION_FORECAST_ADAPTER;
  if (!APP || !MARKET || !UTILS || !ADAPTER) {
    throw new Error("预算分配所需的市场、财务或执行模型未加载。");
  }

  const STEP = 100;
  const MAX_BUDGET = 100000;
  const TOLERANCE = 1e-8;
  const PRODUCT_KEY = "10015006";
  const sum = values => values.reduce((total, value) => total + value, 0);
  const productKey = product => String(product.key || product.mainCode || product.materialNo || product.unifiedCode || "");
  const finite = value => typeof value === "number" && Number.isFinite(value);
  const numericValue = value => {
    if (typeof value === "number") return value;
    return Number(String(value ?? "").replace(/[^0-9.-]/g, ""));
  };

  function validatePortfolio(portfolio) {
    if (!portfolio || !Array.isArray(portfolio.candidates) || !finite(portfolio.adElasticity)) {
      throw new TypeError("预算组合缺少有效候选项或广告弹性。");
    }
    const ids = new Set();
    portfolio.candidates.forEach(candidate => {
      if (!candidate || typeof candidate.id !== "string" || !candidate.id || ids.has(candidate.id)) {
        throw new TypeError("预算候选项必须具有唯一的渠道标识。");
      }
      ids.add(candidate.id);
      if (!finite(candidate.price) || candidate.price <= 0
        || !finite(candidate.unitVariableCost) || candidate.unitVariableCost < 0
        || !finite(candidate.baselineQuantity) || candidate.baselineQuantity < 0
        || !finite(candidate.baselineSpend) || candidate.baselineSpend <= 0
        || !finite(candidate.maxAdditionalSpend) || candidate.maxAdditionalSpend < 0
        || !finite(candidate.maxAdditionalUnits) || candidate.maxAdditionalUnits < 0
        || typeof candidate.enabled !== "boolean") {
        throw new TypeError(`渠道 ${candidate.id} 的价格、成本、市场基准或分配条件无效。`);
      }
    });
    return portfolio;
  }

  function normalizeBudget(budget) {
    if (!finite(budget) || budget < 0 || budget > MAX_BUDGET) {
      throw new RangeError(`预算须为 0 至 ${MAX_BUDGET} 元之间的有限数值。`);
    }
    return Math.floor(budget / STEP) * STEP;
  }

  function createPortfolio({ activityId, asOf = 3 } = {}) {
    if (!Number.isInteger(asOf) || asOf < 0 || asOf > 7) {
      throw new RangeError("回流时间须为第 0 至 7 天。");
    }
    const activities = APP.activities || [];
    const selectedId = activityId ?? APP.meta?.currentActivityId ?? activities[0]?.id;
    const selected = activities.find(activity => activity.id === selectedId);
    if (!selected) throw new RangeError("未找到所选活动。");
    const selectedProduct = (selected.categoryRows || []).find(product => productKey(product) === PRODUCT_KEY);
    if (!selectedProduct) throw new Error("所选活动没有可用于预算分配的商品。");
    const fitted = ADAPTER.calculate({ actuals: ADAPTER.createActuals(), asOf });
    const adElasticity = fitted.parameters.adElasticity;
    const candidates = MARKET.stores.map(store => {
      // One candidate per independent store. A selected alternative replaces
      // that store's activity; it must never create another copy of its demand.
      const activity = store.channel === selected.channel
        ? selected : activities.find(item => item.id === store.activityId);
      if (!activity) throw new Error(`渠道 ${store.channel} 缺少关联活动。`);
      const product = (activity.categoryRows || []).find(item => productKey(item) === PRODUCT_KEY);
      if (!product) throw new Error(`活动 ${activity.id} 缺少对应商品。`);
      const series = (MARKET.salesSeries || []).find(item => item.storeId === store.storeId && String(item.mainCode) === PRODUCT_KEY);
      if (!series) throw new Error(`渠道 ${store.channel} 缺少商品销售记录。`);
      const fullWeekIndexes = (series.availableDays || [])
        .map((availableDays, index) => Number(availableDays) === 7 ? index : -1)
        .filter(index => index >= 0).slice(-4);
      if (fullWeekIndexes.length !== 4) throw new Error(`渠道 ${store.channel} 需要四个完整可售周。`);
      const quantities = fullWeekIndexes.map(index => Number(series.unitsSold[index]));
      const spends = fullWeekIndexes.map(index => Number(series.adSpend[index]));
      if (quantities.some(value => !Number.isFinite(value) || value < 0)
        || spends.some(value => !Number.isFinite(value) || value < 0)) {
        throw new Error(`渠道 ${store.channel} 的销售或广告记录无效。`);
      }
      const record = activity.calculationRecords?.[0];
      const recordedPrice = numericValue(record?.extremeFinalPrice ?? record?.results?.["极限最终到手价"]);
      const price = recordedPrice > 0 ? recordedPrice : numericValue(product.standardPrice || product.retailPrice);
      const costs = UTILS.activityCosts(activity, product, record);
      if (!costs.valid) throw new Error(`活动 ${activity.id} 缺少统一成本口径。`);
      const baselineSpend = sum(spends);
      return {
        id: store.storeId,
        channel: store.channel,
        label: activity.title,
        activityId: activity.id,
        productKey: PRODUCT_KEY,
        price,
        unitVariableCost: costs.unitVariableCost,
        fixedCost: costs.fixedCost,
        baselineQuantity: sum(quantities),
        baselineSpend,
        maxAdditionalSpend: Math.floor(baselineSpend / STEP) * STEP,
        maxAdditionalUnits: 200,
        enabled: true
      };
    });
    const portfolio = {
      activityId: selected.id,
      productKey: PRODUCT_KEY,
      productLabel: selectedProduct.product || selectedProduct.series || PRODUCT_KEY,
      horizonWeeks: 4,
      asOf,
      adElasticity,
      candidates,
      defaultBudget: 20000
    };
    return validatePortfolio(portfolio);
  }

  function response(candidate, spend, elasticity) {
    // Normalize to the current market baseline. Channel and price differences
    // are already in this baseline and the activity's unit contribution.
    const quantity = candidate.baselineQuantity * Math.exp(elasticity * Math.log1p(spend / candidate.baselineSpend));
    const incrementalQuantity = quantity - candidate.baselineQuantity;
    const revenueIncrement = candidate.price * incrementalQuantity;
    const contributionIncrement = (candidate.price - candidate.unitVariableCost) * incrementalQuantity;
    const incrementalProfit = contributionIncrement - spend;
    if (![quantity, incrementalQuantity, revenueIncrement, contributionIncrement, incrementalProfit].every(Number.isFinite)) {
      throw new RangeError(`渠道 ${candidate.id} 的市场响应超出可计算范围。`);
    }
    const reasons = [];
    if (!candidate.enabled && spend > 0) reasons.push("渠道未参与分配");
    if (spend > candidate.maxAdditionalSpend + TOLERANCE) reasons.push("超过追加投放上限");
    if (incrementalQuantity > candidate.maxAdditionalUnits + TOLERANCE) reasons.push("超过新增可售量上限");
    return {
      spend, quantity, incrementalQuantity, revenueIncrement,
      contributionIncrement, incrementalProfit,
      feasible: reasons.length === 0,
      reason: reasons.join("；")
    };
  }

  function evaluate({ portfolio, allocations = {} }) {
    validatePortfolio(portfolio);
    if (!allocations || typeof allocations !== "object" || Array.isArray(allocations)) {
      throw new TypeError("追加预算须以渠道标识到金额的映射提供。");
    }
    const knownIds = new Set(portfolio.candidates.map(candidate => candidate.id));
    Object.keys(allocations).forEach(id => {
      if (!knownIds.has(id)) throw new RangeError(`未知预算渠道：${id}`);
      const spend = allocations[id];
      if (!finite(spend) || spend < 0 || Math.abs(spend / STEP - Math.round(spend / STEP)) > TOLERANCE) {
        throw new RangeError(`渠道 ${id} 的追加预算须为非负的 ${STEP} 元整数倍。`);
      }
    });
    const rows = portfolio.candidates.map(candidate => {
      const spend = Object.prototype.hasOwnProperty.call(allocations, candidate.id) ? allocations[candidate.id] : 0;
      const current = response(candidate, spend, portfolio.adElasticity);
      const next = response(candidate, spend + STEP, portfolio.adElasticity);
      return {
        ...candidate,
        ...current,
        marginalProfit: current.feasible && next.feasible ? next.incrementalProfit - current.incrementalProfit : null
      };
    });
    return {
      rows,
      spend: sum(rows.map(row => row.spend)),
      incrementalQuantity: sum(rows.map(row => row.incrementalQuantity)),
      incrementalProfit: sum(rows.map(row => row.incrementalProfit)),
      feasible: rows.every(row => row.feasible),
      violations: rows.filter(row => !row.feasible).map(row => ({ id: row.id, reason: row.reason }))
    };
  }

  function optionsFor(candidate, elasticity, budget) {
    const maxSlots = candidate.enabled ? Math.floor(Math.min(candidate.maxAdditionalSpend, budget) / STEP) : 0;
    const options = [];
    for (let slots = 0; slots <= maxSlots; slots++) {
      const result = response(candidate, slots * STEP, elasticity);
      if (result.feasible) options.push({ slots, profit: result.incrementalProfit });
    }
    return options;
  }

  function referenceAllocation({ portfolio, budget }) {
    validatePortfolio(portfolio);
    const normalizedBudget = normalizeBudget(budget);
    const candidates = portfolio.candidates;
    const caps = candidates.map(candidate => {
      const options = optionsFor(candidate, portfolio.adElasticity, normalizedBudget);
      return options[options.length - 1].slots;
    });
    const slots = Array(candidates.length).fill(0);
    let remaining = Math.min(normalizedBudget / STEP, sum(caps));
    let active = candidates.map((_, index) => index).filter(index => caps[index] > 0);
    // Capped proportional apportionment. It retains the original spend weights,
    // redistributes capacity blocked by a planning condition, then rounds by
    // largest remainder. Profit does not influence this comparison allocation.
    while (remaining > 0 && active.length) {
      const totalWeight = sum(active.map(index => candidates[index].baselineSpend));
      const quota = new Map(active.map(index => [index, remaining * candidates[index].baselineSpend / totalWeight]));
      const capped = active.filter(index => quota.get(index) >= caps[index]);
      if (capped.length) {
        capped.forEach(index => {
          slots[index] = caps[index];
          remaining -= caps[index];
        });
        const cappedSet = new Set(capped);
        active = active.filter(index => !cappedSet.has(index));
      } else {
        active.forEach(index => {
          slots[index] = Math.floor(quota.get(index));
          remaining -= slots[index];
        });
        active.sort((left, right) =>
          (quota.get(right) - Math.floor(quota.get(right))) - (quota.get(left) - Math.floor(quota.get(left))) || left - right);
        for (const index of active) {
          if (remaining <= 0) break;
          if (slots[index] < caps[index]) {
            slots[index]++;
            remaining--;
          }
        }
        break;
      }
    }
    return Object.fromEntries(candidates.map((candidate, index) => [candidate.id, slots[index] * STEP]));
  }

  function optimize({ portfolio, budget }) {
    validatePortfolio(portfolio);
    const normalizedBudget = normalizeBudget(budget);
    const capacity = normalizedBudget / STEP;
    let profits = new Float64Array(capacity + 1).fill(-Infinity);
    profits[0] = 0;
    const choices = [];
    // Multiple-choice knapsack: each candidate contributes one feasible spend
    // level. This enumerates the entire 100-yuan grid, including zero spend.
    portfolio.candidates.forEach(candidate => {
      const options = optionsFor(candidate, portfolio.adElasticity, normalizedBudget);
      const next = new Float64Array(capacity + 1).fill(-Infinity);
      const selected = new Int32Array(capacity + 1).fill(-1);
      for (let used = 0; used <= capacity; used++) {
        if (!Number.isFinite(profits[used])) continue;
        for (const option of options) {
          const target = used + option.slots;
          if (target > capacity) break;
          const profit = profits[used] + option.profit;
          if (profit > next[target] + TOLERANCE) {
            next[target] = profit;
            selected[target] = option.slots;
          }
        }
      }
      choices.push(selected);
      profits = next;
    });
    let bestSpend = 0;
    for (let used = 1; used <= capacity; used++) {
      // Traversing ascending spend also selects the cheaper tied optimum.
      if (profits[used] > profits[bestSpend] + TOLERANCE) bestSpend = used;
    }
    const allocations = Object.fromEntries(portfolio.candidates.map(candidate => [candidate.id, 0]));
    let cursor = bestSpend;
    for (let index = portfolio.candidates.length - 1; index >= 0; index--) {
      const slots = choices[index][cursor];
      allocations[portfolio.candidates[index].id] = slots * STEP;
      cursor -= slots;
    }
    const evaluation = evaluate({ portfolio, allocations });
    const referenceAllocations = referenceAllocation({ portfolio, budget: normalizedBudget });
    const referenceEvaluation = evaluate({ portfolio, allocations: referenceAllocations });
    return {
      allocations,
      evaluation,
      unallocated: budget - evaluation.spend,
      referenceAllocations,
      referenceEvaluation,
      profitGain: evaluation.incrementalProfit - referenceEvaluation.incrementalProfit
    };
  }

  function curve({ portfolio, candidateId, steps = 30 }) {
    validatePortfolio(portfolio);
    const candidate = portfolio.candidates.find(item => item.id === candidateId);
    if (!candidate) throw new RangeError(`未知预算渠道：${candidateId}`);
    if (!Number.isInteger(steps) || steps < 1 || steps > 1000) {
      throw new RangeError("曲线分段数须为 1 至 1000 的整数。");
    }
    // A continuous response view, separate from the optimizer's 100-yuan grid.
    const spends = candidate.maxAdditionalSpend === 0
      ? [0] : Array.from({ length: steps + 1 }, (_, index) => candidate.maxAdditionalSpend * index / steps);
    return spends.map(spend => {
      const result = response(candidate, spend, portfolio.adElasticity);
      return {
        spend,
        incrementalProfit: result.incrementalProfit,
        incrementalQuantity: result.incrementalQuantity,
        feasible: result.feasible
      };
    });
  }

  window.BudgetAllocationModel = {
    step: STEP,
    createPortfolio,
    evaluate,
    referenceAllocation,
    optimize,
    curve
  };
}());
