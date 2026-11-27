/* Pure calculations for the market response decision workflow. */
(function () {
  "use strict";

  const FEATURE_LABELS = {
    sku_id: "商品差异（SKU）", store_id: "渠道销售单元", week_index: "时间趋势",
    season_sin: "季节项（sin）", season_cos: "季节项（cos）", promo_flag: "促销",
    synthetic_event_flag: "活动节点", preprice_demand_index: "定价前需求信号",
    log_ad: "广告投入（对数）", log_competitor: "竞品相对价格（对数）",
    log_price: "本品相对价格（对数）"
  };

  // Missing numeric values are never treated as zero; a genuine zero is valid.
  function numeric(value) {
    if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
    if (typeof value === "string" && !value.trim()) return null;
    const result = Number(value);
    return Number.isFinite(result) ? result : null;
  }

  function selectedSet(ids) {
    return Array.isArray(ids) ? new Set(ids.map(String)) : null;
  }

  function matches(row, skuSet, storeSet, skuKey) {
    return (!skuSet || skuSet.has(String(row[skuKey])))
      && (!storeSet || storeSet.has(String(row.storeId)));
  }

  function metrics(rows, modelKey, split) {
    const sample = rows.filter(row => row.split === split).map(row => ({
      actual: numeric(row.actualUnits), predicted: numeric(row.predictions?.[modelKey])
    })).filter(row => row.actual !== null && row.predicted !== null);
    if (!sample.length) return null;
    let absoluteError = 0, squaredError = 0, signedError = 0, actualTotal = 0;
    sample.forEach(row => {
      const error = row.predicted - row.actual;
      absoluteError += Math.abs(error);
      squaredError += error * error;
      signedError += error;
      actualTotal += Math.abs(row.actual);
    });
    return {
      n: sample.length,
      mae: absoluteError / sample.length,
      rmse: Math.sqrt(squaredError / sample.length),
      wape: actualTotal > 0 ? absoluteError / actualTotal : null,
      bias: signedError / sample.length
    };
  }

  function modelAssessment(data, skuIds, storeIds) {
    const skuSet = selectedSet(skuIds), storeSet = selectedSet(storeIds);
    const metadata = data?.modelExports;
    const rows = (metadata?.predictions || []).filter(row => matches(row, skuSet, storeSet, "productKey"));
    const models = (metadata?.models || []).map(model => ({
      key: model.key, label: model.label || model.key,
      train: metrics(rows, model.key, "train"),
      validation: metrics(rows, model.key, "validation"),
      test: metrics(rows, model.key, "test")
    }));
    // Test results are reported for a held-out check, never used for selection.
    const preferred = models.filter(model => numeric(model.validation?.wape) !== null)
      .reduce((best, model) => !best || model.validation.wape < best.validation.wape ? model : best, null);
    return { models, preferred };
  }

  function featureLabel(key, labels) {
    return key === "sku_id" || key === "store_id"
      ? FEATURE_LABELS[key] : labels?.[key] || FEATURE_LABELS[key] || key;
  }

  function shapAssessment(data, skuIds, storeIds, sampleId) {
    const shap = data?.shap;
    const skuSet = selectedSet(skuIds), storeSet = selectedSet(storeIds);
    const rows = (shap?.rowsData || []).filter(row => matches(row, skuSet, storeSet, "skuId"));
    const latestWeek = rows.reduce((latest, row) => String(row.week || "") > latest ? String(row.week) : latest, "");
    const selected = rows.find(row => row.sampleId === sampleId)
      || rows.find(row => row.sampleId === data?.source?.exampleSampleId)
      || rows.find(row => String(row.week || "") === latestWeek) || null;
    const features = [...new Set([...(shap?.features || []), ...rows.flatMap(row => Object.keys(row.contributions || {}))])];
    const importance = features.map(key => {
      const values = rows.map(row => numeric(row.contributions?.[key])).filter(value => value !== null);
      return { key, label: featureLabel(key, shap?.labels),
        value: values.length ? values.reduce((sum, value) => sum + Math.abs(value), 0) / values.length : null };
    }).filter(item => item.value !== null).sort((a, b) => b.value - a.value);
    const contributions = Object.entries(selected?.contributions || {}).map(([key, value]) => ({
      key, label: featureLabel(key, shap?.labels), value: numeric(value)
    })).filter(item => item.value !== null);
    const positive = contributions.filter(item => item.value > 0)
      .reduce((best, item) => !best || item.value > best.value ? item : best, null);
    const negative = contributions.filter(item => item.value < 0)
      .reduce((best, item) => !best || item.value < best.value ? item : best, null);
    const priceContribution = numeric(selected?.contributions?.log_price);
    const base = numeric(selected?.baseLogUnits), smear = numeric(selected?.smearingFactor);
    return {
      rows, n: rows.length, selected, importance, positive, negative, priceContribution,
      priceMultiplier: priceContribution === null ? null : Math.exp(priceContribution),
      baseUnits: base === null || smear === null || smear <= 0 ? null : Math.exp(base) * smear,
      predictedUnits: numeric(selected?.predictedUnits)
    };
  }

  function validElasticity(row) {
    return row && [row.elasticity, row.lower, row.upper].every(value => numeric(value) !== null)
      && Number(row.lower) <= Number(row.upper);
  }

  function elasticityAssessment(data, skuIds) {
    const requested = Array.isArray(skuIds) ? [...new Set(skuIds.map(String))]
      : (data?.products || []).map(product => String(product.skuId));
    const products = new Map((data?.products || []).map(product => [String(product.skuId), product]));
    const estimates = data?.elasticities || [];
    const missingSKU = [];
    const profiles = [];
    requested.forEach(skuId => {
      const product = products.get(skuId);
      if (!product) { missingSKU.push(skuId); return; }
      const dmlRow = estimates.find(row => row.model === "dml" && String(row.skuId) === skuId);
      const olsRow = estimates.find(row => row.model === "controlled_sku" && String(row.skuId) === skuId);
      const dml = validElasticity(dmlRow) ? dmlRow : null;
      const ols = validElasticity(olsRow) ? olsRow : null;
      if (!dml || !ols) missingSKU.push(skuId);
      profiles.push({
        product, dml, ols,
        responseToOnePercent: dml ? 1.01 ** Number(dml.elasticity) - 1 : null,
        directionAgreement: dml && ols ? Math.sign(Number(dml.elasticity)) === Math.sign(Number(ols.elasticity)) : null,
        intervalCrossesZero: dml ? Number(dml.lower) <= 0 && Number(dml.upper) >= 0 : null
      });
    });
    // SKU estimates pool channels; a channel filter cannot create new estimates.
    return { profiles, missingSKU };
  }

  // Apply the financial gate to a demand estimate at the SAME candidate price.
  // The gate uses whole units from requiredSalesForMargin; a fractional forecast
  // below that threshold must not pass merely because its unrounded margin does.
  function withMarginThreshold(row, costs, targetMargin, utils) {
    const threshold = utils.requiredSalesForMargin(row.price, costs, targetMargin);
    const requiredSales = numeric(threshold?.requiredSales);
    const financeFeasible = threshold?.feasible === true && requiredSales !== null && requiredSales >= 0;
    const pointPass = financeFeasible && row.quantity >= requiredSales;
    const intervalPass = financeFeasible && row.quantityLow >= requiredSales;
    return { ...row, requiredSales: financeFeasible ? requiredSales : null, financeFeasible, pointPass, intervalPass,
      status: row.change === 0 ? "当前价" : !financeFeasible ? "目标不可达"
        : intervalPass ? "参数区间达标" : pointPass ? "点估计达标" : "未达标" };
  }

  function bestProfit(rows) {
    return rows.filter(row => row.pointPass).reduce((best, row) => {
      if (!best || row.profit > best.profit + 1e-8) return row;
      if (Math.abs(row.profit - best.profit) <= 1e-8 && Math.abs(row.change) < Math.abs(best.change)) return row;
      return best;
    }, null);
  }

  function bestDemand(rows) {
    return rows.filter(row => row.pointPass).reduce((best, row) => {
      if (!best || row.quantity > best.quantity) return row;
      if (row.quantity === best.quantity) {
        if (row.profit > best.profit + 1e-8) return row;
        if (Math.abs(row.profit - best.profit) <= 1e-8 && Math.abs(row.change) < Math.abs(best.change)) return row;
      }
      return best;
    }, null);
  }

  function comparePrices(inputs, options = {}) {
    const { utils = window.MarketScenarioUtils, changes = [-0.1, -0.05, 0, 0.05, 0.1],
      targetMargin = 0.4, maxPriceChange = 0.2, extraPrices = [] } = options;
    const unavailable = error => ({ baseline: null, rows: [], recommended: null, error });
    if (!utils || typeof utils.calculateAtPrice !== "function" || typeof utils.requiredSalesForMargin !== "function") {
      return unavailable("缺少价格响应或财务门槛计算方法");
    }
    if (!inputs || !Array.isArray(changes) || !Array.isArray(extraPrices)) return unavailable("缺少有效的情景输入或候选价格");
    const reference = numeric(inputs.reference), weeklyUnits = numeric(inputs.baselineWeeklyUnits);
    const horizon = numeric(inputs.horizonWeeks), unitCost = numeric(inputs.marketUnitVariableCost);
    const fixedCost = numeric(inputs.fixedCost), margin = numeric(targetMargin), domain = numeric(maxPriceChange);
    const coefficient = numeric(inputs.fitted?.elasticity), lower = numeric(inputs.fitted?.lower), upper = numeric(inputs.fitted?.upper);
    if (reference === null || reference <= 0 || weeklyUnits === null || weeklyUnits < 0
      || horizon === null || horizon <= 0 || unitCost === null || unitCost < 0 || fixedCost === null || fixedCost < 0
      || margin === null || domain === null || domain < 0 || domain >= 1
      || coefficient === null || lower === null || upper === null || lower > upper
      || coefficient < lower || coefficient > upper) {
      return unavailable("价格、销量基线、弹性区间、成本、周期或调价范围缺失或无效");
    }
    const costUnit = numeric(inputs.costs?.unitVariableCost ?? inputs.costs?.total);
    const costFixed = numeric(inputs.costs?.fixedCost);
    if (inputs.costs?.valid === false || costUnit === null || costFixed === null
      || Math.abs(costUnit - unitCost) > 1e-8 || Math.abs(costFixed - fixedCost) > 1e-8) {
      return unavailable("销量响应与财务门槛必须使用同一套有效成本");
    }
    if ((inputs.lastFour != null && !Array.isArray(inputs.lastFour))
      || (Array.isArray(inputs.lastFour) && inputs.lastFour.some(row => !row || numeric(row.price) === null || Number(row.price) <= 0
      || numeric(row.unitsSold) === null || Number(row.unitsSold) < 0))) {
      return unavailable("最近销量记录中存在缺失或无效价格与销量");
    }
    const costs = { ...inputs.costs, unitVariableCost: unitCost, fixedCost };
    const calculationInputs = { ...inputs, reference, baselineWeeklyUnits: weeklyUnits,
      horizonWeeks: horizon, marketUnitVariableCost: unitCost, fixedCost, costs,
      fitted: { ...inputs.fitted, elasticity: coefficient, lower, upper },
      lastFour: Array.isArray(inputs.lastFour) ? inputs.lastFour.map(row => ({ ...row,
        price: Number(row.price), unitsSold: Number(row.unitsSold) })) : inputs.lastFour };
    const baselineResult = utils.calculateAtPrice(reference, calculationInputs);
    if (!baselineResult || numeric(baselineResult.profit) === null) return unavailable("当前价格无法形成有效销量与利润测算");
    const prices = new Set([reference]);
    changes.forEach(value => {
      const change = numeric(value);
      if (change === null || Math.abs(change) > domain + 1e-12) return;
      const price = change === 0 ? reference : Math.round((reference * (1 + change) + Number.EPSILON) * 100) / 100;
      if (price > 0 && Math.abs(price / reference - 1) <= domain + 1e-12) prices.add(price);
    });
    extraPrices.forEach(value => {
      const price = numeric(value);
      if (price !== null && price > 0 && Math.abs(price / reference - 1) <= domain + 1e-12) prices.add(price);
    });
    const rows = [];
    for (const price of [...prices].sort((a, b) => a - b)) {
      const result = price === reference ? baselineResult : utils.calculateAtPrice(price, calculationInputs);
      if (!result || ["quantity", "quantityLow", "quantityHigh", "revenue", "profit", "margin"]
        .some(key => numeric(result[key]) === null)) return unavailable("候选价格无法形成完整测算");
      const quantity = Number(result.quantity);
      const quantityLow = Math.min(Number(result.quantityLow), Number(result.quantityHigh));
      const quantityHigh = Math.max(Number(result.quantityLow), Number(result.quantityHigh));
      const profits = [(price - unitCost) * quantityLow - fixedCost, (price - unitCost) * quantityHigh - fixedCost].sort((a, b) => a - b);
      if (quantity < 0 || quantityLow < 0 || profits.some(value => !Number.isFinite(value))) {
        return unavailable("候选价格无法形成有效销量与利润区间");
      }
      rows.push(withMarginThreshold({
        price, change: price / reference - 1, quantity, quantityLow, quantityHigh,
        revenue: Number(result.revenue), profit: Number(result.profit), margin: Number(result.margin),
        incrementalProfit: price === reference ? 0 : Number(result.profit) - Number(baselineResult.profit),
        profitLow: profits[0], profitHigh: profits[1]
      }, costs, margin, utils));
    }
    const baseline = rows.find(row => row.price === reference) || null;
    // This is the best qualifying candidate in this comparison, not a global optimum.
    // Quantity bounds propagate a coefficient interval; they are not prediction probabilities.
    const recommended = bestProfit(rows);
    return { baseline, rows, recommended };
  }

  // Shared decision grid. stepPct is a fraction of the reference price (.005 =
  // 0.5%), not an absolute currency increment. Grid prices are rounded to cents;
  // the exact reference and any valid selected price are retained as well.
  // Both selection objectives consider only pointPass rows. No solution is a
  // valid result (null recommendations), whereas invalid inputs return error.
  function evaluatePriceRange(inputs, options = {}) {
    const unavailable = error => ({ baseline: null, rows: [], recommended: null, maxDemand: null, error });
    if (!options || typeof options !== "object") return unavailable("缺少有效的价格区间参数");
    const { maxPriceChange = 0.2, stepPct = 0.005, selectedPrice } = options;
    const domain = numeric(maxPriceChange), step = numeric(stepPct);
    if (domain === null || domain < 0 || domain >= 1 || step === null || step <= 0 || domain / step > 5000) {
      return unavailable("调价范围或候选价格步长无效");
    }
    if (selectedPrice !== undefined && selectedPrice !== null && (numeric(selectedPrice) === null || Number(selectedPrice) <= 0)) {
      return unavailable("选中价格缺失或无效");
    }
    const changes = [0, -domain, domain];
    const count = Math.floor(domain / step + 1e-12);
    for (let index = 1; index <= count; index += 1) changes.push(-index * step, index * step);
    const result = comparePrices(inputs, { ...options, maxPriceChange: domain, changes,
      extraPrices: selectedPrice === undefined || selectedPrice === null ? [] : [selectedPrice] });
    if (result.error) return unavailable(result.error);
    return { ...result, maxDemand: bestDemand(result.rows) };
  }

  // The candidate set is built ONCE and held fixed across all margin targets.
  // Raising a target only removes qualifying candidates, so the maximum
  // qualifying demand cannot rise, even with positive or nonmonotonic response.
  // Input target order is preserved; the default spans 0%..80% in 1% steps.
  function demandFrontier(inputs, options = {}) {
    const unavailable = error => ({ rows: [], error });
    if (!options || typeof options !== "object") return unavailable("缺少有效的利润率目标参数");
    const { utils = window.MarketScenarioUtils,
      targetMargins = Array.from({ length: 81 }, (_, index) => index / 100) } = options;
    if (!Array.isArray(targetMargins) || !targetMargins.length || targetMargins.some(value => numeric(value) === null)) {
      return unavailable("利润率目标列表缺失或无效");
    }
    const targets = targetMargins.map(Number);
    const comparison = evaluatePriceRange(inputs, { ...options, targetMargin: targets[0] });
    if (comparison.error) return unavailable(comparison.error);
    const costs = { ...inputs.costs, unitVariableCost: Number(inputs.marketUnitVariableCost), fixedCost: Number(inputs.fixedCost) };
    const rows = targets.map(targetMargin => {
      const candidates = comparison.rows.map(row => withMarginThreshold(row, costs, targetMargin, utils));
      const candidate = bestDemand(candidates);
      return { targetMargin, feasible: candidate !== null, candidate, maxDemand: candidate };
    });
    return { rows };
  }

  window.MarketDecisionFlow = { modelAssessment, shapAssessment, elasticityAssessment, comparePrices, evaluatePriceRange, demandFrontier };
})();
