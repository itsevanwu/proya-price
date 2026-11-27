/* Shared demo economics used by Finance, Market and Decision. */
(function () {
  "use strict";

  const sum = values => values.reduce((total, value) => total + (Number(value) || 0), 0);
  const average = values => values.length ? sum(values) / values.length : 0;

  function featureVector(row) {
    const reference = Math.max(1, Number(row.referencePrice) || 1);
    return [1, Math.log(Math.max(1, Number(row.price) || 1) / reference), Number(row.promoFlag) || 0,
      (Number(row.prePriceDemandIndex) || 1) - 1,
      (Number(row.competitorPrice) || reference) / reference - 1,
      (Number(row.weekIndex) || 0) / 52];
  }

  function solveLinear(matrix, vector) {
    const n = vector.length;
    const augmented = matrix.map((row, index) => [...row, vector[index]]);
    for (let column = 0; column < n; column += 1) {
      let pivot = column;
      for (let row = column + 1; row < n; row += 1) {
        if (Math.abs(augmented[row][column]) > Math.abs(augmented[pivot][column])) pivot = row;
      }
      if (Math.abs(augmented[pivot][column]) < 1e-10) return null;
      [augmented[column], augmented[pivot]] = [augmented[pivot], augmented[column]];
      const divisor = augmented[column][column];
      for (let j = column; j <= n; j += 1) augmented[column][j] /= divisor;
      for (let row = 0; row < n; row += 1) {
        if (row === column) continue;
        const factor = augmented[row][column];
        for (let j = column; j <= n; j += 1) augmented[row][j] -= factor * augmented[column][j];
      }
    }
    return augmented.map(row => row[n]);
  }

  function invertMatrix(matrix) {
    const n = matrix.length;
    const inverse = Array.from({ length: n }, () => Array(n).fill(0));
    for (let column = 0; column < n; column += 1) {
      const vector = Array(n).fill(0);
      vector[column] = 1;
      const solved = solveLinear(matrix, vector);
      if (!solved) return null;
      for (let row = 0; row < n; row += 1) inverse[row][column] = solved[row];
    }
    return inverse;
  }

  function fitDemandModel(sourceRows) {
    const sample = sourceRows.filter(row => row.availableDays === 7 && row.unitsSold > 0 && row.price > 0);
    const width = 6;
    if (sample.length < width + 3) {
      return { coefficients: [0, -1.4, 0, 0, 0, 0], standardErrors: Array(width).fill(0.2), n: sample.length, r2: 0 };
    }
    const vectors = sample.map(featureVector);
    const target = sample.map(row => Math.log(row.unitsSold + 1));
    const xtx = Array.from({ length: width }, () => Array(width).fill(0));
    const xty = Array(width).fill(0);
    for (let i = 0; i < sample.length; i += 1) {
      for (let a = 0; a < width; a += 1) {
        xty[a] += vectors[i][a] * target[i];
        for (let b = 0; b < width; b += 1) xtx[a][b] += vectors[i][a] * vectors[i][b];
      }
    }
    for (let i = 1; i < width; i += 1) xtx[i][i] += 1e-7;
    const coefficients = solveLinear(xtx, xty) || [0, -1.4, 0, 0, 0, 0];
    const residuals = sample.map((row, index) => target[index] - vectors[index].reduce((total, value, j) => total + value * coefficients[j], 0));
    const meanY = average(target);
    const sse = sum(residuals.map(value => value * value));
    const sst = sum(target.map(value => (value - meanY) ** 2));
    const variance = sse / Math.max(1, sample.length - width);
    const inverse = invertMatrix(xtx);
    const standardErrors = inverse
      ? inverse.map((row, index) => Math.sqrt(Math.max(0, variance * row[index])))
      : Array(width).fill(0.2);
    return { coefficients, standardErrors, n: sample.length, r2: sst > 0 ? 1 - sse / sst : 0 };
  }

  function elasticityForRows(rows, trainWeeks) {
    const training = rows.filter(row => row.weekIndex < trainWeeks);
    const fit = fitDemandModel(training);
    const elasticity = Number(fit.coefficients[1]) || -1.4;
    const standardError = Number(fit.standardErrors[1]) || 0.2;
    return { ...fit, elasticity, lower: elasticity - 1.96 * standardError, upper: elasticity + 1.96 * standardError };
  }

  function skuElasticity(skuId, method = "dml") {
    const result = window.MARKET_DEMO_RESULTS?.elasticities?.find(row => row.model === method && row.skuId === String(skuId));
    if (!result || ![result.elasticity, result.lower, result.upper].every(Number.isFinite)) return null;
    return { ...result, source: "珀莱雅模拟样本 · 训练期 DML", r2: null };
  }

  function baselineAtPrice(lastWeeks, reference, fitted) {
    if (!(reference > 0) || !Number.isFinite(fitted?.elasticity)) return NaN;
    return average(lastWeeks.map(row => Number(row.unitsSold) * (reference / Number(row.price)) ** fitted.elasticity));
  }

  function activityCosts(activity, product, record) {
    const app = window.APP_DATA || {};
    const demo = app.marketAgentDemo || {};
    const row = product || activity?.categoryRows?.[0] || {};
    const key = String(row.key || row.mainCode || row.materialNo || "");
    const base = demo.productCosts?.[key];
    const measurement = record || activity?.calculationRecords?.[0];
    const selected = new Set((measurement?.playIndexes || (activity?.playRows || []).map((_, i) => i)).map(Number));
    const increments = demo.playCostDeltas?.find(item => item.activityId === activity?.id)?.plays || [];
    const groups = new Map();
    increments.forEach(play => {
      if (!selected.has(Number(play.playIndex))) return;
      const group = play.group || `play-${play.playIndex}`;
      groups.set(group, Math.max(groups.get(group) || 0, Number(play.unitCostIncrement) || 0));
    });
    const productCost = Number(base?.baseUnitVariableCost);
    const gift = Number(base?.baseGiftCost);
    const playIncrement = sum([...groups.values()]);
    const fixedCost = Number(app.sharedScenarioDemo?.fixedCostsByActivity?.[activity?.id]);
    const total = Math.round((productCost + gift + playIncrement) * 100) / 100;
    const valid = [productCost, gift, playIncrement, fixedCost].every(value => Number.isFinite(value) && value >= 0);
    return {
      product: productCost, gift, playIncrement, total,
      unitVariableCost: total, fixedCost, valid,
      source: "统一成本：商品＋赠品＋玩法；固定费用采用活动金额"
    };
  }

  function requiredSalesForMargin(price, costs, margin) {
    price = Number(price);
    margin = Number(margin);
    const unitVariableCost = Number(costs?.unitVariableCost ?? costs?.total);
    const fixedCost = Number(costs?.fixedCost);
    const result = { price, costs, marginCeiling: price > 0 ? 1 - unitVariableCost / price : null };
    const unavailable = reason => ({ ...result, feasible: false, requiredSales: null, rawRequiredSales: null, reason });
    if (!(price > 0) || ![margin, unitVariableCost, fixedCost].every(Number.isFinite) || unitVariableCost < 0 || fixedCost < 0) {
      return unavailable("缺少有效价格或成本");
    }
    const denominator = price * (1 - margin) - unitVariableCost;
    const tolerance = Math.max(price, unitVariableCost, 1) * 1e-10;
    // With no fixed expense, the contribution margin is constant at every positive quantity.
    if (fixedCost === 0) {
      if (denominator < -tolerance) return unavailable("目标超过当前价格与成本下的贡献率上限");
      return { ...result, feasible: true, requiredSales: 1, rawRequiredSales: 1, reason: "无固定费用，所有正销量均达标" };
    }
    if (denominator <= tolerance) return unavailable("当前价格与成本下，增加销量无法达到该利润率");
    const rawRequiredSales = Math.max(1, fixedCost / denominator);
    return { ...result, feasible: true, rawRequiredSales, requiredSales: Math.ceil(rawRequiredSales - 1e-9), reason: "" };
  }

  function calculateAtPrice(price, inputs) {
    const reference = Number(inputs.reference) || 0;
    if (!(price > 0) || !(reference > 0)) return null;
    const ratio = price / reference;
    const weeklyBaseline = Number(inputs.baselineWeeklyUnits) || 0;
    const horizonWeeks = Number(inputs.horizonWeeks) || 4;
    const elasticity = Number(inputs.fitted?.elasticity);
    if (!Number.isFinite(elasticity) || !Number.isFinite(inputs.fitted.lower) || !Number.isFinite(inputs.fitted.upper)) return null;
    const weeklyQuantity = Math.max(0, weeklyBaseline * ratio ** elasticity);
    let bounds = [
      weeklyBaseline * ratio ** inputs.fitted.lower,
      weeklyBaseline * ratio ** inputs.fitted.upper
    ].sort((a, b) => a - b);
    // The baseline was normalized from observed weekly prices with this same
    // elasticity. Propagate its uncertainty together with the candidate price.
    // The mean of exponentials is convex: the maximum is at an endpoint, while
    // the minimum can occur inside the coefficient interval.
    const historical = inputs.lastFour?.filter(row => row.price > 0 && Number.isFinite(row.unitsSold));
    if (historical?.length) {
      const terms = historical.map(row => ({ q: Number(row.unitsSold), logRatio: Math.log(price / row.price) }));
      const quantityAt = coefficient => average(terms.map(row => row.q * Math.exp(coefficient * row.logRatio)));
      const derivativeAt = coefficient => average(terms.map(row => row.q * row.logRatio * Math.exp(coefficient * row.logRatio)));
      const lower = Math.min(inputs.fitted.lower, inputs.fitted.upper), upper = Math.max(inputs.fitted.lower, inputs.fitted.upper);
      const endpointValues = [quantityAt(lower), quantityAt(upper)];
      let minimum = Math.min(...endpointValues);
      if (derivativeAt(lower) < 0 && derivativeAt(upper) > 0) {
        let lo = lower, hi = upper;
        for (let step = 0; step < 60; step += 1) {
          const middle = (lo + hi) / 2;
          if (derivativeAt(middle) > 0) hi = middle;
          else lo = middle;
        }
        minimum = Math.min(minimum, quantityAt((lo + hi) / 2));
      }
      bounds = [minimum, Math.max(...endpointValues)];
    }
    const quantity = weeklyQuantity * horizonWeeks;
    const quantityLow = bounds[0] * horizonWeeks;
    const quantityHigh = bounds[1] * horizonWeeks;
    const revenue = price * quantity;
    const variableCost = (Number(inputs.marketUnitVariableCost) || 0) * quantity;
    const fixedCost = Number(inputs.fixedCost) || 0;
    const profit = revenue - variableCost - fixedCost;
    return {
      price, ratio, weeklyBaseline, weeklyQuantity, quantity, quantityLow, quantityHigh,
      revenue, variableCost, fixedCost, profit, margin: revenue ? profit / revenue : 0,
      grossProfit: revenue - variableCost, horizonWeeks
    };
  }

  function marginDomain(inputs, maxPriceChange = 0.2) {
    const reference = Number(inputs.reference) || 0;
    const margins = [];
    const samples = 240;
    for (let i = 0; i <= samples; i += 1) {
      const change = -maxPriceChange + (2 * maxPriceChange * i / samples);
      const result = calculateAtPrice(reference * (1 + change), inputs);
      if (result && Number.isFinite(result.margin)) margins.push(result.margin);
    }
    if (!margins.length) return { minMargin: null, maxMargin: null, minPercent: null, maxPercent: null };
    let minPercent = Math.ceil((Math.min(...margins) + 1e-5) * 100);
    let maxPercent = Math.floor((Math.max(...margins) - 1e-5) * 100);
    if (minPercent > maxPercent) {
      const middle = Math.round((Math.min(...margins) + Math.max(...margins)) * 50);
      minPercent = middle;
      maxPercent = middle;
    }
    return { minMargin: Math.min(...margins), maxMargin: Math.max(...margins), minPercent, maxPercent };
  }

  function solvePriceForMargin(targetMargin, inputs, maxPriceChange = 0.2) {
    const reference = Number(inputs.reference) || 0;
    if (!(reference > 0) || !Number.isFinite(targetMargin)) return null;
    const lowPrice = reference * (1 - maxPriceChange);
    const highPrice = reference * (1 + maxPriceChange);
    const samples = 240;
    const points = [];
    for (let i = 0; i <= samples; i += 1) {
      const price = lowPrice + (highPrice - lowPrice) * i / samples;
      const result = calculateAtPrice(price, inputs);
      points.push({ price, residual: result ? result.margin - targetMargin : NaN });
    }
    const roots = [];
    for (let i = 0; i < points.length - 1; i += 1) {
      let left = points[i], right = points[i + 1];
      if (Math.abs(left.residual) < 1e-8) roots.push(left.price);
      if (!Number.isFinite(left.residual) || !Number.isFinite(right.residual) || left.residual * right.residual >= 0) continue;
      let lo = left.price, hi = right.price, flo = left.residual;
      for (let step = 0; step < 42; step += 1) {
        const mid = (lo + hi) / 2;
        const value = calculateAtPrice(mid, inputs).margin - targetMargin;
        if (Math.abs(value) < 1e-9) { lo = mid; hi = mid; break; }
        if (flo * value <= 0) hi = mid;
        else { lo = mid; flo = value; }
      }
      roots.push((lo + hi) / 2);
    }
    const last = points.at(-1);
    if (Math.abs(last.residual) < 1e-8) roots.push(last.price);
    if (!roots.length) return null;
    roots.sort((a, b) => Math.abs(a - reference) - Math.abs(b - reference));
    const result = calculateAtPrice(roots[0], inputs);
    return { ...result, targetMargin, marginResidual: result.margin - targetMargin };
  }

  window.MarketScenarioUtils = { fitDemandModel, elasticityForRows, skuElasticity, baselineAtPrice, activityCosts, requiredSalesForMargin, calculateAtPrice, marginDomain, solvePriceForMargin };
})();
