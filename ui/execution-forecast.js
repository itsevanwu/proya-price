/* Execution Agent view: business parameter comparisons and daily SPU forecast. */
(function () {
  "use strict";

  const config = window.APP_DATA && window.APP_DATA.executionForecastDemo;
  const adapter = window.EXECUTION_FORECAST_ADAPTER;
  if (!config || !adapter) throw new Error("Missing execution demo model or configuration.");

  const byId = id => document.getElementById(id);
  const dayCount = Number(config.dayCount);
  const panelSize = config.skus.length * config.channels.length;
  const formatter = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });
  const moneyFormatter = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const formatCount = value => formatter.format(Math.round(value));
  const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
  const fixed = (value, digits = 3) => (Math.abs(value) < 0.5 * 10 ** -digits ? 0 : value).toFixed(digits);
  const signed = (value, digits = 3) => `${value >= 0 ? "+" : ""}${fixed(value, digits)}`;
  const percent = value => `${fixed(value * 100, 2)}%`;
  const factor = value => `${fixed(value, 3)}×`;
  const pathFromPoints = points => points.map((point, index) =>
    `${index === 0 ? "M" : "L"}${point[0].toFixed(2)},${point[1].toFixed(2)}`
  ).join(" ");
  const skuLabels = new Map(config.skus.map(sku => [sku.id, sku.label]));
  const channelLabels = new Map(config.channels.map(channel => [channel.id, channel.label]));
  let actualRows = adapter.createActuals();

  function observedDays() {
    return Number(byId("asOf").value);
  }

  function niceAxisMax(value) {
    if (!Number.isFinite(value) || value <= 0) return 10;
    const rough = value / 5;
    const power = 10 ** Math.floor(Math.log10(rough));
    const unit = rough / power;
    const step = unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 ? 2.5 : unit <= 5 ? 5 : 10;
    return step * power * 5;
  }

  function renderChart(count, result) {
    const actuals = result.actualTotals.map(point => point.quantity);
    const width = 920;
    const height = 382;
    const left = 68;
    const right = 27;
    const top = 25;
    const bottom = 316;
    const plotWidth = width - left - right;
    const plotHeight = bottom - top;
    const x = index => left + index * plotWidth / (dayCount - 1);
    const values = [
      ...actuals.slice(0, count),
      ...result.baseline.map(point => point.mean),
      ...result.forecasts.flatMap(point => [point.low, point.high]),
      ...result.modelValues.map(point => point.mean)
    ].filter(Number.isFinite);
    const maxY = niceAxisMax(Math.max(...values) * 1.06);
    const y = value => bottom - value / maxY * plotHeight;
    const svg = [];

    svg.push('<title>Day1 至 Day7 SPU 总实际销量和模型预测</title>');
    if (count < dayCount) {
      const boundary = (x(count - 1) + x(count)) / 2;
      svg.push(`<rect x="${boundary}" y="${top}" width="${width - right - boundary}" height="${plotHeight}" fill="#f8f8fd"/>`);
    }
    for (let index = 0; index <= 5; index += 1) {
      const value = maxY * index / 5;
      const yPos = y(value);
      svg.push(`<line x1="${left}" y1="${yPos}" x2="${width - right}" y2="${yPos}" stroke="#ececf2"/>`);
      svg.push(`<text x="${left - 11}" y="${yPos + 4}" text-anchor="end" fill="#969baa" font-size="11">${formatCount(value)}</text>`);
    }
    svg.push(`<text x="${left}" y="14" fill="#8a8fa0" font-size="10">销量（件 / 天）</text>`);

    const baselinePoints = result.baseline.map(point => [x(point.day - 1), y(point.mean)]);
    svg.push(`<path d="${pathFromPoints(baselinePoints)}" fill="none" stroke="#a6a9b6" stroke-width="2" stroke-dasharray="2 6" stroke-linecap="round"/>`);
    result.baseline.forEach(point => {
      svg.push(`<circle cx="${x(point.day - 1)}" cy="${y(point.mean)}" r="2.7" fill="#fff" stroke="#a6a9b6" stroke-width="1.4"><title>初始预测 Day${point.day}：${formatCount(point.mean)} 件</title></circle>`);
    });

    if (result.forecasts.length > 1) {
      const upper = result.forecasts.map(point => [x(point.day - 1), y(point.high)]);
      const lower = result.forecasts.map(point => [x(point.day - 1), y(point.low)]).reverse();
      const bandPath = `${pathFromPoints(upper)} ${lower.map(point => `L${point[0].toFixed(2)},${point[1].toFixed(2)}`).join(" ")} Z`;
      svg.push(`<path d="${bandPath}" fill="#e7e8fa" stroke="none"/>`);
      svg.push(`<path d="${pathFromPoints(upper)}" fill="none" stroke="#a7ace7" stroke-width="1" stroke-dasharray="4 4"/>`);
      svg.push(`<path d="${pathFromPoints(result.forecasts.map(point => [x(point.day - 1), y(point.low)]))}" fill="none" stroke="#a7ace7" stroke-width="1" stroke-dasharray="4 4"/>`);
    } else if (result.forecasts.length === 1) {
      const point = result.forecasts[0];
      svg.push(`<line x1="${x(point.day - 1)}" y1="${y(point.high)}" x2="${x(point.day - 1)}" y2="${y(point.low)}" stroke="#989fe1" stroke-width="9" stroke-linecap="round"/>`);
    }
    if (result.forecasts.length > 1) {
      svg.push(`<path d="${pathFromPoints(result.forecasts.map(point => [x(point.day - 1), y(point.mean)]))}" fill="none" stroke="#4f5bd5" stroke-width="3" stroke-dasharray="7 5" stroke-linecap="round" stroke-linejoin="round"/>`);
    }
    result.forecasts.forEach(point => {
      svg.push(`<circle cx="${x(point.day - 1)}" cy="${y(point.mean)}" r="4.6" fill="#fff" stroke="#4f5bd5" stroke-width="2.4"><title>Day${point.day} 当前预测：${formatCount(point.mean)} 件；示意区间 ${formatCount(point.low)}–${formatCount(point.high)} 件</title></circle>`);
    });

    const actualPoints = actuals.slice(0, count).map((value, index) => [x(index), y(value)]);
    if (actualPoints.length > 1) {
      svg.push(`<path d="${pathFromPoints(actualPoints)}" fill="none" stroke="#23785f" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/>`);
    }
    actuals.slice(0, count).forEach((value, index) => {
      svg.push(`<circle cx="${x(index)}" cy="${y(value)}" r="5" fill="#fff" stroke="#23785f" stroke-width="2.8"><title>Day${index + 1} 实际销量：${formatCount(value)} 件</title></circle>`);
    });

    if (count < dayCount) {
      const boundary = (x(count - 1) + x(count)) / 2;
      svg.push(`<line x1="${boundary}" y1="${top}" x2="${boundary}" y2="${bottom}" stroke="#c9cadd" stroke-width="1.3" stroke-dasharray="4 5"/>`);
      svg.push(`<text x="${boundary + 7}" y="${top + 12}" fill="#787e99" font-size="10">已观测 / 待预测</text>`);
    }
    for (let index = 0; index < dayCount; index += 1) {
      const xPos = x(index);
      svg.push(`<line x1="${xPos}" y1="${bottom}" x2="${xPos}" y2="${bottom + 5}" stroke="#cbd0dd"/>`);
      svg.push(`<text x="${xPos}" y="${bottom + 24}" text-anchor="middle" fill="#7c8191" font-size="11">Day${index + 1}</text>`);
    }
    svg.push(`<line x1="${left}" y1="${bottom}" x2="${width - right}" y2="${bottom}" stroke="#dfe0e8"/>`);
    const lastActual = actuals[count - 1];
    svg.push(`<text x="${x(count - 1)}" y="${Math.max(top + 17, y(lastActual) - 13)}" text-anchor="middle" fill="#23785f" font-size="11" font-weight="700">${formatCount(lastActual)}</text>`);
    if (result.forecasts.length) {
      const next = result.forecasts[0];
      svg.push(`<text x="${x(next.day - 1) + 8}" y="${Math.max(top + 16, y(next.mean) - 13)}" text-anchor="start" fill="#424cc2" font-size="11" font-weight="700">${formatCount(next.mean)}</text>`);
    }
    byId("forecastChart").innerHTML = svg.join("");
  }

  function renderRows(count, result) {
    const forecastsByDay = new Map(result.forecasts.map(point => [point.day, point]));
    const actualsByDay = new Map(result.actualTotals.map(point => [point.day, point.quantity]));
    byId("forecastRows").innerHTML = Array.from({ length: dayCount }, (_, index) => {
      const day = index + 1;
      const isObserved = day <= count;
      const forecast = forecastsByDay.get(day);
      const actualCell = isObserved ? `<span class="actual-value">${formatCount(actualsByDay.get(day))}</span>` : '<span class="table-dash">—</span>';
      const currentCell = `<span class="${isObserved ? "" : "forecast-value"}">${formatCount(result.modelValues[index].mean)}</span>`;
      const intervalCell = isObserved ? '<span class="table-dash">—</span>' : `${formatCount(forecast.low)}–${formatCount(forecast.high)}`;
      const state = isObserved
        ? '<span class="day-state done">已观测</span>'
        : day === count + 1
          ? '<span class="day-state next">下一预测日</span>'
          : '<span class="day-state future">未来预测</span>';
      return `<tr><td><strong>Day${day}</strong></td><td>${actualCell}</td><td><span class="baseline-value">${formatCount(result.baseline[index].mean)}</span></td><td>${currentCell}</td><td>${intervalCell}</td><td>${state}</td></tr>`;
    }).join("");
  }

  function parameterRow(label, previous, current, format = fixed, formatDelta = signed) {
    const delta = current - previous;
    const deltaClass = Math.abs(delta) < 0.0005 ? "parameter-muted" : "parameter-delta";
    return `<tr><th scope="row">${escapeHtml(label)}</th><td>${format(previous)}</td><td class="parameter-current">${format(current)}</td><td class="${deltaClass}">${formatDelta(delta)}</td></tr>`;
  }

  function renderParameters(result) {
    const current = result.parameters;
    const previous = result.previousParameters;
    byId("spuParameter").innerHTML = `<div class="spu-summary-label">SPU 总价格弹性</div><div class="parameter-comparison">${[
      ["上次估计", previous.spuElasticity, ""],
      ["本次估计", current.spuElasticity, "parameter-current"],
      ["变化", current.spuElasticity - previous.spuElasticity, "parameter-delta"]
    ].map(([label, value, className], index) => `<div class="parameter-comparison-item"><span class="parameter-caption">${label}</span><strong class="parameter-value ${className}">${index === 2 ? signed(value) : fixed(value)}</strong></div>`).join("")}</div>`;
    const priorSkus = new Map(previous.skuElasticities.map(item => [item.id, item.value]));
    byId("skuParameterRows").innerHTML = current.skuElasticities.map(item =>
      parameterRow(item.label, priorSkus.get(item.id), item.value)
    ).join("");
    byId("driverParameterRows").innerHTML = [
      parameterRow("站内广告拉动系数", previous.adElasticity, current.adElasticity),
      parameterRow("促销拉动系数", previous.promotionLift, current.promotionLift, percent, value => `${signed(value * 100, 2)} 个百分点`)
    ].join("");
    const priorChannels = new Map(previous.channelFactors.map(item => [item.id, item.value]));
    byId("channelParameterRows").innerHTML = current.channelFactors.map(item =>
      parameterRow(`${item.label}${item.isReference ? "（基准）" : ""}`, priorChannels.get(item.id), item.value, factor)
    ).join("");
    byId("parameterRmse").textContent = `${fixed(current.rmse, 2)} 件 / 条`;
    byId("parameterCount").textContent = `${formatCount(current.sampleCount)} 条`;
    byId("historySampleCount").textContent = `${formatCount(current.historyCount)} 条`;
    byId("newSampleCount").textContent = `${formatCount(current.observedCount)} 条`;
  }

  function renderObservedRows() {
    const count = observedDays();
    const select = byId("observedDaySelect");
    const selected = Number(select.value);
    const day = selected >= 1 && selected <= count ? selected : count;
    select.innerHTML = Array.from({ length: count }, (_, index) => `<option value="${index + 1}">Day${index + 1}</option>`).join("");
    select.value = String(day);
    const editing = byId("editMode").checked;
    byId("observedRows").innerHTML = actualRows.filter(row => row.day === day).map(row => {
      const sku = escapeHtml(skuLabels.get(row.skuId));
      const channel = escapeHtml(channelLabels.get(row.channelId));
      const quantity = editing
        ? `<input class="mock-input" data-record-id="${escapeHtml(row.id)}" aria-label="Day${day} ${sku} ${channel} 净销量，件" type="number" min="0" max="1000000" step="1" value="${Math.round(row.quantity)}">`
        : `<span class="actual-value">${formatCount(row.quantity)}</span>`;
      return `<tr><th scope="row">${sku}</th><td>${channel}</td><td>${moneyFormatter.format(row.price)}</td><td>${moneyFormatter.format(row.adSpend)}</td><td>${row.promo ? "有促销" : "无促销"}</td><td>${quantity}</td></tr>`;
    }).join("");
  }

  function update() {
    const count = observedDays();
    const result = adapter.calculate({ actuals: actualRows, asOf: count });
    const forecasts = result.forecasts;
    const lastForecast = forecasts[forecasts.length - 1];
    const latest = result.actualTotals[result.actualTotals.length - 1].quantity;
    const parameters = result.parameters;

    byId("observationTag").textContent = `已观测 ${count} / ${dayCount} 天`;
    byId("latestLabel").textContent = `最新实际销量 · Day${count}`;
    byId("latestActual").textContent = `${formatCount(latest)} 件`;
    byId("nextLabel").textContent = count < dayCount ? `下一天预测 · Day${count + 1}` : "下一天预测 · 无未来日期";
    byId("nextForecast").textContent = forecasts.length ? `${formatCount(forecasts[0].mean)} 件` : "—";
    byId("day7Label").textContent = count < dayCount ? `Day${dayCount} 当前预测` : `Day${dayCount} 实际销量`;
    byId("day7Forecast").textContent = `${formatCount(count < dayCount ? lastForecast.mean : latest)} 件`;
    byId("day7Trend").textContent = `${config.skus.length} 个 SKU × ${config.channels.length} 个渠道汇总`;
    byId("intervalLabel").textContent = count < dayCount ? `Day${dayCount} 示意预测区间` : `Day${dayCount} 实际值`;
    byId("day7Interval").textContent = count < dayCount
      ? `${formatCount(lastForecast.low)}–${formatCount(lastForecast.high)} 件`
      : "已观测";
    byId("updateTitle").textContent = `参数更新至 Day${count} · ${count === 1 ? "对比历史基线估计" : `对比截至 Day${count - 1} 的估计`}`;
    byId("updateText").textContent = `Day${count} 的 ${panelSize} 条 SKU × 渠道记录已纳入模型，共使用 ${formatCount(parameters.historyCount)} 条历史与 ${formatCount(parameters.observedCount)} 条回流样本。` + (count < dayCount
      ? `参数重估后，Day${count + 1}–Day${dayCount} 的销量预测与示意区间已同步更新。`
      : "本轮已全部回流，参数已更新；暂无后续日期需要预测。");
    byId("chartDescription").textContent = count < dayCount
      ? `绿色为已回流的 SPU 总销量；紫色为纳入 Day1–Day${count} 回流后重算的 Day${count + 1}–Day${dayCount} 预测；灰色为仅使用历史样本的固定初始预测。`
      : `Day1–Day${dayCount} 已全部回流：绿色为 SPU 实际总销量，灰色保留初始预测；参数已使用全部回流记录重估。`;
    byId("advanceDay").disabled = count >= dayCount;
    byId("advanceDay").textContent = count >= dayCount ? `已到 Day${dayCount}` : `推进一天（Day${count + 1}）`;

    renderChart(count, result);
    renderRows(count, result);
    renderParameters(result);
    renderObservedRows();
  }

  byId("asOf").addEventListener("change", () => {
    byId("observedDaySelect").value = byId("asOf").value;
    update();
  });
  byId("advanceDay").addEventListener("click", () => {
    if (observedDays() < dayCount) {
      byId("asOf").value = String(observedDays() + 1);
      byId("observedDaySelect").value = byId("asOf").value;
      update();
    }
  });
  byId("restartDemo").addEventListener("click", () => {
    actualRows = adapter.createActuals();
    byId("asOf").value = String(config.defaultObservedDays);
    byId("observedDaySelect").value = byId("asOf").value;
    byId("editMode").checked = false;
    update();
  });
  byId("restoreActuals").addEventListener("click", () => {
    actualRows = adapter.createActuals();
    update();
  });
  byId("editMode").addEventListener("change", renderObservedRows);
  byId("observedDaySelect").addEventListener("change", renderObservedRows);
  byId("observedRows").addEventListener("change", event => {
    const input = event.target;
    if (!input.matches("input[data-record-id]")) return;
    const row = actualRows.find(record => record.id === input.dataset.recordId);
    const parsed = Number(input.value);
    if (byId("editMode").checked && row && row.day <= observedDays() && input.value.trim() !== "" && Number.isFinite(parsed)) {
      row.quantity = Math.min(1000000, Math.max(0, Math.round(parsed)));
    }
    update();
  });

  byId("asOf").value = String(config.defaultObservedDays);
  update();
})();
