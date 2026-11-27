/* PROYA workbench: all views share the same exported skincare SKU histories and fitted models. */
(function () {
  "use strict";

  const APP = window.APP_DATA;
  const MODEL_LAB = window.MARKET_DEMO_RESULTS;
  const DEMO = MODEL_LAB?.marketDemo;
  const MODEL_OUTPUTS = MODEL_LAB?.modelExports;
  const SCENARIO_UTILS = window.MarketScenarioUtils;
  const FLOW = window.MarketDecisionFlow;
  const FLOW_VIEW = window.MarketFlowView;
  const DECISION_CONFIG = APP && APP.decisionAgentDemo;
  const SHARED_CONFIG = APP && APP.sharedScenarioDemo;
  const NAV = window.ScenarioNavigation;
  if (!APP || !DEMO) throw new Error("Missing PROYA marketDemo export.");
  if (!MODEL_OUTPUTS) throw new Error("Missing PROYA modelExports.");
  if (!MODEL_LAB || !window.MarketShapView || !window.MarketElasticityView) throw new Error("Missing multi-SKU demo results/views.");
  if (!SCENARIO_UTILS || !DECISION_CONFIG) throw new Error("Missing shared market scenario utilities/config.");
  if (!FLOW || !FLOW_VIEW) throw new Error("Missing market decision workflow.");

  const $ = id => document.getElementById(id);
  const html = value => String(value ?? "").replace(/[&<>\"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
  })[character]);
  const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });
  const decimal = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const money = value => `¥${Number(value || 0).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const count = value => number.format(Math.round(Number(value) || 0));
  const pct = value => `${(Number(value) * 100).toFixed(1)}%`;

  const activities = APP.activities || [];
  const products = MODEL_LAB.products.map(product => ({ ...product, key: product.skuId, categoryName: product.category }));
  const productByKey = new Map(products.map(product => [product.key, product]));
  const storeById = new Map(DEMO.stores.map(store => [store.storeId, store]));
  const rows = expandSalesRows();
  const channels = [...new Set(DEMO.stores.map(store => store.channel))];
  const split = DEMO.period;
  const navigationContext = NAV?.get();
  const requestedView = new URLSearchParams(window.location?.search || "").get("view");
  const requestedSku = new URLSearchParams(window.location?.search || "").get("sku");
  const state = {
    activityId: navigationContext?.activityId || (activities.some(activity => activity.id === APP.meta.currentActivityId)
      ? APP.meta.currentActivityId : activities[0]?.id),
    productKey: products.some(product => product.key === requestedSku) || requestedSku === "all" ? requestedSku
      : ["shap", "elasticity"].includes(requestedView) ? "all" : navigationContext?.productKey || products[0]?.key || "",
    channel: "",
    storeId: "all",
    windowWeeks: 52,
    view: ["overview", "models", "shap", "elasticity", "scenario", "experiment"].includes(requestedView) ? requestedView : "overview",
    split: "test",
    model: "controlled_sku",
    shapSampleId: "",
    elasticityMethod: "dml",
    flowTargetMargin: Number(navigationContext?.targetMargin ?? SHARED_CONFIG?.defaultTargetMargin ?? 0.4),
    flowCandidatePrice: navigationContext?.selectedPrice ?? null,
    scenarioTargetMargin: Number(SHARED_CONFIG?.defaultTargetMargin ?? 0.4)
  };
  if (state.productKey !== navigationContext?.productKey) {
    state.flowCandidatePrice = null;
    NAV?.set({ selectedPrice: null });
  }

  function isDecisionView() {
    return state.view === "scenario" || state.view === "experiment";
  }

  function expandSalesRows() {
    const start = new Date(`${DEMO.period.startWeek}T00:00:00Z`);
    const result = [];
    DEMO.salesSeries.forEach(series => {
      const store = storeById.get(series.storeId);
      const activity = activities.find(item => item.id === series.activityId);
      const product = productByKey.get(String(series.mainCode));
      if (!store || !product) return;
      for (let weekIndex = 0; weekIndex < DEMO.period.weekCount; weekIndex += 1) {
        const weekDate = new Date(start.getTime() + weekIndex * 7 * 86400000);
        const week = weekDate.toISOString().slice(0, 10);
        const unitsSold = Number(series.unitsSold[weekIndex]) || 0;
        const price = Number(series.price[weekIndex]) || 0;
        const stockoutDays = Number(series.stockoutDays[weekIndex]) || 0;
        result.push({
          week,
          weekIndex,
          split: weekIndex < DEMO.period.trainWeeks ? "train"
            : weekIndex < DEMO.period.trainWeeks + DEMO.period.validationWeeks ? "validation" : "test",
          productKey: product.key,
          productName: product.productName,
          category: product.categoryName,
          storeId: store.storeId,
          storeName: store.storeName,
          channel: store.channel,
          activityId: activity?.id || store.activityId,
          unitsSold,
          price,
          revenue: unitsSold * price,
          referencePrice: Number(product.retailPrice) || Number(product.standardPrice) || price,
          promoFlag: Number(series.promoFlag[weekIndex]) || 0,
          promoType: series.promoType[weekIndex] || "无",
          stockoutDays,
          availableDays: Number(series.availableDays[weekIndex]) ?? (7 - stockoutDays),
          adSpend: Number(series.adSpend[weekIndex]) || 0,
          competitorPrice: Number(series.competitorPrice[weekIndex]) || 0,
          prePriceDemandIndex: Number(series.prePriceDemandIndex[weekIndex]) || 1
        });
      }
    });
    return result.sort((a, b) => a.weekIndex - b.weekIndex || a.storeId.localeCompare(b.storeId));
  }

  function currentActivity() {
    return activities.find(activity => activity.id === state.activityId) || activities[0];
  }

  function productForActivity(activity) {
    if (productByKey.has(state.productKey)) return productByKey.get(state.productKey);
    const row = activity?.categoryRows?.find(item => String(item.mainCode || item.materialNo || item.unifiedCode || item.product) === state.productKey)
      || activity?.categoryRows?.[0];
    if (!row) return products[0];
    const key = String(row.mainCode || row.materialNo || row.unifiedCode || row.product).trim();
    return productByKey.get(key) || products[0];
  }

  function activityRecord(activity) {
    return (activity?.calculationRecords || [])[0] || null;
  }

  function recordPrice(activity, product) {
    if (product?.isSupplemental) return Number(product.standardPrice);
    const record = activityRecord(activity);
    const parsed = Number(record?.extremeFinalPrice ?? record?.results?.["极限最终到手价"]);
    return Number.isFinite(parsed) && parsed > 0
      ? parsed : Number(product?.standardPrice || product?.retailPrice || 0);
  }

  function selectedPlayIndexes(activity) {
    const record = activityRecord(activity);
    if (record && Array.isArray(record.playIndexes)) return record.playIndexes.map(Number);
    return (activity?.playRows || []).map((play, index) => play.joined === "是" ? index : -1).filter(index => index >= 0);
  }

  function selectedPlayNames(activity) {
    const record = activityRecord(activity);
    if (record?.playNames?.length) return record.playNames;
    return selectedPlayIndexes(activity).map(index => {
      const play = activity.playRows?.[index];
      return play ? `${play.playType || "玩法"} ${play.playName || ""}`.trim() : "";
    }).filter(Boolean);
  }

  function filteredRows(windowWeeks = state.windowWeeks, ignoreWindow = false) {
    const startIndex = ignoreWindow ? 0 : Math.max(0, split.weekCount - Number(windowWeeks));
    return rows.filter(row => (state.productKey === "all" || row.productKey === state.productKey)
      && (state.channel === "all" || row.channel === state.channel)
      && (state.storeId === "all" || row.storeId === state.storeId)
      && row.weekIndex >= startIndex);
  }

  function allProductRows(windowWeeks = split.weekCount) {
    const startIndex = Math.max(0, split.weekCount - Number(windowWeeks));
    return rows.filter(row => row.weekIndex >= startIndex
      && (state.channel === "all" || row.channel === state.channel)
      && (state.storeId === "all" || row.storeId === state.storeId));
  }

  function populateSelect(select, options, value, placeholder = "") {
    select.innerHTML = options.map(option => `<option value="${html(option.value)}">${html(option.label)}</option>`).join("");
    if (options.some(option => String(option.value) === String(value))) select.value = String(value);
    else if (options.length) select.value = String(options[0].value);
    if (placeholder) select.setAttribute("aria-label", placeholder);
  }

  function initFilters() {
    const activityOptions = activities.map(activity => ({
      value: activity.id,
      label: `${activity.title || activity.requirementNo || activity.id} · ${activity.channel || "未标渠道"}`
    }));
    populateSelect($("marketActivity"), activityOptions, state.activityId, "选择活动方案");
    populateProductOptions();
    populateChannelOptions(["shap", "elasticity"].includes(state.view) ? "all" : currentActivity()?.channel);
    populateStoreOptions();
    $("marketWindow").value = String(state.windowWeeks);
  }

  function populateProductOptions() {
    const options = products.map(product => ({ value: product.key, label: product.shortName || product.productName }));
    if (!isDecisionView()) options.unshift({ value: "all", label: `全部 ${products.length} 个珀莱雅 SKU` });
    populateSelect($("marketProduct"), options, state.productKey, "选择珀莱雅商品 SKU");
    state.productKey = $("marketProduct").value;
  }

  function populateChannelOptions(preferred) {
    const channelOptions = [{ value: "all", label: "全部渠道" }, ...channels.map(channel => ({ value: channel, label: channel }))];
    const selected = preferred && channels.includes(preferred) ? preferred : (state.channel || "all");
    populateSelect($("marketChannel"), channelOptions, selected, "筛选销售渠道");
    state.channel = $("marketChannel").value;
  }

  function populateStoreOptions(preferred = state.storeId) {
    const filteredStores = state.channel === "all" ? DEMO.stores : DEMO.stores.filter(store => store.channel === state.channel);
    const options = [{ value: "all", label: "全部销售单元" }, ...filteredStores.map(store => ({ value: store.storeId, label: store.storeName }))];
    populateSelect($("marketStore"), options, preferred, "筛选销售单元");
    state.storeId = $("marketStore").value;
  }

  function selectedSkuIds() {
    return state.productKey === "all" ? products.map(product => product.key) : [state.productKey];
  }

  function renderAnalysisContext() {
    const allChannels = state.view === "elasticity";
    const fixedActivityChannel = isDecisionView() && !productForActivity(currentActivity())?.isSupplemental;
    $("marketChannel").disabled = allChannels || fixedActivityChannel;
    $("marketStore").disabled = allChannels || fixedActivityChannel;
    $("marketActivity").disabled = state.productKey === "all" || Boolean(productByKey.get(state.productKey)?.isSupplemental);
    $("marketChannel").value = allChannels ? "all" : state.channel;
    if (allChannels) {
      populateSelect($("marketStore"), [{ value: "all", label: "全部销售单元" }], "all");
    } else {
      populateStoreOptions(state.storeId);
    }
    $("marketWindow").disabled = state.view !== "overview";
    $("scenarioContextMount").hidden = state.productKey === "all" || Boolean(productByKey.get(state.productKey)?.isSupplemental);
    const scope = allChannels
      ? "每个 SKU 使用全部 5 个渠道的训练样本估计弹性；渠道筛选不重新估计。调价模拟使用同一份 DML 结果。"
      : state.view === "shap" ? "SHAP 解释当前商品与渠道的测试期预测；全局排序与局部解释来自同一已训练模型。"
      : isDecisionView() ? (fixedActivityChannel ? "原活动调价绑定该活动的商品、渠道和销售单元，沿用同一财务价格与成本。" : "按当前商品与销售渠道，计算价格、销量及贡献利润。")
      : "";
    $("marketAnalysisScope").textContent = scope;
    $("marketAnalysisScope").hidden = !scope;
  }

  function renderPlanContext() {
    const activity = currentActivity();
    const product = productForActivity(activity);
    if (state.productKey === "all" || product?.isSupplemental) {
      const all = state.productKey === "all";
      $("marketPlanContext").innerHTML = `<div class="plan-context-copy"><div class="plan-context-title">${html(all ? "珀莱雅护肤品 · 多 SKU 价格响应" : product.productName)}</div><div class="plan-context-detail">${html(all ? products.map(item => item.shortName || item.productName).join(" / ") : `${product.category} · 参考价 ${money(product.referencePrice)}`)}</div></div><div class="plan-price">${all ? `${products.length} SKU × ${DEMO.stores.length} 渠道` : money(product.standardPrice)}<span style="display:block;color:#9297a5;font-size:9px;font-weight:500">${all ? "" : "基准价"}</span></div>`;
      return;
    }
    const plays = selectedPlayNames(activity);
    const price = recordPrice(activity, product);
    const names = plays.slice(0, 3).map(name => `<span class="selected-play">${html(name)}</span>`).join("");
    const extra = plays.length > 3 ? `<span class="selected-play">+${plays.length - 3} 条玩法</span>` : "";
    $("marketPlanContext").innerHTML = `
      <div class="plan-context-copy">
        <div class="plan-context-title">${html(activity?.title || "当前活动")} · ${html(activity?.channel || "")}</div>
        <div class="plan-context-detail">${html(product?.productName || "商品待配置")} · 已关联 ${plays.length} 条活动玩法
          <span class="selected-play-list">${names}${extra}</span>
        </div>
      </div>
      <div class="plan-price">${money(price)}<span style="display:block;color:#9297a5;font-size:9px;font-weight:500;text-align:right">当前方案到手价</span></div>`;
  }

  function formatSplitLabel(value) {
    return value === "train" ? "训练集 · 前 78 周" : value === "validation" ? "验证集 · 中间 13 周" : "测试集 · 最后 13 周";
  }

  function sum(values) { return values.reduce((total, value) => total + (Number(value) || 0), 0); }
  function average(values) { return values.length ? sum(values) / values.length : 0; }

  function makeKpis(items) {
    return `<section class="market-kpis">${items.map(item => `
      <div class="market-kpi ${html(item.tone || "")}">
        <div class="market-kpi-label">${html(item.label)}</div>
        <div class="market-kpi-value">${html(item.value)}</div>
        <div class="market-kpi-note">${html(item.note || "")}</div>
      </div>`).join("")}</section>`;
  }

  function groupSumByWeek(items, field) {
    const map = new Map();
    items.forEach(row => {
      if (!map.has(row.weekIndex)) map.set(row.weekIndex, { week: row.week, weekIndex: row.weekIndex, value: 0 });
      map.get(row.weekIndex).value += Number(row[field]) || 0;
    });
    return [...map.values()].sort((a, b) => a.weekIndex - b.weekIndex);
  }

  function groupByStore(items) {
    const map = new Map();
    items.forEach(row => {
      if (!map.has(row.storeId)) map.set(row.storeId, []);
      map.get(row.storeId).push(row);
    });
    return map;
  }

  function niceAxisMax(value) {
    if (!Number.isFinite(value) || value <= 0) return 10;
    const rough = value / 5;
    const power = 10 ** Math.floor(Math.log10(rough));
    const fraction = rough / power;
    const step = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
    return step * power * 5;
  }

  function lineChartSvg(seriesList, labels, axisLabel = "件 / 周") {
    const width = 900, height = 304, left = 62, right = 24, top = 25, bottom = 246;
    const plotWidth = width - left - right, plotHeight = bottom - top;
    const allValues = seriesList.flatMap(series => series.values).filter(Number.isFinite);
    const maxY = niceAxisMax(Math.max(...allValues, 1) * 1.06);
    const x = index => labels.length <= 1 ? left + plotWidth / 2 : left + index * plotWidth / (labels.length - 1);
    const y = value => bottom - Math.max(0, value) / maxY * plotHeight;
    const pieces = [];
    for (let tick = 0; tick <= 5; tick += 1) {
      const value = maxY * tick / 5;
      const yy = y(value);
      pieces.push(`<line x1="${left}" y1="${yy}" x2="${width - right}" y2="${yy}" stroke="#ececf2"/>`);
      pieces.push(`<text x="${left - 9}" y="${yy + 4}" text-anchor="end" fill="#969baa" font-size="10">${count(value)}</text>`);
    }
    const tickIndexes = [...new Set([0, Math.round((labels.length - 1) / 3), Math.round(2 * (labels.length - 1) / 3), Math.max(0, labels.length - 1)])];
    tickIndexes.forEach(index => {
      if (labels[index] === undefined) return;
      const xx = x(index);
      pieces.push(`<line x1="${xx}" y1="${bottom}" x2="${xx}" y2="${bottom + 4}" stroke="#cbd0dd"/>`);
      pieces.push(`<text x="${xx}" y="${bottom + 20}" text-anchor="middle" fill="#818696" font-size="9">${html(labels[index])}</text>`);
    });
    pieces.push(`<text x="${left}" y="14" fill="#8c91a0" font-size="9">${html(axisLabel)}</text>`);
    pieces.push(`<line x1="${left}" y1="${bottom}" x2="${width - right}" y2="${bottom}" stroke="#dfe0e8"/>`);
    seriesList.forEach(series => {
      const points = series.values.map((value, index) => [x(index), y(value)]).filter((point, index) => Number.isFinite(series.values[index]));
      if (!points.length) return;
      const path = points.map((point, index) => `${index ? "L" : "M"}${point[0].toFixed(2)},${point[1].toFixed(2)}`).join(" ");
      pieces.push(`<path d="${path}" fill="none" stroke="${series.color}" stroke-width="2.6" ${series.dash ? `stroke-dasharray="${series.dash}"` : ""} stroke-linecap="round" stroke-linejoin="round"/>`);
      if (points.length <= 18) points.forEach(point => pieces.push(`<circle cx="${point[0]}" cy="${point[1]}" r="3" fill="#fff" stroke="${series.color}" stroke-width="1.7"/>`));
    });
    return `<svg class="market-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${html(axisLabel)}趋势图">${pieces.join("")}</svg>`;
  }

  function renderBarList(entries, unit = "件") {
    const max = Math.max(...entries.map(item => Number(item.value) || 0), Number.EPSILON);
    return `<div class="market-bar-list">${entries.map(item => `
      <div class="market-bar-row">
        <span class="market-bar-label" title="${html(item.label)}">${html(item.label)}</span>
        <span class="market-bar-track"><span class="market-bar-fill" style="display:block;width:${Math.max(0, (Number(item.value) || 0) / max * 100)}%"></span></span>
        <span class="market-bar-value">${html(item.display ?? count(item.value))}${unit ? ` ${unit}` : ""}</span>
      </div>`).join("")}</div>`;
  }

  function renderLegend(items) {
    return `<div class="market-legend">${items.map(item => `<span class="market-legend-item"><i class="market-swatch ${html(item.kind || "")}" style="${item.color ? `border-color:${item.color}` : ""}"></i>${html(item.label)}</span>`).join("")}</div>`;
  }

  function renderOverview() {
    const selected = filteredRows();
    if (!selected.length) return `<div class="empty-state">当前筛选下没有销售记录。</div>`;
    const totalUnits = sum(selected.map(row => row.unitsSold));
    const revenue = sum(selected.map(row => row.revenue));
    const weightedPrice = totalUnits ? revenue / totalUnits : 0;
    const stockoutShare = selected.length ? selected.filter(row => row.stockoutDays > 0).length / selected.length : 0;
    const weekly = groupSumByWeek(selected, "unitsSold");
    const channelRows = allProductRows(state.windowWeeks).filter(row => state.productKey === "all" || row.productKey === state.productKey);
    const channelMap = new Map();
    channelRows.forEach(row => channelMap.set(row.channel, (channelMap.get(row.channel) || 0) + row.unitsSold));
    const channelEntries = [...channelMap.entries()].map(([label, value]) => ({ label, value, display: count(value) })).sort((a, b) => b.value - a.value);
    const recentWeeks = [...new Set(selected.map(row => row.weekIndex))].slice(-8);
    const recent = selected.filter(row => recentWeeks.includes(row.weekIndex)).sort((a, b) => b.weekIndex - a.weekIndex || a.storeId.localeCompare(b.storeId));
    const tableRows = recent.map(row => `<tr><td>${html(row.week)}</td><td>${html(productByKey.get(row.productKey)?.shortName || row.productName)}</td><td>${html(row.channel)}</td><td>${html(row.storeName)}</td><td>${money(row.price)}</td><td>${count(row.unitsSold)}</td><td>${money(row.revenue)}</td><td>${row.promoFlag ? html(row.promoType) : "—"}</td><td>${row.availableDays}/7</td></tr>`).join("");
    $("marketContent").innerHTML = `
      ${makeKpis([
        { label: "区间总销量", value: `${count(totalUnits)} 件`, note: `近 ${state.windowWeeks} 周筛选结果`, tone: "actual" },
        { label: "销售收入", value: money(revenue), note: "销量 × 实际成交价" },
        { label: "销量加权成交价", value: money(weightedPrice), note: "按件数加权" },
        { label: "缺货记录占比", value: pct(stockoutShare), note: `${selected.filter(row => row.stockoutDays > 0).length} / ${selected.length} 周度记录` }
      ])}
      <div class="market-grid">
        <section class="market-panel">
          <div class="market-panel-head"><div><h2>周度销量走势</h2><p>保留零销量与缺货周，不将无货误判为无需求。</p></div><span class="market-inline-badge">${state.windowWeeks} 周</span></div>
          <div class="market-chart-wrap">${lineChartSvg([{ name: "实际销量", values: weekly.map(item => item.value), color: "#26775f" }], weekly.map(item => item.week.slice(5)), "销量（件 / 周）")}</div>
          ${renderLegend([{ label: "实际销量", kind: "actual" }])}
        </section>
        <section class="market-panel">
          <div class="market-panel-head"><div><h2>渠道销量构成</h2><p>所选商品在各销售渠道的周度记录合计。</p></div></div>
          ${renderBarList(channelEntries, "件")}
        </section>
      </div>
      <section class="market-panel" style="margin-top:13px">
        <div class="market-panel-head"><div><h2>最近周度明细</h2><p>实际成交价、促销类型、可售天数与销量一起查看。</p></div></div>
        <div class="market-table-wrap"><table class="market-table"><thead><tr><th>周起始日</th><th>商品 SKU</th><th>渠道</th><th>销售单元</th><th>成交价</th><th>销量</th><th>销售收入</th><th>促销</th><th>可售天数</th></tr></thead><tbody>${tableRows}</tbody></table></div>
      </section>`;
  }

  function renderModels() {
    const selected = MODEL_OUTPUTS.predictions.filter(row => (state.productKey === "all" || row.productKey === state.productKey)
      && row.split === state.split
      && (state.channel === "all" || row.channel === state.channel)
      && (state.storeId === "all" || row.storeId === state.storeId));
    if (!selected.length) { $("marketContent").innerHTML = `<div class="empty-state">当前筛选下没有完整可售的模型评估记录。</div>`; return; }
    const modelNames = MODEL_OUTPUTS.models;
    const metrics = modelNames.map(model => {
      const errors = selected.map(row => Number(row.predictions[model.key]) - row.actualUnits);
      const absoluteError = sum(errors.map(Math.abs));
      const totalActual = sum(selected.map(row => row.actualUnits));
      return {
        ...model,
        n: selected.length,
        mae: average(errors.map(Math.abs)),
        rmse: Math.sqrt(average(errors.map(error => error * error))),
        wape: totalActual ? absoluteError / totalActual : 0
      };
    });
    const chosen = modelNames.find(model => model.key === state.model) || modelNames[0];
    state.model = chosen.key;
    const byWeek = new Map();
    selected.forEach(row => {
      if (!byWeek.has(row.weekIndex)) byWeek.set(row.weekIndex, { weekIndex: row.weekIndex, label: row.week.slice(5), actual: 0, predicted: 0 });
      const group = byWeek.get(row.weekIndex);
      group.actual += row.actualUnits;
      group.predicted += Number(row.predictions[chosen.key]) || 0;
    });
    const curve = [...byWeek.values()].sort((a, b) => a.weekIndex - b.weekIndex);
    const best = [...metrics].sort((a, b) => a.wape - b.wape)[0];
    const modelOptions = modelNames.map(model => `<option value="${html(model.key)}" ${state.model === model.key ? "selected" : ""}>${html(model.label)}</option>`).join("");
    const metricRows = metrics.map(model => `<tr><td>${html(model.label)}</td><td>${count(model.n)}</td><td>${decimal.format(model.mae)}</td><td>${decimal.format(model.rmse)}</td><td>${pct(model.wape)}</td></tr>`).join("");
    const wapeBars = metrics.map(model => ({ label: model.label, value: model.wape, display: pct(model.wape) }));
    const xgb = MODEL_OUTPUTS.xgboost;
    $("marketContent").innerHTML = `
      <div class="market-control-line">
        <label for="marketSplit">评估样本</label><select id="marketSplit">
          <option value="test" ${state.split === "test" ? "selected" : ""}>测试集 · 最后 ${MODEL_OUTPUTS.period.testWeeks} 周</option>
          <option value="validation" ${state.split === "validation" ? "selected" : ""}>验证集 · 中间 ${MODEL_OUTPUTS.period.validationWeeks} 周</option>
          <option value="train" ${state.split === "train" ? "selected" : ""}>训练集 · 前 ${MODEL_OUTPUTS.period.trainWeeks} 周</option>
        </select>
        <label for="marketModel">查看预测曲线</label><select id="marketModel">${modelOptions}</select>
        <span class="market-inline-badge">按验证集 WAPE 选择 XGBoost 参数组 ${Number(xgb.selectedCandidate) + 1}</span>
      </div>
      ${makeKpis([
        { label: "评估记录", value: `${count(selected.length)} 条`, note: "完整可售且销量大于零" },
        { label: "当前模型 WAPE", value: pct(metrics.find(item => item.key === chosen.key)?.wape || 0), note: chosen.label, tone: "model" },
        { label: "本区间最佳 WAPE", value: pct(best.wape), note: best.label, tone: "actual" },
        { label: "销售单元", value: `${new Set(selected.map(row => row.storeId)).size} 个`, note: "使用当前销售渠道与销售单元筛选" }
      ])}
      <div class="market-grid">
        <section class="market-panel">
          <div class="market-panel-head"><div><h2>实际销量与预测销量</h2><p>${html(chosen.label)} · 周度汇总</p></div></div>
          <div class="market-chart-wrap" id="modelChart"></div>${renderLegend([{ label: "实际销量", kind: "actual" }, { label: "预测销量", kind: "model" }])}
        </section>
        <section class="market-panel">
          <div class="market-panel-head"><div><h2>预测误差比较</h2><p>WAPE 越低，当前筛选下的相对误差越小。</p></div></div>
          ${renderBarList(wapeBars, "")}
          <div class="market-table-wrap"><table class="market-table"><thead><tr><th>模型</th><th>记录</th><th>MAE</th><th>RMSE</th><th>WAPE</th></tr></thead><tbody>${metricRows}</tbody></table></div>
        </section>
      </div>
      <p class="market-method-note">${html(chosen.note)}。三种 OLS 均以训练集拟合，价格与销量在对数尺度建模，并用训练残差的 smearing factor 还原件数；XGBoost 候选参数由验证集 WAPE 选择，测试集不参与选型。DML 是价格效应估计方法，不参加预测误差排名。${state.productKey && new Set(MODEL_OUTPUTS.predictions.map(row => row.productKey)).size === 1 ? " 当前只有一个商品，两个 OLS 基线的按商品/共同价格系数在此数据上等价。" : ""}</p>
      ${FLOW_VIEW.modelRoles()}`;
    $("modelChart").innerHTML = lineChartSvg([
      { values: curve.map(item => item.actual), color: "#26775f" },
      { values: curve.map(item => item.predicted), color: "#4f5bd5", dash: "7 5" }
    ], curve.map(item => item.label), "销量（件 / 周）");
  }

  function renderShap() {
    const result = window.MarketShapView.render({ data: { ...MODEL_LAB, shap: { ...MODEL_LAB.shap, rowsData: MODEL_LAB.shap.rowsData.filter(row => state.channel === "all" || storeById.get(row.storeId)?.channel === state.channel) } }, skuIds: selectedSkuIds(), storeId: state.storeId, sampleId: state.shapSampleId });
    state.shapSampleId = result.sampleId;
    $("marketContent").innerHTML = result.html;
  }

  function renderElasticity() {
    $("marketContent").innerHTML = window.MarketElasticityView.render({ data: MODEL_LAB, skuIds: selectedSkuIds(), method: state.elasticityMethod });
  }

  function getActivityCost(activity, product) {
    if (product?.isSupplemental) {
      const base = DEMO.productCosts[product.key];
      const productCost = Number(base.baseUnitVariableCost), gift = Number(base.baseGiftCost);
      return { product: productCost, gift, playIncrement: 0, total: productCost + gift, unitVariableCost: productCost + gift,
        fixedCost: 0, valid: true, source: "补充演示 SKU：使用自身模拟商品与赠品成本；未配置专属活动，固定费用暂设为零" };
    }
    return SCENARIO_UTILS.activityCosts(activity, product, activityRecord(activity));
  }

  function scenarioInputs() {
    const activity = currentActivity();
    const product = productForActivity(activity);
    let store = !product?.isSupplemental ? DEMO.stores.find(item => item.channel === activity?.channel)
      : state.storeId !== "all" ? storeById.get(state.storeId)
      : DEMO.stores.find(item => item.channel === (state.channel !== "all" ? state.channel : activity?.channel));
    if (!store) store = DEMO.stores[0];
    const history = rows.filter(row => row.storeId === store?.storeId && row.productKey === product?.key && row.availableDays === 7 && row.price > 0).sort((a, b) => a.weekIndex - b.weekIndex);
    const lastFour = history.slice(-4);
    const reference = recordPrice(activity, product);
    const fitted = SCENARIO_UTILS.skuElasticity(product?.key);
    const costs = getActivityCost(activity, product);
    return {
      activity, product, store, history, lastFour, reference, fitted, costs,
      baselineWeeklyUnits: SCENARIO_UTILS.baselineAtPrice(lastFour, reference, fitted),
      marketUnitVariableCost: costs.unitVariableCost,
      fixedCost: costs.fixedCost,
      horizonWeeks: Number(SHARED_CONFIG?.horizonWeeks ?? DECISION_CONFIG.horizonWeeks)
    };
  }

  function calculateScenarioAtPrice(price, inputs = scenarioInputs()) {
    return SCENARIO_UTILS.calculateAtPrice(price, inputs);
  }

  function scenarioMarginDomain(inputs) {
    return SCENARIO_UTILS.marginDomain(inputs, DECISION_CONFIG.marketPriceRangePct);
  }

  function scenarioAtTargetMargin(targetMargin, inputs = scenarioInputs()) {
    return SCENARIO_UTILS.solvePriceForMargin(targetMargin, inputs, DECISION_CONFIG.marketPriceRangePct);
  }

  function scenarioCurve(inputs, domain) {
    const points = [];
    for (let marginPercent = domain.minPercent; marginPercent <= domain.maxPercent; marginPercent += 1) {
      const targetMargin = marginPercent / 100;
      points.push(scenarioAtTargetMargin(targetMargin, inputs) || {
        targetMargin, price: null, weeklyQuantity: null, quantity: null, quantityLow: null, quantityHigh: null
      });
    }
    return points;
  }

  function samePriceCheck(inputs, targetMargin) {
    const threshold = SCENARIO_UTILS.requiredSalesForMargin(inputs.reference, inputs.costs, targetMargin);
    if (!threshold.feasible) return `原价 ${money(inputs.reference)} 达到 ${pct(targetMargin)} 目标：${threshold.reason || "无可行销量解"}。`;
    const outcome = calculateScenarioAtPrice(inputs.reference, inputs);
    const covered = outcome.quantity >= threshold.requiredSales;
    if (inputs.product?.isSupplemental) return `基准价 ${money(inputs.reference)}，达到 ${pct(targetMargin)} 贡献率需 ${count(threshold.requiredSales)} 件；同价 ${inputs.horizonWeeks} 周测算销量 ${decimal.format(outcome.quantity)} 件。`;
    return `原价 ${money(inputs.reference)} 达到 ${pct(targetMargin)} 目标需 ${count(threshold.requiredSales)} 件；同价 4 周测算销量 ${decimal.format(outcome.quantity)} 件，${covered ? "预计覆盖" : "预计未覆盖"}该财务门槛。此判断仅适用于当前原价方案。`;
  }


  function renderScenario() {
    const inputs = scenarioInputs();
    if (!inputs.fitted) { $("marketContent").innerHTML = `<div class="empty-state">当前 SKU 缺少同源 DML 弹性结果，暂时无法调价模拟。</div>`; return; }
    if (!inputs.costs.valid) { $("marketContent").innerHTML = `<div class="empty-state">当前活动缺少有效的统一成本，暂时无法计算贡献利润情景。</div>`; return; }
    if (!inputs.lastFour.length) { $("marketContent").innerHTML = `<div class="empty-state">该销售单元没有最近完整可售周，暂时无法建立活动贡献利润率情景。</div>`; return; }
    const domain = scenarioMarginDomain(inputs);
    if (domain.minPercent === null || domain.maxPercent === null) { $("marketContent").innerHTML = `<div class="empty-state">当前成本和价格区间内无法计算活动贡献利润率情景。</div>`; return; }
    const referenceOutcome = calculateScenarioAtPrice(inputs.reference, inputs);
    const minTarget = domain.minPercent, maxTarget = domain.maxPercent;
    const defaultTarget = Math.max(minTarget, Math.min(maxTarget, Math.round(Number(SHARED_CONFIG?.defaultTargetMargin ?? 0.4) * 100))) / 100;
    if (!Number.isFinite(state.scenarioTargetMargin) || state.scenarioTargetMargin < minTarget / 100 || state.scenarioTargetMargin > maxTarget / 100) {
      state.scenarioTargetMargin = defaultTarget;
    }
    const result = scenarioAtTargetMargin(state.scenarioTargetMargin, inputs);
    if (!result) { $("marketContent").innerHTML = `<div class="empty-state">该目标活动贡献利润率在活动到手价 ±${Math.round(DECISION_CONFIG.marketPriceRangePct * 100)}% 的情景范围内无解。</div>`; return; }
    const supplemental = Boolean(inputs.product?.isSupplemental);
    const plays = supplemental ? [] : selectedPlayNames(inputs.activity);
    const financePrice = inputs.reference;
    const costMarkup = `
      <div class="cost-line"><span>商品基础变动成本</span><strong>${money(inputs.costs.product)} / 件</strong></div>
      <div class="cost-line"><span>基础赠品成本</span><strong>${money(inputs.costs.gift)} / 件</strong></div>
      <div class="cost-line"><span>${supplemental ? "未关联活动玩法" : "所选玩法增量"}</span><strong>${money(inputs.costs.playIncrement)} / 件</strong></div>
      <div class="cost-line total"><span>统一单位变动成本</span><strong>${money(inputs.marketUnitVariableCost)} / 件</strong></div>
      <div class="cost-line"><span>活动固定费用</span><strong>${money(inputs.fixedCost)}</strong></div>`;
    const playChips = plays.slice(0, 6).map(play => `<span class="selected-play">${html(play)}</span>`).join("") + (plays.length > 6 ? `<span class="selected-play">+${plays.length - 6} 条</span>` : "");
    const points = scenarioCurve(inputs, domain);
    const labels = points.map(point => `${Math.round(point.targetMargin * 100)}%`);
    const selectedIndex = Math.max(0, Math.min(points.length - 1, Math.round(state.scenarioTargetMargin * 100) - domain.minPercent));
    const curveSeries = [
      { values: points.map(point => point.quantity), color: "#4f5bd5" },
      { values: points.map(point => point.quantityLow), color: "#a8ade7", dash: "3 5" },
      { values: points.map(point => point.quantityHigh), color: "#a8ade7", dash: "3 5" }
    ];
    const selectedPoint = points[selectedIndex];
    $("marketContent").innerHTML = `
      <div id="marketFlowCandidates"></div>
      <section class="market-panel scenario-current">
        <div class="market-panel-head"><div><h2>${supplemental ? "商品情景：基准价与成本" : "当前活动：原价与统一成本测算"}</h2><p>${html(inputs.product.shortName)} · ${html(inputs.store?.storeName || "销售单元")} · ${inputs.horizonWeeks} 周窗口 · ${supplemental ? "商品价格与成本测算" : "与财务 Agent 使用同一活动价格和成本"}</p></div><span class="market-state-badge">${supplemental ? "基准方案" : "原方案"}</span></div>
        ${makeKpis([
          { label: supplemental ? "商品基准价" : "当前活动原价", value: money(inputs.reference), note: supplemental ? "当前商品基准报价" : "当前归档玩法组合的到手价" },
          { label: `${inputs.horizonWeeks} 周测算销量`, value: `${decimal.format(referenceOutcome.quantity)} 件`, note: "按历史销量情景基准计算", tone: "model" },
          { label: `${inputs.horizonWeeks} 周活动贡献利润`, value: money(referenceOutcome.profit), note: `收入 ${money(referenceOutcome.revenue)}`, tone: "actual" },
          { label: "活动贡献利润率", value: pct(referenceOutcome.margin), note: "活动贡献利润 / 收入" }
        ])}
        <p class="scenario-same-price" id="scenarioSamePriceCheck">${html(samePriceCheck(inputs, state.flowTargetMargin))}</p>
      </section>
      <div class="scenario-layout">
        <div>
          <section class="market-panel">
            <div class="market-panel-head"><div><h2>探索新候选：目标贡献利润率与价格</h2><p>${html(supplemental ? inputs.product.shortName : inputs.activity?.title || "当前活动")} · 按同一 SKU 的 DML 弹性反算 ${inputs.horizonWeeks} 周销量情景</p></div><span class="market-inline-badge">候选探索</span></div>
            <p class="scenario-exploration-note">拖动探索目标贡献利润率，寻找对应候选价；若有多个解，选择距原价最近者。将候选加入上方比较，按统一 ${pct(state.flowTargetMargin)} 准入目标重算门槛，并与原价利润比较；探索滑块不改变准入目标。</p>
            <div class="scenario-control">
              <div class="scenario-range-top"><label class="scenario-range-label" for="scenarioTargetMargin">目标活动贡献利润率</label><output class="scenario-range-value" id="scenarioMarginTargetValue">${pct(state.scenarioTargetMargin)}</output></div>
              <input class="market-range" id="scenarioTargetMargin" type="range" min="${minTarget}" max="${maxTarget}" step="1" value="${Math.round(state.scenarioTargetMargin * 100)}" aria-label="目标活动贡献利润率百分比">
              <div class="range-labels"><span>${minTarget}%</span><span>${Math.round((minTarget + maxTarget) / 2)}%</span><span>${maxTarget}%</span></div>
            </div>
            <div class="scenario-results">
              <div class="scenario-result"><div class="scenario-result-label">目标贡献利润率</div><div class="scenario-result-value" id="scenarioMarginTargetValueCard">${pct(result.targetMargin)}</div><div class="scenario-result-note">活动贡献利润 / 收入</div></div>
              <div class="scenario-result"><div class="scenario-result-label">新候选成交价</div><div class="scenario-result-value" id="scenarioPriceValue">${money(result.price)}</div><div class="scenario-result-note">${supplemental ? "商品基准价" : "当前活动原价"} ${money(financePrice)}</div></div>
              <div class="scenario-result"><div class="scenario-result-label">${inputs.horizonWeeks} 周测算销量</div><div class="scenario-result-value" id="scenarioQuantityValue">${decimal.format(result.quantity)} 件</div><div class="scenario-result-note" id="scenarioLiftValue">原价情景 ${decimal.format(referenceOutcome.quantity)} 件</div></div>
              <div class="scenario-result"><div class="scenario-result-label">${inputs.horizonWeeks} 周活动贡献利润</div><div class="scenario-result-value" id="scenarioContributionProfitValue">${money(result.profit)}</div><div class="scenario-result-note" id="scenarioMarginValue">收入 ${money(result.revenue)}</div></div>
            </div>
            <div class="flow-options-actions"><span>将此价格纳入同一口径的候选比较。</span><button type="button" class="flow-action secondary" data-flow-use-explored>加入方案比较</button></div>
            <div class="market-chart-wrap" id="scenarioChart"></div>
            ${renderLegend([{ label: `${inputs.horizonWeeks} 周测算销量`, kind: "model" }, { label: "弹性参数变化下的销量范围", kind: "alt" }])}
          </section>
        </div>
        <aside class="market-panel">
          <div class="market-panel-head"><div><h2>${supplemental ? "商品成本构成" : "财务与市场共用的成本"}</h2><p>${supplemental ? "商品成本、赠品成本与固定费用" : "同一活动、同一玩法组合，使用一份单位变动成本与固定费用"}</p></div><span class="market-state-badge">${html(inputs.store?.channel || "")}</span></div>
          <div class="cost-breakdown"><h3>${html(inputs.product?.productName || "商品")}</h3>${costMarkup}<div class="selected-play-list">${playChips}</div>
            <p class="table-foot" style="padding:9px 0 0">活动贡献利润 = 收入 − 单位变动成本 × 销量 − 活动固定费用；贡献利润率 = 活动贡献利润 ÷ 收入。价格探索区间为${supplemental ? "商品基准价" : "当前活动原价"} ±${Math.round(DECISION_CONFIG.marketPriceRangePct * 100)}%。</p>
          </div>
        </aside>
      </div>
      <p class="market-note">${html(inputs.product.shortName)} · ${html(inputs.store?.storeName || "该销售单元")} 最近 ${inputs.lastFour.length} 个完整可售周，按各周实际价格和同一弹性折算至基准价，得到周均 ${decimal.format(inputs.baselineWeeklyUnits)} 件，按 ${inputs.horizonWeeks} 周累计。DML 价格弹性 ${inputs.fitted.elasticity.toFixed(4)}，区间 ${inputs.fitted.lower.toFixed(4)} 至 ${inputs.fitted.upper.toFixed(4)}，与“SKU 价格弹性”页同源。需求条件沿用最近历史；仅传播弹性参数不确定性，结果不是未来实际销量或完整预测区间。</p>`;
    $("scenarioChart").innerHTML = lineChartSvg(curveSeries, labels, "预计销量（件 / 4 周）");
    const chart = $("scenarioChart").querySelector("svg");
    if (chart) {
      const circles = chart.querySelectorAll("circle");
      if (circles.length) circles[Math.max(0, Math.min(circles.length - 1, selectedIndex))].setAttribute("fill", "#d2a244");
    }
    state._scenarioInputs = inputs;
    state._scenarioDomain = domain;
    state._scenarioPoint = selectedPoint;
  }

  function updateScenarioLive() {
    const inputs = state._scenarioInputs || scenarioInputs();
    const result = scenarioAtTargetMargin(state.scenarioTargetMargin, inputs);
    const range = $("scenarioTargetMargin");
    if (range) range.value = String(Math.round(state.scenarioTargetMargin * 100));
    if (!result) return;
    if ($("scenarioMarginTargetValue")) $("scenarioMarginTargetValue").textContent = pct(state.scenarioTargetMargin);
    if ($("scenarioMarginTargetValueCard")) $("scenarioMarginTargetValueCard").textContent = pct(result.targetMargin);
    if ($("scenarioPriceValue")) $("scenarioPriceValue").textContent = money(result.price);
    if ($("scenarioQuantityValue")) $("scenarioQuantityValue").textContent = `${decimal.format(result.quantity)} 件`;
    if ($("scenarioLiftValue")) $("scenarioLiftValue").textContent = `原价情景 ${decimal.format(inputs.baselineWeeklyUnits * inputs.horizonWeeks)} 件`;
    if ($("scenarioContributionProfitValue")) $("scenarioContributionProfitValue").textContent = money(result.profit);
    if ($("scenarioMarginValue")) $("scenarioMarginValue").textContent = `收入 ${money(result.revenue)}`;
    const domain = state._scenarioDomain || scenarioMarginDomain(inputs);
    const points = scenarioCurve(inputs, domain);
    const labels = points.map(point => `${Math.round(point.targetMargin * 100)}%`);
    if ($("scenarioChart")) $("scenarioChart").innerHTML = lineChartSvg([
      { values: points.map(point => point.quantity), color: "#4f5bd5" },
      { values: points.map(point => point.quantityLow), color: "#a8ade7", dash: "3 5" },
      { values: points.map(point => point.quantityHigh), color: "#a8ade7", dash: "3 5" }
    ], labels, "预计销量（件 / 4 周）");
    state._scenarioPoint = result;
  }

  function renderWorkflow() {
    const storeIds = DEMO.stores.filter(store => (state.channel === "all" || store.channel === state.channel)
      && (state.storeId === "all" || store.storeId === state.storeId)).map(store => store.storeId);
    const targetMargin = state.flowTargetMargin;
    let inputs = null, comparison = null;
    if (isDecisionView()) {
      inputs = scenarioInputs();
      const key = `${inputs.activity?.id}|${inputs.product?.key}|${inputs.store?.storeId}|${inputs.reference}`;
      if (state._flowCandidateKey !== undefined && state._flowCandidateKey !== key) state.flowCandidatePrice = null;
      state._flowCandidateKey = key;
      comparison = FLOW.evaluatePriceRange(inputs, { utils: SCENARIO_UTILS, targetMargin,
        selectedPrice: state.flowCandidatePrice, maxPriceChange: DECISION_CONFIG.marketPriceRangePct });
      if (!comparison.rows.some(row => Math.abs(row.price - state.flowCandidatePrice) < 0.005)) {
        state.flowCandidatePrice = comparison.recommended?.price ?? comparison.baseline?.price ?? null;
      }
      state._flowComparison = comparison;
      NAV?.set({ selectedPrice: inputs.product?.isSupplemental ? null : state.flowCandidatePrice, targetMargin });
      if (state.view === "scenario" && $("marketFlowCandidates")) $("marketFlowCandidates").innerHTML = FLOW_VIEW.candidates({ inputs, comparison,
        selectedPrice: state.flowCandidatePrice, targetMargin });
    }
    const context = { view: state.view, data: MODEL_LAB, skuIds: selectedSkuIds(), storeIds, sampleId: state.shapSampleId,
      rows: filteredRows(), inputs, comparison, selectedPrice: state.flowCandidatePrice, targetMargin };
    $("marketFlowBrief").innerHTML = FLOW_VIEW.brief(context);
    $("marketFlowFooter").innerHTML = FLOW_VIEW.footer(state.view);
    if (state.view === "experiment") $("marketContent").innerHTML = FLOW_VIEW.experiment(context);
  }

  function navigateToView(view) {
    if (!FLOW_VIEW.steps.some(step => step.key === view)) return;
    state.view = view;
    renderCurrentView();
    const target = new URL(window.location.href);
    target.searchParams.set("view", state.view);
    target.searchParams.set("sku", state.productKey);
    window.history.replaceState(window.history.state, "", target.href);
  }

  function onWorkflowClick(event) {
    const step = event.target.closest?.("[data-flow-view]");
    if (step) { navigateToView(step.dataset.flowView); $("marketFlowBrief").scrollIntoView?.({ block: "start", behavior: "smooth" }); return; }
    const candidate = event.target.closest?.("[data-flow-price]");
    if (candidate && state.view === "scenario") {
      const price = Number(candidate.dataset.flowPrice);
      if (state._flowComparison?.rows.some(row => row.price === price)) { state.flowCandidatePrice = price; renderWorkflow(); }
      return;
    }
    if (event.target.closest?.("[data-flow-use-explored]") && state.view === "scenario") {
      const explored = scenarioAtTargetMargin(state.scenarioTargetMargin, scenarioInputs());
      if (explored && Number.isFinite(explored.price) && explored.price > 0) {
        state.flowCandidatePrice = Math.round(explored.price * 100) / 100;
        renderWorkflow();
      }
    }
  }

  function renderCurrentView() {
    populateProductOptions();
    if (isDecisionView()) {
      const inputs = scenarioInputs();
      if (inputs.store) {
        state.channel = inputs.store.channel;
        state.storeId = inputs.store.storeId;
        populateChannelOptions(state.channel);
        populateStoreOptions(state.storeId);
      }
    }
    renderAnalysisContext();
    renderPlanContext();
    document.querySelectorAll(".market-tab").forEach(button => button.setAttribute("aria-selected", String(button.dataset.view === state.view)));
    if (state.view === "overview") renderOverview();
    else if (state.view === "models") renderModels();
    else if (state.view === "shap") renderShap();
    else if (state.view === "elasticity") renderElasticity();
    else if (state.view === "scenario") renderScenario();
    renderWorkflow();
  }

  function syncStateFromControls() {
    state.productKey = $("marketProduct").value;
    state.channel = $("marketChannel").value;
    state.storeId = $("marketStore").value;
    state.windowWeeks = Number($("marketWindow").value) || 52;
  }

  function onGlobalChange(event) {
    const target = event.target;
    if (target.id === "marketActivity") {
      state.activityId = target.value;
      state.flowCandidatePrice = null;
      const context = NAV?.set({ activityId: state.activityId });
      if (context) state.productKey = context.productKey;
      populateProductOptions();
      const activity = currentActivity();
      populateChannelOptions(activity?.channel);
      populateStoreOptions("all");
    } else if (target.id === "marketChannel") {
      state.channel = target.value;
      populateStoreOptions("all");
    } else if (target.id === "marketProduct") {
      state.productKey = target.value;
      state.flowCandidatePrice = null;
      if (!productByKey.get(state.productKey)?.isSupplemental && state.productKey !== "all") NAV?.set({ activityId: state.activityId, productKey: state.productKey, selectedPrice: null });
      else NAV?.set({ selectedPrice: null });
      const targetUrl = new URL(window.location.href);
      targetUrl.searchParams.set("sku", state.productKey);
      window.history.replaceState(window.history.state, "", targetUrl.href);
      state.shapSampleId = "";
    } else if (target.id === "marketStore") {
      state.storeId = target.value;
    } else if (target.id === "marketWindow") {
      state.windowWeeks = Number(target.value) || 52;
    }
    renderPlanContext();
    renderCurrentView();
  }

  initFilters();
  renderPlanContext();
  renderCurrentView();

  ["marketActivity", "marketProduct", "marketChannel", "marketStore", "marketWindow"].forEach(id => $(id).addEventListener("change", onGlobalChange));
  document.querySelectorAll(".market-tab").forEach(button => button.addEventListener("click", () => navigateToView(button.dataset.view)));
  ["marketFlowBrief", "marketFlowFooter", "marketContent"].forEach(id => $(id).addEventListener("click", onWorkflowClick));
  $("marketContent").addEventListener("change", event => {
    if (event.target.id === "marketSplit") state.split = event.target.value;
    if (event.target.id === "marketModel") state.model = event.target.value;
    if (event.target.id === "marketShapSample") state.shapSampleId = event.target.value;
    if (event.target.id === "marketElasticityMethod") state.elasticityMethod = event.target.value;
    if (["marketSplit", "marketModel", "marketShapSample", "marketElasticityMethod"].includes(event.target.id)) renderCurrentView();
  });
  $("marketContent").addEventListener("input", event => {
    if (event.target.id === "scenarioTargetMargin") {
      state.scenarioTargetMargin = Number(event.target.value) / 100;
      updateScenarioLive();
    }
  });
})();
