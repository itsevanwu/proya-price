/* Static Decision Agent comparison built from APP_DATA; no remote data or runtime services. */
(function () {
  "use strict";

  const APP = window.APP_DATA;
  const DEMO = window.MARKET_DEMO_RESULTS?.marketDemo;
  const CONFIG = APP && APP.decisionAgentDemo;
  const UTILS = window.MarketScenarioUtils;
  const NAV = window.ScenarioNavigation;
  const FLOW = window.MarketDecisionFlow;
  if (!APP || !DEMO || !CONFIG || !UTILS || !FLOW) throw new Error("Decision Agent data or shared market utilities are missing.");

  const $ = id => document.getElementById(id);
  const escapeHtml = value => String(value ?? "").replace(/[&<>\"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[ch]);
  const money = value => value != null && Number.isFinite(Number(value)) ? `¥${Number(value).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "—";
  const valid = value => value !== null && value !== undefined && Number.isFinite(Number(value));
  const units = value => valid(value) ? `${Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 1 })} 件` : "—";
  const percent = value => value != null && Number.isFinite(Number(value)) ? `${(Number(value) * 100).toFixed(1)}%` : "—";
  const average = values => values.length ? values.reduce((total, value) => total + (Number(value) || 0), 0) / values.length : 0;

  const activities = APP.activities || [];
  const products = collectProducts(activities);
  const productByKey = new Map(products.map(product => [product.key, product]));
  const storeById = new Map(DEMO.stores.map(store => [store.storeId, store]));
  const navigationContext = NAV?.get();
  const state = {
    activityId: navigationContext?.activityId || (activities.some(activity => activity.id === APP.meta?.currentActivityId)
      ? APP.meta.currentActivityId : activities[0]?.id),
    productKey: navigationContext?.productKey || "",
    targetMargin: navigationContext?.targetMargin ?? Number(APP.sharedScenarioDemo?.defaultTargetMargin ?? 0.4),
    referenceMargin: Number(APP.sharedScenarioDemo?.defaultTargetMargin ?? 0.4),
    selectedPrice: navigationContext?.selectedPrice ?? null,
    extraPrice: navigationContext?.selectedPrice ?? null,
    showAll: false,
    frontierCache: null
  };

  function collectProducts(activityList) {
    const found = new Map();
    activityList.forEach(activity => (activity.categoryRows || []).forEach(row => {
      const key = String(row.mainCode || row.materialNo || row.unifiedCode || row.product || "").trim();
      if (key && !found.has(key)) found.set(key, { ...row, key, productName: row.product || row.series || key });
    }));
    return [...found.values()];
  }

  function numericValue(value) {
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    const parsed = Number(String(value ?? "").replace(/[^0-9.-]/g, ""));
    return Number.isFinite(parsed) ? parsed : null;
  }

  function activityRecord(activity) {
    return (activity?.calculationRecords || [])[0] || null;
  }

  function activityPrice(activity, product) {
    const record = activityRecord(activity);
    const parsed = numericValue(record?.extremeFinalPrice ?? record?.results?.["极限最终到手价"]);
    return parsed > 0 ? parsed : numericValue(product?.standardPrice || product?.retailPrice) || 0;
  }

  function selectedPlayIndexes(activity) {
    const record = activityRecord(activity);
    if (Array.isArray(record?.playIndexes)) return record.playIndexes.map(Number);
    return (activity?.playRows || []).map((play, index) => play.joined === "是" ? index : -1).filter(index => index >= 0);
  }

  function marketCosts(activity, product) {
    return UTILS.activityCosts(activity, product);
  }

  function marketSeriesFor(activity, product) {
    const productKey = String(product.key);
    let series = DEMO.salesSeries.find(row => row.activityId === activity.id && String(row.mainCode) === productKey);
    let store = series ? storeById.get(series.storeId) : null;
    if (!store) {
      store = DEMO.stores.find(item => item.channel === activity.channel && DEMO.salesSeries.some(row => row.storeId === item.storeId && String(row.mainCode) === productKey));
      series = store && DEMO.salesSeries.find(row => row.storeId === store.storeId && String(row.mainCode) === productKey);
    }
    if (!store || !series) return null;
    return { store, series, reusedHistory: series.activityId !== activity.id };
  }

  function marketRowsFor(activity, product, series) {
    const start = new Date(`${DEMO.period.startWeek}T00:00:00Z`);
    const referencePrice = numericValue(product.retailPrice || product.standardPrice) || 1;
    return Array.from({ length: DEMO.period.weekCount }, (_, index) => ({
      weekIndex: index,
      week: new Date(start.getTime() + index * 7 * 86400000).toISOString().slice(0, 10),
      unitsSold: Number(series.unitsSold[index]) || 0,
      price: Number(series.price[index]) || 0,
      referencePrice,
      promoFlag: Number(series.promoFlag[index]) || 0,
      availableDays: Number(series.availableDays[index]) || 0,
      competitorPrice: Number(series.competitorPrice[index]) || referencePrice,
      prePriceDemandIndex: Number(series.prePriceDemandIndex[index]) || 1
    }));
  }

  function scenarioInputs(activity, product) {
    const price = activityPrice(activity, product);
    if (!(price > 0)) return null;
    const linked = marketSeriesFor(activity, product);
    if (!linked) return null;
    const rows = marketRowsFor(activity, product, linked.series);
    const lastFour = rows.filter(row => row.availableDays === 7).slice(-4);
    if (!lastFour.length) return null;
    const fitted = UTILS.skuElasticity(product.key);
    if (!fitted) return null;
    const costs = marketCosts(activity, product);
    return {
      rows, lastFour, fitted, costs, linked,
      reference: price,
      baselineWeeklyUnits: UTILS.baselineAtPrice(lastFour, price, fitted),
      marketUnitVariableCost: costs.total,
      fixedCost: costs.fixedCost,
      horizonWeeks: Number(APP.sharedScenarioDemo?.horizonWeeks ?? CONFIG.horizonWeeks)
    };
  }

  function financeScenario(activity, product, targetMargin) {
    const price = activityPrice(activity, product);
    if (!(price > 0)) return { feasible: false, reason: "没有有效活动到手价" };
    const costs = marketCosts(activity, product);
    const threshold = UTILS.requiredSalesForMargin(price, costs, targetMargin);
    if (!threshold.feasible) return threshold;
    const { requiredSales } = threshold;
    const revenue = price * requiredSales;
    const profit = revenue - costs.fixedCost - costs.unitVariableCost * requiredSales;
    return { ...threshold, revenue, profit, actualMargin: revenue ? profit / revenue : 0 };
  }

  function productsForActivity(activity) {
    return (activity?.categoryRows || []).map(row => {
      const key = String(row.mainCode || row.materialNo || row.unifiedCode || row.product || "").trim();
      return key ? productByKey.get(key) : null;
    }).filter((product, index, list) => product && list.findIndex(item => item.key === product.key) === index);
  }

  // Original-price checks are retained for comparison with the finance workbench.
  function comparisonCases(activity, product = productsForActivity(activity)[0]) {
    if (!activity || !product) return [];
    const inputs = scenarioInputs(activity, product);
    return CONFIG.targetMargins.map(targetMargin => {
      const finance = financeScenario(activity, product, targetMargin);
      const marketAtFinancePrice = inputs ? UTILS.calculateAtPrice(inputs.reference, inputs) : null;
      const quantityGap = finance.feasible && marketAtFinancePrice ? marketAtFinancePrice.quantity - finance.requiredSales : null;
      const statusClass = !finance.feasible || !marketAtFinancePrice ? "blocked" : quantityGap >= 0 ? "ok" : "warn";
      return { activity, product, targetMargin, finance, marketAtFinancePrice, inputs, quantityGap, statusClass,
        status: statusClass === "ok" ? "预计通过财务门槛" : statusClass === "warn" ? "预计未通过财务门槛" : "目标不可达",
        reusedHistory: Boolean(inputs?.linked.reusedHistory) };
    });
  }

  function rangeOptions() {
    return { targetMargin: state.targetMargin, maxPriceChange: Number(CONFIG.marketPriceRangePct ?? 0.2),
      stepPct: 0.005, selectedPrice: state.extraPrice };
  }

  function comparisonCurvePoints(activity, product, inputs) {
    return FLOW.evaluatePriceRange(inputs, rangeOptions()).rows.map(row => ({ ...row,
      financeSales: row.financeFeasible ? row.requiredSales : null,
      marketSales: row.quantity, marketLow: row.quantityLow, marketHigh: row.quantityHigh }));
  }

  const equalPrice = (a, b) => valid(a) && valid(b) && Math.abs(Number(a) - Number(b)) < 0.005;
  const statusText = row => !row.financeFeasible ? "该价格下目标不可达" : row.pointPass ? "预计达标" : "预计未达标";
  const statusClass = row => !row.financeFeasible ? "blocked" : row.pointPass ? "ok" : "warn";
  function syncNavigation() {
    NAV?.set({ selectedPrice: state.selectedPrice, targetMargin: state.targetMargin });
  }

  function choosePrice(price) {
    const candidate = state._comparison?.rows.find(row => equalPrice(row.price, price));
    if (!candidate) return;
    state.selectedPrice = candidate.price;
    syncNavigation();
    renderDecision();
  }

  function setTargetMargin(margin) {
    if (!Number.isFinite(margin) || margin < 0 || margin > 1) return;
    state.targetMargin = margin;
    syncNavigation();
    renderDecision();
  }

  function selectFrontier(margin) {
    const point = state._frontier?.rows.find(row => Math.abs(row.targetMargin - margin) < 1e-8);
    if (!point) return;
    state.targetMargin = point.targetMargin;
    if (point.candidate) state.selectedPrice = point.candidate.price;
    syncNavigation();
    renderDecision();
  }

  function frontierFor(inputs) {
    const targets = Array.from({ length: 101 }, (_, i) => i / 100);
    [state.targetMargin, state.referenceMargin].forEach(target => {
      if (!targets.some(margin => Math.abs(margin - target) < 1e-8)) targets.push(target);
    });
    targets.sort((a, b) => a - b);
    const key = [state.activityId, state.productKey, state.extraPrice, targets.join(",")].join("|");
    if (state.frontierCache?.key !== key) {
      state.frontierCache = { key, value: FLOW.demandFrontier(inputs, { ...rangeOptions(), targetMargins: targets }) };
    }
    return state.frontierCache.value;
  }

  function chartLayout(containerId, minX, maxX, maxValue, isFrontier = false) {
    const container = $(containerId);
    const measured = container?.clientWidth;
    const width = Math.max(260, (measured > 0 ? measured : 1000) - (measured < 600 ? 8 : 24));
    const height = isFrontier ? (width < 520 ? 290 : 300) : (width < 520 ? 310 : 350);
    const left = width < 420 ? 60 : 74, right = 18, top = 34, bottom = height - 56;
    const rawStep = Math.max(maxValue, 1) / 4;
    const power = 10 ** Math.floor(Math.log10(rawStep));
    const fraction = rawStep / power;
    const step = (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10) * power;
    const maxY = Math.max(step, Math.ceil(maxValue / step) * step);
    const x = value => left + (value - minX) / Math.max(maxX - minX, 1e-9) * (width - left - right);
    const y = value => bottom - value / maxY * (bottom - top);
    return { width, height, left, right, top, bottom, minX, maxX, maxY, x, y };
  }

  function axes(layout, formatter, xTitle, yTitle = "销量（件 / 4 周）") {
    const { width, height, left, right, top, bottom, minX, maxX, maxY, x, y } = layout;
    const out = [];
    for (let i = 0; i <= 4; i++) {
      const value = maxY * i / 4, yy = y(value);
      out.push(`<line x1="${left}" x2="${width - right}" y1="${yy}" y2="${yy}" stroke="#e8eaf0"/><text x="${left - 9}" y="${yy + 4}" fill="#747d90" text-anchor="end">${value >= 10000 ? `${(value / 10000).toFixed(1)}万` : Math.round(value).toLocaleString("zh-CN")}</text>`);
    }
    const ticks = width < 480 ? 3 : 5;
    for (let i = 0; i <= ticks; i++) {
      const value = minX + (maxX - minX) * i / ticks;
      out.push(`<text x="${x(value)}" y="${bottom + 22}" text-anchor="${i === 0 ? "start" : i === ticks ? "end" : "middle"}" fill="#747d90">${formatter(value)}</text>`);
    }
    out.push(`<line x1="${left}" x2="${width - right}" y1="${bottom}" y2="${bottom}" stroke="#ccd1dd"/><text x="${left}" y="18" fill="#69738b">${yTitle}</text><text x="${(left + width - right) / 2}" y="${height - 8}" text-anchor="middle" fill="#555e74">${xTitle}</text>`);
    return out.join("");
  }

  function linePaths(points, xValue, yValue, layout, color, stepped = false) {
    let path = "", previous = null;
    const paths = [];
    const flush = () => { if (path) paths.push(`<path d="${path}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round"/>`); path = ""; previous = null; };
    points.forEach(point => {
      const value = yValue(point);
      if (!Number.isFinite(value)) { flush(); return; }
      const xx = layout.x(xValue(point)), yy = layout.y(value);
      if (!previous) path = `M${xx.toFixed(2)},${yy.toFixed(2)}`;
      else path += stepped ? `H${xx.toFixed(2)}V${yy.toFixed(2)}` : `L${xx.toFixed(2)},${yy.toFixed(2)}`;
      previous = point;
    });
    flush();
    return paths.join("");
  }

  function decisionCurveSvg(rows) {
    if (!rows.length) return "";
    const selected = rows.find(row => equalPrice(row.price, state.selectedPrice));
    const marketMax = Math.max(...rows.map(row => row.quantityHigh), ...rows.map(row => row.quantity), 1);
    const displayMax = Math.max(marketMax * 1.15, selected?.requiredSales && selected.requiredSales < marketMax * 2 ? selected.requiredSales * 1.1 : 0);
    const l = chartLayout("decisionCurve", rows[0].price, rows.at(-1).price, displayMax);
    state._priceLayout = l;
    const { width, height, left, right, top, bottom, x, y } = l;
    const out = [`<title>不同成交价格下，市场预计销量与财务达标销量</title><desc>目标贡献利润率 ${percent(state.targetMargin)}。点击图中价格选择候选，也可使用图上方价格选择框。浅绿色区间表示相邻候选均预计达标。</desc><defs><clipPath id="decision-price-clip"><rect x="${left}" y="${top}" width="${width - left - right}" height="${bottom - top}"/></clipPath></defs>`];
    rows.slice(1).forEach((row, index) => {
      if (row.pointPass && rows[index].pointPass) out.push(`<rect x="${x(rows[index].price)}" y="${top}" width="${Math.max(0, x(row.price) - x(rows[index].price))}" height="${bottom - top}" fill="#edf6f1"/>`);
    });
    out.push(axes(l, value => `¥${value.toFixed(0)}`, "成交价格（元 / 件）"));
    const band = [...rows.map(row => `${x(row.price)},${y(row.quantityHigh)}`), ...[...rows].reverse().map(row => `${x(row.price)},${y(row.quantityLow)}`)].join(" ");
    out.push(`<g clip-path="url(#decision-price-clip)"><polygon points="${band}" fill="#a9cebb" opacity=".32"/>`);
    out.push(linePaths(rows, row => row.price, row => row.quantity, l, "#26775f"));
    out.push(linePaths(rows, row => row.price, row => row.financeFeasible ? row.requiredSales : null, l, "#5059b4"));
    const reference = state._inputs.reference;
    out.push(`<line x1="${x(reference)}" x2="${x(reference)}" y1="${top}" y2="${bottom}" stroke="#a97c2c" stroke-dasharray="4 4"/>`);
    if (selected) {
      const xx = x(selected.price);
      out.push(`<line x1="${xx}" x2="${xx}" y1="${top}" y2="${bottom}" stroke="#68738e" stroke-dasharray="2 4"/><circle cx="${xx}" cy="${y(selected.quantity)}" r="5" fill="#26775f" stroke="#fff" stroke-width="2"/>`);
      if (selected.financeFeasible) out.push(`<circle cx="${xx}" cy="${y(selected.requiredSales)}" r="5" fill="#5059b4" stroke="#fff" stroke-width="2"/>`);
    }
    out.push(`</g><rect data-chart-hit="price" x="${left}" y="${top}" width="${width - left - right}" height="${bottom - top}" fill="transparent"/>`);
    const clipped = rows.some(row => row.financeFeasible && row.requiredSales > l.maxY);
    $("decisionCurveNote").textContent = `点击曲线区域可选价。浅绿色区间内的相邻候选均预计达标，最终以具体候选的准入判断为准。${clipped ? `财务门槛超过 ${Math.round(l.maxY).toLocaleString("zh-CN")} 件的部分截在图外，具体数值见明细。` : ""}阴影带为弹性参数对应范围，不是未来销量预测区间。`;
    return `<svg class="decision-curve-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="成交价格与销量双曲线">${out.join("")}</svg><div class="decision-tooltip" role="tooltip" hidden></div>`;
  }

  function frontierSvg(frontier) {
    const rows = frontier.rows;
    const feasible = rows.filter(row => row.candidate);
    const maxValue = Math.max(...feasible.map(row => row.candidate.quantity), 1) * 1.15;
    const l = chartLayout("decisionFrontier", 0, 1, maxValue, true);
    state._frontierLayout = l;
    const { width, height, left, right, top, bottom, x, y } = l;
    const out = [`<title>利润率至少达到多少，最多预计能卖多少</title><desc>每个点都是该利润率底线下销量最多的方案。绿色点为对比起点，紫色点为试算目标。两个点的高度差表示最大预测销量的变化。点击目标会选中对应价格；未找到达标价格时留空。</desc>`, axes(l, value => `${Math.round(value * 100)}%`, "利润率至少达到多少", "最多预测销量（件 / 4 周）")];
    out.push(linePaths(rows, row => row.targetMargin, row => row.candidate?.quantity ?? null, l, "#5059b4", true));
    // Isolated feasible targets remain visible and directly selectable.
    feasible.forEach(row => out.push(`<circle data-frontier-margin="${row.targetMargin}" cx="${x(row.targetMargin)}" cy="${y(row.candidate.quantity)}" r="2.3" fill="#5059b4"/>`));
    const selected = rows.find(row => Math.abs(row.targetMargin - state.targetMargin) < 1e-8);
    const reference = rows.find(row => Math.abs(row.targetMargin - state.referenceMargin) < 1e-8);
    out.push(`<line x1="${x(state.referenceMargin)}" x2="${x(state.referenceMargin)}" y1="${top}" y2="${bottom}" stroke="#26775f" stroke-dasharray="4 4"/>`);
    if (reference?.candidate) out.push(`<circle cx="${x(state.referenceMargin)}" cy="${y(reference.candidate.quantity)}" r="7" fill="#26775f" stroke="#fff" stroke-width="2"/>`);
    if (reference?.candidate && selected?.candidate) out.push(`<path d="M${x(state.referenceMargin)},${y(reference.candidate.quantity)}H${x(state.targetMargin)}V${y(selected.candidate.quantity)}" fill="none" stroke="#8791be" stroke-dasharray="3 4"/>`);
    out.push(`<line x1="${x(state.targetMargin)}" x2="${x(state.targetMargin)}" y1="${top}" y2="${bottom}" stroke="#5059b4" stroke-dasharray="4 4"/>`);
    if (selected?.candidate) out.push(`<circle cx="${x(state.targetMargin)}" cy="${y(selected.candidate.quantity)}" r="5" fill="#5059b4" stroke="#fff" stroke-width="2"/>`);
    out.push(`<rect data-chart-hit="frontier" x="${left}" y="${top}" width="${width - left - right}" height="${bottom - top}" fill="transparent"/>`);
    if (!feasible.length) out.push(`<text x="${(left + width - right) / 2}" y="${(top + bottom) / 2}" text-anchor="middle" fill="#9a5960">当前候选范围内均不可达</text>`);
    return `<svg class="decision-curve-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="利润率底线与最多预测销量">${out.join("")}</svg><div class="decision-tooltip" role="tooltip" hidden></div>`;
  }

  function renderFrontierComparison(frontier) {
    const reference = frontier.rows.find(row => Math.abs(row.targetMargin - state.referenceMargin) < 1e-8);
    const target = frontier.rows.find(row => Math.abs(row.targetMargin - state.targetMargin) < 1e-8);
    const options = frontier.rows.map(row => `<option value="${row.targetMargin}">至少 ${percent(row.targetMargin)}${row.candidate ? "" : " · 未找到达标价格"}</option>`).join("");
    [["decisionFrontierReference", state.referenceMargin], ["decisionFrontierTarget", state.targetMargin]].forEach(([id, value]) => {
      $(id).disabled = false;
      $(id).innerHTML = options;
      $(id).value = String(value);
    });
    const card = (label, point, margin, current) => `<section class="decision-frontier-card${current ? " current" : ""}${point?.candidate ? "" : " unavailable"}"><h3>${label} · 至少 ${percent(margin)}</h3>${point?.candidate ? `<span>4 周预计最多能卖</span><strong>${units(point.candidate.quantity)}</strong><p>对应售价 ${money(point.candidate.price)}</p>` : `<strong>未找到达标价格</strong><p>当前候选价格范围内没有可选方案。</p>`}</section>`;
    const referenceLabel = percent(state.referenceMargin), targetLabel = percent(state.targetMargin);
    const direction = state.targetMargin > state.referenceMargin ? "提高" : "降低";
    let conclusion, explanation;
    if (!reference?.candidate || !target?.candidate) {
      conclusion = "至少一个目标下未找到达标价格，无法计算销量差。";
      explanation = "这表示当前价格范围内没有符合要求的方案，不能按零销量计算。可降低对应目标后再比较。";
    } else if (Math.abs(state.targetMargin - state.referenceMargin) < 1e-8) {
      conclusion = `两边都是 ${targetLabel}，最大预测销量相同。`;
      explanation = "修改「试算目标」即可查看变化，例如比较 40% 和 60% 的要求。";
    } else {
      const difference = target.candidate.quantity - reference.candidate.quantity;
      const changed = Math.abs(difference) >= 0.05;
      const rate = reference.candidate.quantity > 0 ? `（${percent(Math.abs(difference) / reference.candidate.quantity)}）` : "";
      conclusion = `利润率底线从 ${referenceLabel} ${direction}到 ${targetLabel}，最大预测销量${changed ? `约${difference < 0 ? "减少" : "增加"} ${units(Math.abs(difference))}${rate}` : "不变"}。`;
      explanation = changed
        ? `两个点的高度相差约 ${units(Math.abs(difference))}，就是两种要求下销量空间的差。两边各自选择预计卖得最多的达标价格；差值按未四舍五入的预测值计算。`
        : `在这两个要求下，最多都预计卖 ${units(target.candidate.quantity)}；当前价格范围内，销量空间没有变化。`;
    }
    $("decisionFrontierComparison").innerHTML = `<div class="decision-frontier-cards">${card("对比起点", reference, state.referenceMargin, false)}${card("试算目标", target, state.targetMargin, true)}</div><div class="decision-frontier-result"><strong>${conclusion}</strong><p>${explanation}</p></div>`;
    $("decisionFrontierDetail").textContent = "点击曲线上的目标，或修改「试算目标」，会同步选中该目标下预计卖得最多的价格。「对比起点」仅用于比较。以上比较各目标下的最大预测销量；上方手动选价结果可能不同。范围限于当前候选价格，销量均为预测。";
  }

  function renderCharts() {
    if (!state._comparison?.rows.length || !state._frontier) return;
    $("decisionCurve").innerHTML = decisionCurveSvg(state._comparison.rows);
    $("decisionFrontier").innerHTML = frontierSvg(state._frontier);
  }

  function renderEmpty(message) {
    state._comparison = null; state._frontier = null; state._inputs = null;
    ["decisionSummary", "decisionBasis", "decisionRecommendations", "decisionSelection", "decisionCurveLegend", "decisionCurveNote", "decisionFrontierDetail", "decisionFrontierComparison", "decisionCostDetail", "decisionPriceRange"].forEach(id => { $(id).innerHTML = ""; $(id).textContent = ""; });
    ["decisionCurve", "decisionFrontier", "decisionTableWrap"].forEach(id => { $(id).innerHTML = `<div class="decision-empty">${escapeHtml(message)}</div>`; });
    ["decisionPriceSelect", "decisionFrontierTarget", "decisionFrontierReference"].forEach(id => { $(id).innerHTML = ""; $(id).disabled = true; });
  }

  function renderTable(comparison) {
    const original = state._inputs.reference;
    const important = [original, state.selectedPrice, comparison.recommended?.price, comparison.maxDemand?.price,
      ...[-.2, -.1, -.05, .05, .1, .2].map(change => Math.round(original * (1 + change) * 100) / 100)];
    const rows = state.showAll ? comparison.rows : comparison.rows.filter(row => important.some(price => equalPrice(price, row.price)));
    $("decisionTableNote").textContent = `目标 ${percent(state.targetMargin)} · ${comparison.rows.length} 个候选价${state.showAll ? "" : `，当前展示 ${rows.length} 个关键候选`} · 销量按未取整数值判断准入。`;
    $("decisionTableWrap").innerHTML = `<table class="decision-detail-table"><thead><tr><th>候选成交价</th><th>预测销量</th><th>财务达标销量</th><th>预测贡献利润</th><th>预测利润率</th><th>准入判断</th><th>操作</th></tr></thead><tbody>${rows.map(row => {
      const selected = equalPrice(row.price, state.selectedPrice);
      const tags = [equalPrice(row.price, original) ? "原价" : "", equalPrice(row.price, comparison.maxDemand?.price) ? "达标销量最大" : "", equalPrice(row.price, comparison.recommended?.price) ? "达标利润最高" : ""].filter(Boolean).join(" · ");
      return `<tr class="${selected ? "selected" : ""}"><td><strong>${money(row.price)}</strong><small>${tags || `${row.change >= 0 ? "+" : ""}${percent(row.change)}`}</small></td><td>${units(row.quantity)}</td><td>${row.financeFeasible ? units(row.requiredSales) : "不可达"}</td><td>${money(row.profit)}</td><td>${percent(row.margin)}</td><td><span class="decision-status ${statusClass(row)}">${statusText(row)}</span></td><td><button class="decision-button" type="button" data-decision-price="${row.price}" aria-pressed="${selected}">${selected ? "已选中" : "查看"}</button></td></tr>`;
    }).join("")}</tbody></table>`;
  }

  function renderRecommendations(comparison) {
    if (!comparison.recommended) {
      $("decisionRecommendations").innerHTML = `<div class="decision-recommendation empty"><h3>目标 ${percent(state.targetMargin)}：当前候选范围内不可达</h3><p>没有候选价格的预测销量覆盖财务门槛。可调低利润率目标，或回到活动方案调整成本、玩法与投放后重新测算。</p></div>`;
      return;
    }
    $("decisionRecommendations").innerHTML = [["达标候选中 · 销量最大", comparison.maxDemand], ["达标候选中 · 利润最高", comparison.recommended]].map(([title, row]) => `<section class="decision-recommendation"><h3>${title}</h3><strong>${money(row.price)}</strong><p>预测 ${units(row.quantity)} · 贡献利润 ${money(row.profit)} · 利润率 ${percent(row.margin)}</p><button type="button" class="decision-button" data-decision-price="${row.price}" aria-pressed="${equalPrice(row.price, state.selectedPrice)}">查看这个方案</button></section>`).join("");
  }

  function renderDecision() {
    const activity = activities.find(item => item.id === state.activityId) || activities[0];
    const product = productsForActivity(activity).find(item => item.key === state.productKey) || productsForActivity(activity)[0];
    $("decisionActivitySelect").value = activity?.id || "";
    $("decisionTargetMargin").value = String(state.targetMargin * 100);
    $("decisionTargetValue").textContent = percent(state.targetMargin);
    $("decisionRates").innerHTML = CONFIG.targetMargins.map(margin => `<button type="button" class="decision-button" data-decision-margin="${margin}" aria-pressed="${Math.abs(margin - state.targetMargin) < 1e-8}">${percent(margin)}</button>`).join("");
    if (!activity || !product) { renderEmpty("当前活动没有可用商品。"); return; }
    const inputs = scenarioInputs(activity, product);
    if (!inputs) { renderEmpty("当前活动缺少可用市场历史或价格弹性，暂时无法生成价格比较。"); return; }
    state._inputs = inputs;
    const comparison = FLOW.evaluatePriceRange(inputs, rangeOptions());
    if (comparison.error || !comparison.rows.length) { renderEmpty(comparison.error || "当前活动没有有效候选价格。"); return; }
    state._comparison = comparison;
    const selected = comparison.rows.find(row => equalPrice(row.price, state.selectedPrice)) || comparison.baseline;
    state.selectedPrice = selected.price;
    const frontier = frontierFor(inputs);
    if (frontier.error) { renderEmpty(frontier.error); return; }
    state._frontier = frontier;
    $("decisionPriceSelect").disabled = false;
    $("decisionPriceSelect").innerHTML = comparison.rows.map(row => `<option value="${row.price}">${money(row.price)}${equalPrice(row.price, inputs.reference) ? " · 原价" : ""} · ${statusText(row)}</option>`).join("");
    $("decisionPriceSelect").value = String(selected.price);
    $("decisionPriceRange").textContent = `${money(comparison.rows[0].price)}–${money(comparison.rows.at(-1).price)} · ${comparison.rows.length} 个候选价 · 原价 ${money(inputs.reference)}`;
    const costs = inputs.costs;
    $("decisionBasis").innerHTML = [["原活动价", money(inputs.reference)], ["单位变动成本", money(costs.unitVariableCost)], ["活动固定费用", money(costs.fixedCost)], ["共同评价周期", `${inputs.horizonWeeks} 周`]].map(([label, value]) => `<div><span>${label}</span><strong>${value}</strong></div>`).join("");
    $("decisionCostDetail").textContent = `商品 ${money(costs.product)}＋赠品 ${money(costs.gift)}＋玩法 ${money(costs.playIncrement)}＝单位变动成本 ${money(costs.unitVariableCost)}；固定费用 ${money(costs.fixedCost)}。`;
    const gap = selected.financeFeasible ? selected.quantity - selected.requiredSales : null;
    $("decisionSelection").innerHTML = `<span class="decision-status ${statusClass(selected)}">${statusText(selected)}</span><strong>选中 ${money(selected.price)} · 目标 ${percent(state.targetMargin)}</strong><p>${selected.financeFeasible ? `市场预测 ${units(selected.quantity)}，财务要求至少 ${units(selected.requiredSales)}，${gap >= 0 ? "超出" : "缺口"} ${units(Math.abs(gap))}。${selected.pointPass ? selected.intervalPass ? "弹性参数范围下限也覆盖门槛。" : "仅点估计覆盖门槛，弹性参数范围下限未覆盖。" : ""}` : `该价格与成本下，增加销量也无法达到目标；市场预测仍为 ${units(selected.quantity)}。`}</p>`;
    const summary = [["选中候选成交价", money(selected.price), `${activity.title} · ${activity.channel}${inputs.linked.reusedHistory ? " · 同渠道历史复用" : ""}`], ["4 周市场预测销量", units(selected.quantity), `弹性参数对应范围 ${units(selected.quantityLow)}–${units(selected.quantityHigh)}`], ["4 周预计贡献利润", money(selected.profit), `较原价 ${selected.incrementalProfit >= 0 ? "+" : ""}${money(selected.incrementalProfit)}`], ["预计活动贡献利润率", percent(selected.margin), `目标 ${percent(state.targetMargin)} · ${statusText(selected)}`]];
    $("decisionSummary").innerHTML = summary.map(([label, value, note]) => `<div class="decision-stat"><div class="decision-stat-label">${label}</div><div class="decision-stat-value">${value}</div><div class="decision-stat-note">${escapeHtml(note)}</div></div>`).join("");
    renderRecommendations(comparison);
    renderFrontierComparison(frontier);
    $("decisionCurveLegend").innerHTML = `<span class="decision-legend-item"><i class="decision-legend-line market"></i>市场预测销量</span><span class="decision-legend-item"><i class="decision-legend-line finance"></i>财务达标销量</span><span class="decision-legend-item"><i class="decision-legend-line interval"></i>弹性参数对应范围</span><span class="decision-legend-item"><i class="decision-legend-line reference"></i>原活动价</span>`;
    renderCharts();
    renderTable(comparison);
  }

  function nearestPoint(event, kind) {
    const container = $(kind === "price" ? "decisionCurve" : "decisionFrontier");
    const svg = container.querySelector?.("svg");
    const layout = kind === "price" ? state._priceLayout : state._frontierLayout;
    const rows = kind === "price" ? state._comparison?.rows : state._frontier?.rows;
    if (!svg || !layout || !rows?.length || !Number.isFinite(event.clientX)) return null;
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return null;
    const pixel = (event.clientX - rect.left) / rect.width * layout.width;
    if (pixel < layout.left || pixel > layout.width - layout.right) return null;
    const value = layout.minX + (pixel - layout.left) / (layout.width - layout.left - layout.right) * (layout.maxX - layout.minX);
    const key = kind === "price" ? "price" : "targetMargin";
    return rows.reduce((best, row) => Math.abs(row[key] - value) < Math.abs(best[key] - value) ? row : best, rows[0]);
  }

  function bindChart(id, kind) {
    const container = $(id);
    container.addEventListener("click", event => {
      const direct = event.target.closest?.(kind === "price" ? "[data-decision-price]" : "[data-frontier-margin]");
      if (direct) { kind === "price" ? choosePrice(Number(direct.dataset.decisionPrice)) : selectFrontier(Number(direct.dataset.frontierMargin)); return; }
      const point = nearestPoint(event, kind);
      if (point) kind === "price" ? choosePrice(point.price) : selectFrontier(point.targetMargin);
    });
    container.addEventListener("pointermove", event => {
      const tooltip = container.querySelector?.(".decision-tooltip");
      const point = nearestPoint(event, kind);
      if (!tooltip) return;
      if (!point) { tooltip.hidden = true; return; }
      tooltip.innerHTML = kind === "price" ? `<strong>候选价 ${money(point.price)}</strong>市场预测 ${units(point.quantity)}<br>财务门槛 ${point.financeFeasible ? units(point.requiredSales) : "不可达"}<br>${statusText(point)}` : `<strong>利润率至少 ${percent(point.targetMargin)}</strong>${point.candidate ? `预计最多能卖 ${units(point.candidate.quantity)}<br>对应售价 ${money(point.candidate.price)}` : "未找到达标价格"}`;
      tooltip.hidden = false;
      const rect = container.getBoundingClientRect();
      tooltip.style.left = `${Math.max(8, Math.min(event.clientX - rect.left + 14, rect.width - tooltip.offsetWidth - 8))}px`;
      tooltip.style.top = "36px";
    });
    container.addEventListener("pointerleave", () => { const tooltip = container.querySelector?.(".decision-tooltip"); if (tooltip) tooltip.hidden = true; });
  }

  function initActivitySelect() {
    const available = activities.filter(activity => productsForActivity(activity).length);
    const select = $("decisionActivitySelect");
    select.innerHTML = available.map(activity => `<option value="${escapeHtml(activity.id)}">${escapeHtml(activity.title)} · ${escapeHtml(activity.channel)}</option>`).join("");
    if (!available.some(activity => activity.id === state.activityId)) state.activityId = available[0]?.id || "";
    select.value = state.activityId;
    select.addEventListener("change", event => {
      state.activityId = event.target.value;
      const context = NAV?.set({ activityId: state.activityId, selectedPrice: null });
      state.productKey = context?.productKey || productsForActivity(activities.find(item => item.id === state.activityId))[0]?.key || "";
      state.selectedPrice = null; state.extraPrice = null; state.frontierCache = null;
      renderDecision();
    });
  }

  initActivitySelect();
  $("decisionTargetMargin").addEventListener("input", event => setTargetMargin(Number(event.target.value) / 100));
  $("decisionPriceSelect").addEventListener("change", event => choosePrice(Number(event.target.value)));
  $("decisionFrontierTarget").addEventListener("change", event => selectFrontier(Number(event.target.value)));
  $("decisionFrontierReference").addEventListener("change", event => {
    const margin = Number(event.target.value);
    if (!Number.isFinite(margin) || margin < 0 || margin > 1 || !state._frontier) return;
    state.referenceMargin = margin;
    renderFrontierComparison(state._frontier);
    $("decisionFrontier").innerHTML = frontierSvg(state._frontier);
  });
  $("decisionRates").addEventListener("click", event => { const button = event.target.closest?.("[data-decision-margin]"); if (button) setTargetMargin(Number(button.dataset.decisionMargin)); });
  ["decisionRecommendations", "decisionTableWrap"].forEach(id => $(id).addEventListener("click", event => { const button = event.target.closest?.("[data-decision-price]"); if (button) choosePrice(Number(button.dataset.decisionPrice)); }));
  $("decisionShowAll").addEventListener("change", event => { state.showAll = event.target.checked; if (state._comparison) renderTable(state._comparison); });
  bindChart("decisionCurve", "price");
  bindChart("decisionFrontier", "frontier");
  renderDecision();
  if (typeof ResizeObserver !== "undefined") {
    let lastWidth = 0;
    new ResizeObserver(entries => { const width = entries[0].contentRect.width; if (Math.abs(width - lastWidth) > 1) { lastWidth = width; renderCharts(); } }).observe($("decisionCurve"));
  }
})();

