/* Execution response model — all history, SKU labels and outcomes are synthetic.
   A Poisson log-link regression is refitted using history plus observed returns.
   No external library, real customer data, random parameter change or future actual is used. */
(function () {
  "use strict";

  const config = window.APP_DATA && window.APP_DATA.executionForecastDemo;
  if (!config || !config.isSynthetic) throw new Error("Missing synthetic execution model configuration.");

  const skus = config.skus;
  const channels = config.channels;
  const skuIndex = new Map(skus.map((sku, index) => [sku.id, index]));
  const channelIndex = new Map(channels.map((channel, index) => [channel.id, index]));
  const nonReferenceChannels = channels.filter(channel => !channel.isReference);
  const channelFeature = new Map(nonReferenceChannels.map((channel, index) => [channel.id, skus.length * 2 + 2 + index]));
  const adFeature = skus.length * 2;
  const promotionFeature = adFeature + 1;
  const parameterCount = skus.length * 2 + 2 + nonReferenceChannels.length;
  const horizon = Number(config.dayCount);
  const historyDays = Number(config.historyDays);
  const rowsPerDay = skus.length * channels.length;
  const ridge = Number(config.ridgePenalty) || 0;
  const referenceAdSpend = Number(config.referenceAdSpend);
  if (channels.filter(channel => channel.isReference).length !== 1) {
    throw new Error("Exactly one reference channel is required.");
  }

  const cloneRows = rows => rows.map(row => ({ ...row }));
  const sum = values => values.reduce((total, value) => total + value, 0);
  const boundedExp = value => Math.exp(Math.max(-30, Math.min(30, value)));
  const dot = (left, right) => left.reduce((total, value, index) => total + value * right[index], 0);

  // Separate hash streams vary price, ad spend and promotion independently.
  // These numbers are stable demo inputs, not estimated parameters.
  function unitHash(seed) {
    let value = seed | 0;
    value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
    value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
    value ^= value >>> 16;
    return (value >>> 0) / 4294967296;
  }

  function createPlanRow(day, sku, skuNumber, channel, channelNumber, historical) {
    const seed = (historical ? day + historyDays : day + 170) * 1877
      + (skuNumber + 1) * 313 + (channelNumber + 1) * 59;
    const price = Math.round(sku.referencePrice * (0.78 + 0.36 * unitHash(seed + 1009)) * 100) / 100;
    const adSpend = Math.round(referenceAdSpend * Math.exp(-0.9 + 1.8 * unitHash(seed + 2063)));
    const promo = unitHash(seed + 4001) < 0.38 ? 1 : 0;
    return {
      id: `${historical ? "history" : "return"}-${day}-${sku.id}-${channel.id}`,
      day,
      skuId: sku.id,
      channelId: channel.id,
      price,
      adSpend,
      promo
    };
  }

  function syntheticQuantity(row, historical) {
    const s = skuIndex.get(row.skuId);
    const c = channelIndex.get(row.channelId);
    const base = [20, 15, 11][s];
    const priceElasticity = (historical ? [-1.45, -1.95, -2.35] : [-1.65, -2.1, -2.5])[s];
    const adElasticity = historical ? 0.29 : 0.38;
    const promotionLift = historical ? 0.25 : 0.34;
    const channelFactor = (historical
      ? [1, 0.8, 0.95, 1.3, 0.76, 0.69, 0.62]
      : [1, 0.81, 0.99, 1.39, 0.78, 0.72, 0.63])[c];
    const expected = base
      * Math.pow(row.price / skus[s].referencePrice, priceElasticity)
      * Math.pow(row.adSpend / referenceAdSpend, adElasticity)
      * (row.promo ? 1 + promotionLift : 1)
      * channelFactor;
    // Stable mean-centered multiplicative noise: the fit estimates from these
    // integer outcomes and never reads the coefficients that generated them.
    const noiseSeed = (row.day + 200) * 1013 + s * 79 + c * 31 + (historical ? 100003 : 200003);
    const multiplier = 0.74 + 0.52 * unitHash(noiseSeed);
    return Math.max(0, Math.round(expected * multiplier));
  }

  function makeRows(days, historical, includeOutcomes = true) {
    const rows = [];
    days.forEach(day => skus.forEach((sku, s) => channels.forEach((channel, c) => {
      const row = createPlanRow(day, sku, s, channel, c, historical);
      rows.push(includeOutcomes ? { ...row, quantity: syntheticQuantity(row, historical) } : row);
    })));
    return rows;
  }

  const history = makeRows(Array.from({ length: historyDays }, (_, index) => index - historyDays + 1), true);
  // Fixed seven-day commercial plan contains predictors only. Actual outcomes
  // are generated separately when requested and are never inputs to prediction.
  const plan = makeRows(Array.from({ length: horizon }, (_, index) => index + 1), false, false);

  function features(row) {
    const s = skuIndex.get(row.skuId);
    const values = Array(parameterCount).fill(0);
    values[s] = 1; // One baseline per SKU; no separate global intercept.
    values[skus.length + s] = Math.log(row.price / skus[s].referencePrice);
    values[adFeature] = Math.log(row.adSpend / referenceAdSpend);
    values[promotionFeature] = row.promo;
    if (channelFeature.has(row.channelId)) values[channelFeature.get(row.channelId)] = 1;
    return values;
  }

  const designHistory = history.map(row => ({ row, x: features(row) }));
  const planDesign = plan.map(row => ({ row, x: features(row) }));

  function solve(matrix, vector) {
    const size = vector.length;
    const augmented = matrix.map((row, index) => [...row, vector[index]]);
    for (let column = 0; column < size; column += 1) {
      let pivot = column;
      for (let row = column + 1; row < size; row += 1) {
        if (Math.abs(augmented[row][column]) > Math.abs(augmented[pivot][column])) pivot = row;
      }
      if (Math.abs(augmented[pivot][column]) < 1e-12) throw new Error("Synthetic model design is singular.");
      [augmented[column], augmented[pivot]] = [augmented[pivot], augmented[column]];
      const divisor = augmented[column][column];
      for (let index = column; index <= size; index += 1) augmented[column][index] /= divisor;
      for (let row = 0; row < size; row += 1) {
        if (row === column) continue;
        const factor = augmented[row][column];
        for (let index = column; index <= size; index += 1) {
          augmented[row][index] -= factor * augmented[column][index];
        }
      }
    }
    return augmented.map(row => row[size]);
  }

  function objective(design, coefficients) {
    let value = 0;
    for (const point of design) {
      const eta = dot(point.x, coefficients);
      value += boundedExp(eta) - point.row.quantity * eta;
    }
    for (let index = skus.length; index < parameterCount; index += 1) {
      value += ridge * coefficients[index] ** 2 / 2;
    }
    return value;
  }

  function fit(design, initialCoefficients) {
    let coefficients = initialCoefficients ? initialCoefficients.slice() : Array(parameterCount).fill(0);
    if (!initialCoefficients) {
      skus.forEach((sku, index) => {
        const rows = design.filter(point => point.row.skuId === sku.id);
        coefficients[index] = Math.log(Math.max(0.01, sum(rows.map(point => point.row.quantity)) / rows.length));
      });
    }
    let converged = false;
    let iterations = 0;
    // Newton/IRLS steps for penalized Poisson likelihood. Only slopes and
    // channel effects receive a light ridge; SKU intercepts are unpenalized.
    for (iterations = 0; iterations < 60; iterations += 1) {
      const hessian = Array.from({ length: parameterCount }, () => Array(parameterCount).fill(0));
      const score = Array(parameterCount).fill(0);
      for (const { row, x } of design) {
        const mean = boundedExp(dot(x, coefficients));
        for (let j = 0; j < parameterCount; j += 1) {
          if (x[j] === 0) continue;
          score[j] += x[j] * (row.quantity - mean);
          for (let k = 0; k <= j; k += 1) hessian[j][k] += mean * x[j] * x[k];
        }
      }
      for (let j = 0; j < parameterCount; j += 1) {
        for (let k = 0; k < j; k += 1) hessian[k][j] = hessian[j][k];
        if (j >= skus.length) {
          hessian[j][j] += ridge;
          score[j] -= ridge * coefficients[j];
        }
        hessian[j][j] += 1e-9;
      }
      const step = solve(hessian, score);
      const oldObjective = objective(design, coefficients);
      let stepSize = 1;
      let next;
      for (let attempt = 0; attempt < 25; attempt += 1) {
        next = coefficients.map((value, index) => value + stepSize * step[index]);
        if (Number.isFinite(objective(design, next)) && objective(design, next) <= oldObjective + 1e-7) break;
        stepSize /= 2;
      }
      const maximumChange = Math.max(...next.map((value, index) => Math.abs(value - coefficients[index])));
      coefficients = next;
      if (maximumChange < 1e-7) {
        converged = true;
        iterations += 1;
        break;
      }
    }
    const residuals = design.map(point => point.row.quantity - boundedExp(dot(point.x, coefficients)));
    const rmse = Math.sqrt(sum(residuals.map(value => value * value)) / design.length);
    const dailyResiduals = new Map();
    design.forEach((point, index) => dailyResiduals.set(point.row.day, (dailyResiduals.get(point.row.day) || 0) + residuals[index]));
    const dailyRmse = Math.sqrt(sum(Array.from(dailyResiduals.values(), value => value * value)) / dailyResiduals.size);
    return { coefficients, rmse, dailyRmse, converged, iterations };
  }

  function predict(fitted) {
    return planDesign.map(({ row, x }) => ({
      day: row.day,
      skuId: row.skuId,
      channelId: row.channelId,
      mean: boundedExp(dot(x, fitted.coefficients))
    }));
  }

  function dailyPredictions(predictions) {
    return Array.from({ length: horizon }, (_, index) => ({
      day: index + 1,
      mean: sum(predictions.filter(row => row.day === index + 1).map(row => row.mean))
    }));
  }

  function parametersFor(fitted, observedCount) {
    const predictions = predict(fitted);
    const total = sum(predictions.map(row => row.mean));
    const skuElasticities = skus.map((sku, index) => ({
      id: sku.id,
      label: sku.label,
      value: fitted.coefficients[skus.length + index]
    }));
    // Local elasticity when ALL SKU prices change in the same proportion:
    // aggregate SKU derivatives using current predicted quantities for the
    // SAME fixed seven-day plan. It is not an extra model regressor.
    const spuElasticity = sum(predictions.map(row =>
      row.mean * fitted.coefficients[skus.length + skuIndex.get(row.skuId)]
    )) / total;
    return {
      spuElasticity,
      skuElasticities,
      adElasticity: fitted.coefficients[adFeature],
      promotionLift: Math.expm1(fitted.coefficients[promotionFeature]),
      channelFactors: channels.map(channel => ({
        id: channel.id,
        label: channel.label,
        value: channel.isReference ? 1 : Math.exp(fitted.coefficients[channelFeature.get(channel.id)]),
        isReference: Boolean(channel.isReference)
      })),
      rmse: fitted.rmse,
      sampleCount: history.length + observedCount,
      historyCount: history.length,
      observedCount
    };
  }

  function observedRows(actuals, asOf) {
    if (!Array.isArray(actuals)) throw new TypeError("Actuals must be an array.");
    const observed = [];
    const keys = new Set();
    for (const input of actuals) {
      if (!input || !Number.isInteger(input.day)) throw new TypeError("Each actual row needs an integer day.");
      // Future outcome AND predictor fields are ignored, not validated or read.
      if (input.day > asOf) continue;
      if (input.day < 1 || !skuIndex.has(input.skuId) || !channelIndex.has(input.channelId)) {
        throw new TypeError("Observed rows must use a configured day, SKU and channel.");
      }
      const key = `${input.day}|${input.skuId}|${input.channelId}`;
      if (keys.has(key)) throw new TypeError("Duplicate observed day/SKU/channel row.");
      keys.add(key);
      if (!Number.isFinite(input.quantity) || input.quantity < 0
        || !Number.isFinite(input.price) || input.price <= 0
        || !Number.isFinite(input.adSpend) || input.adSpend <= 0
        || (input.promo !== 0 && input.promo !== 1)) {
        throw new TypeError("Observed quantities must be non-negative and finite; prices/ad spend positive; promotion 0 or 1.");
      }
      observed.push({
        id: input.id,
        day: input.day,
        skuId: input.skuId,
        channelId: input.channelId,
        price: input.price,
        adSpend: input.adSpend,
        promo: input.promo,
        quantity: input.quantity
      });
    }
    if (observed.length !== asOf * rowsPerDay) {
      throw new TypeError("Every observed day must contain all SKU/channel combinations exactly once.");
    }
    // Canonical order makes estimates independent of UI row ordering.
    return observed.sort((a, b) => a.day - b.day
      || skuIndex.get(a.skuId) - skuIndex.get(b.skuId)
      || channelIndex.get(a.channelId) - channelIndex.get(b.channelId));
  }

  const baselineFit = fit(designHistory);
  const baseline = dailyPredictions(predict(baselineFit));

  function calculate({ actuals, asOf }) {
    if (!Number.isInteger(asOf) || asOf < 0 || asOf > horizon) {
      throw new TypeError("asOf must be an integer from 0 through the forecast horizon.");
    }
    const observed = observedRows(actuals, asOf);
    const designObserved = observed.map(row => ({ row, x: features(row) }));
    const currentFit = observed.length ? fit([...designHistory, ...designObserved], baselineFit.coefficients) : baselineFit;
    const previousObserved = designObserved.filter(point => point.row.day < asOf);
    const previousFit = previousObserved.length
      ? fit([...designHistory, ...previousObserved], baselineFit.coefficients)
      : baselineFit;
    const predictionRows = predict(currentFit);
    const modelValues = dailyPredictions(predictionRows);
    const actualTotals = Array.from({ length: asOf }, (_, index) => ({
      day: index + 1,
      quantity: sum(observed.filter(row => row.day === index + 1).map(row => row.quantity))
    }));
    const interval = config.interval;
    // Illustrative range only, NOT a calibrated confidence/95% interval:
    // daily aggregate fit error, a minimum display width and forecast lead.
    const sigma = Math.max(Number(interval.minimumDailySigma), currentFit.dailyRmse);
    const forecasts = modelValues.filter(point => point.day > asOf).map(point => {
      const lead = point.day - asOf;
      const halfWidth = Number(interval.widthMultiplier) * sigma
        * Math.sqrt(1 + Number(interval.leadStepVariance) * (lead - 1));
      return { ...point, low: Math.max(0, point.mean - halfWidth), high: point.mean + halfWidth, lead };
    });
    return {
      parameters: parametersFor(currentFit, observed.length),
      previousParameters: parametersFor(previousFit, previousObserved.length),
      baseline: baseline.map(point => ({ ...point })),
      modelValues,
      forecasts,
      predictionRows,
      actualTotals,
      diagnostics: {
        converged: currentFit.converged,
        iterations: currentFit.iterations,
        dailyRmse: currentFit.dailyRmse,
        model: "Synthetic Poisson log-link with a light ridge penalty",
        range: "Illustrative fit-error range; not a calibrated confidence interval"
      }
    };
  }

  window.EXECUTION_FORECAST_ADAPTER = Object.freeze({
    id: "synthetic-poisson-response",
    isMock: true,
    createActuals: () => cloneRows(makeRows(Array.from({ length: horizon }, (_, index) => index + 1), false)),
    calculate
  });
})();
