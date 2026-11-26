/* TreeSHAP views for the retrained Proya scenario prediction model. */
(function () {
  "use strict";

  const POSITIVE = "#e15a67";
  const NEGATIVE = "#2563eb";
  const FALLBACK_LABELS = {
    sku_id: "商品差异（SKU）", store_id: "渠道销售单元", week_index: "时间趋势",
    season_sin: "季节项（sin）", season_cos: "季节项（cos）", promo_flag: "促销",
    synthetic_event_flag: "活动节点", preprice_demand_index: "定价前需求信号",
    log_ad: "广告投入（对数）", log_competitor: "竞品相对价格（对数）",
    log_price: "本品相对价格（对数）"
  };
  const escape = value => String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
  const finite = value => Number.isFinite(Number(value)) ? Number(value) : 0;
  const amount = value => finite(value).toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const integer = value => finite(value).toLocaleString("zh-CN", { maximumFractionDigits: 0 });
  const signed = value => `${value >= 0 ? "+" : ""}${value.toFixed(4)}`;
  const money = value => `¥${finite(value).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const average = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  const labelFor = (key, labels) => ["sku_id", "store_id"].includes(key) ? FALLBACK_LABELS[key] : labels?.[key] || FALLBACK_LABELS[key] || key;

  function kpis(items) {
    return `<section class="market-kpis">${items.map(item => `
      <div class="market-kpi ${escape(item.tone || "")}">
        <div class="market-kpi-label">${escape(item.label)}</div>
        <div class="market-kpi-value">${escape(item.value)}</div>
        <div class="market-kpi-note">${escape(item.note || "")}</div>
      </div>`).join("")}</section>`;
  }

  function legend(items) {
    return `<div class="market-legend">${items.map(item => `<span class="market-legend-item"><i class="market-swatch" style="border-color:${item.color}"></i>${escape(item.label)}</span>`).join("")}</div>`;
  }

  function importanceBars(items) {
    const maximum = Math.max(0, ...items.map(item => item.value));
    return `<div class="market-bar-list">${items.map(item => {
      const width = maximum > 0 ? item.value / maximum * 100 : 0;
      return `<div class="market-bar-row" data-shap-feature="${escape(item.key)}">
        <span class="market-bar-label" style="font-size:12px" title="${escape(item.label)}">${escape(item.label)}</span>
        <span class="market-bar-track"><span class="market-bar-fill" style="display:block;width:${width}%"></span></span>
        <span class="market-bar-value" style="font-size:12px">${item.value.toFixed(4)}</span>
      </div>`;
    }).join("")}</div>`;
  }

  function priceScatter(rows, products, stores) {
    const points = rows.filter(row => finite(row.referencePrice) > 0).map(row => ({
      row, x: finite(row.price) / finite(row.referencePrice), y: finite(row.contributions.log_price)
    }));
    if (!points.length) return `<div class="empty-state">当前筛选没有可用的参考价记录。</div>`;
    let minX = Math.min(...points.map(point => point.x));
    let maxX = Math.max(...points.map(point => point.x));
    let minY = Math.min(0, ...points.map(point => point.y));
    let maxY = Math.max(0, ...points.map(point => point.y));
    if (maxX - minX < 1e-6) { minX -= 0.02; maxX += 0.02; }
    if (maxY - minY < 1e-6) { minY -= 0.02; maxY += 0.02; }
    const padX = (maxX - minX) * 0.07;
    const padY = (maxY - minY) * 0.12;
    minX -= padX; maxX += padX; minY -= padY; maxY += padY;
    const width = 720, height = 386, left = 78, right = 18, top = 20, bottom = 312;
    const x = value => left + (value - minX) / (maxX - minX) * (width - left - right);
    const y = value => bottom - (value - minY) / (maxY - minY) * (bottom - top);
    const svg = [];
    for (let index = 0; index <= 4; index += 1) {
      const yValue = minY + (maxY - minY) * index / 4;
      const yy = y(yValue);
      svg.push(`<line x1="${left}" y1="${yy}" x2="${width - right}" y2="${yy}" stroke="#ececf2"/>`);
      svg.push(`<text x="${left - 9}" y="${yy + 4}" text-anchor="end" fill="#737989" font-size="12">${yValue.toFixed(3)}</text>`);
      const xValue = minX + (maxX - minX) * index / 4;
      const xx = x(xValue);
      svg.push(`<line x1="${xx}" y1="${top}" x2="${xx}" y2="${bottom}" stroke="#f1f2f6"/>`);
      svg.push(`<text x="${xx}" y="${bottom + 23}" text-anchor="middle" fill="#737989" font-size="12">${xValue.toFixed(2)}</text>`);
    }
    svg.push(`<line x1="${left}" y1="${y(0)}" x2="${width - right}" y2="${y(0)}" stroke="#9ba4b6" stroke-dasharray="4 4"/>`);
    points.forEach(point => {
      const product = products.get(String(point.row.skuId));
      const channel = stores.get(String(point.row.storeId))?.storeName || point.row.storeName || point.row.storeId;
      const title = `${point.row.week} · ${product?.shortName || product?.productName || point.row.skuId} · ${channel} · 相对价格 ${point.x.toFixed(3)} · 价格 SHAP ${point.y.toFixed(4)} · ${finite(point.row.promoFlag) ? "促销" : "无促销"}`;
      svg.push(`<circle cx="${x(point.x)}" cy="${y(point.y)}" r="3.2" fill="${finite(point.row.promoFlag) ? POSITIVE : NEGATIVE}" fill-opacity=".55"><title>${escape(title)}</title></circle>`);
    });
    svg.push(`<text x="${(left + width - right) / 2}" y="${height - 15}" text-anchor="middle" fill="#626a79" font-size="13">成交价 / SKU 参考价</text>`);
    svg.push(`<text transform="translate(19 ${(top + bottom) / 2}) rotate(-90)" text-anchor="middle" fill="#626a79" font-size="13">价格 SHAP（log 销量贡献）</text>`);
    return `<svg class="shap-chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="成交价与 SKU 参考价之比和价格 SHAP 的散点图，蓝色为无促销，红色为促销">${svg.join("")}</svg>`;
  }

  function shortValue(key, value, products, stores) {
    if (key === "sku_id") {
      const product = products.get(String(value));
      return product?.shortName || product?.productName || String(value ?? "—");
    }
    if (key === "store_id") return stores.get(String(value))?.storeName || String(value ?? "—");
    if (typeof value === "number") return Number.isInteger(value) ? String(value) : value.toFixed(3);
    return String(value ?? "—");
  }

  function featureValue(key, value, products, stores) {
    if (key === "sku_id") {
      const product = products.get(String(value));
      return product ? `${product.shortName || product.productName}（${value}）` : String(value ?? "—");
    }
    if (key === "store_id") {
      const store = stores.get(String(value));
      return store ? `${store.storeName}（${value}）` : String(value ?? "—");
    }
    if (key === "promo_flag") return finite(value) ? "1 · 有促销" : "0 · 无促销";
    if (key === "synthetic_event_flag") return finite(value) ? "1 · 活动周" : "0 · 普通周";
    if (typeof value === "number") return Number.isInteger(value) ? String(value) : value.toFixed(4);
    return String(value ?? "—");
  }

  function waterfall(row, contributions, products, stores) {
    // Standard SHAP order: the smallest contribution starts at the bottom;
    // the most important contribution at the top ends at the final prediction.
    let running = finite(row.baseLogUnits);
    const segments = new Array(contributions.length);
    for (let index = contributions.length - 1; index >= 0; index -= 1) {
      const start = running;
      running += contributions[index].value;
      segments[index] = { ...contributions[index], start, end: running };
    }
    const base = finite(row.baseLogUnits), prediction = finite(row.predictedLogUnits);
    const values = [base, prediction, ...segments.flatMap(segment => [segment.start, segment.end])];
    const low = Math.min(...values), high = Math.max(...values);
    const spread = Math.max(high - low, 0.08);
    const min = low - spread * 0.12, max = high + spread * 0.12;
    const width = 960, rowHeight = 36, left = 305, right = 90, top = 78;
    const bottom = top + Math.max(1, contributions.length) * rowHeight - 13;
    const height = bottom + 91;
    const x = value => left + (value - min) / (max - min) * (width - left - right);
    const svg = [];
    for (let tick = 0; tick <= 4; tick += 1) {
      const value = min + (max - min) * tick / 4, xx = x(value);
      svg.push(`<line x1="${xx}" y1="${top - 22}" x2="${xx}" y2="${bottom + 9}" stroke="#ececf2"/>`);
      svg.push(`<text x="${xx}" y="${bottom + 31}" text-anchor="middle" fill="#737989" font-size="12">${value.toFixed(3)}</text>`);
    }
    svg.push(`<line x1="${x(base)}" y1="${top - 22}" x2="${x(base)}" y2="${bottom + 8}" stroke="#9ba4b6" stroke-dasharray="3 4"/>`);
    svg.push(`<line x1="${x(prediction)}" y1="44" x2="${x(prediction)}" y2="${bottom + 8}" stroke="#46516b" stroke-dasharray="5 4"/>`);
    svg.push(`<text x="${x(prediction)}" y="26" text-anchor="middle" fill="#35415e" font-size="13">预测 f(x) = ${prediction.toFixed(4)}</text>`);
    segments.forEach((segment, index) => {
      const yy = top + index * rowHeight;
      const startX = x(segment.start), endX = x(segment.end);
      const raw = shortValue(segment.key, row.featureValues?.[segment.key], products, stores);
      const fullLabel = `${raw} = ${segment.label}`;
      const displayLabel = fullLabel.length > 34 ? `${fullLabel.slice(0, 32)}…` : fullLabel;
      svg.push(`<text x="${left - 13}" y="${yy + 4}" text-anchor="end" fill="#565f70" font-size="12"><title>${escape(fullLabel)}</title>${escape(displayLabel)}</text>`);
      if (index < segments.length - 1) {
        svg.push(`<line x1="${startX}" y1="${yy + 11}" x2="${startX}" y2="${yy + rowHeight - 11}" stroke="#aeb3c1" stroke-dasharray="2 3"/>`);
      }
      if (segment.value !== 0) {
        const direction = segment.value > 0 ? 1 : -1;
        const arrow = Math.min(6, Math.abs(endX - startX) / 2);
        const shoulder = endX - direction * arrow;
        const color = segment.value > 0 ? POSITIVE : NEGATIVE;
        svg.push(`<path d="M ${startX} ${yy - 10} L ${shoulder} ${yy - 10} L ${endX} ${yy} L ${shoulder} ${yy + 10} L ${startX} ${yy + 10} Z" fill="${color}"><title>${escape(segment.label)}：${signed(segment.value)}</title></path>`);
      }
      svg.push(`<text x="${width - right + 12}" y="${yy + 4}" fill="${segment.value > 0 ? POSITIVE : segment.value < 0 ? NEGATIVE : "#737989"}" font-size="12">${signed(segment.value)}</text>`);
    });
    svg.push(`<text x="${x(base)}" y="${bottom + 58}" text-anchor="middle" fill="#626a79" font-size="12">基准 E[f(X)] = ${base.toFixed(4)}</text>`);
    svg.push(`<text x="${width - right}" y="${height - 7}" text-anchor="end" fill="#737989" font-size="12">横轴：log(销量)</text>`);
    return `<svg class="shap-chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="单条预测的 SHAP 瀑布图，从底部基准向顶部预测累计，红色增加预测，蓝色降低预测">${svg.join("")}</svg>`;
  }

  function render({ data, skuIds, storeId = "all", sampleId = "" } = {}) {
    const shap = data?.shap;
    if (!shap?.rowsData?.length) return { html: `<div class="empty-state">暂无测试期解释记录。</div>`, sampleId: "" };
    const skuSet = Array.isArray(skuIds) ? new Set(skuIds.map(String)) : null;
    const rows = shap.rowsData.filter(row => (!skuSet || skuSet.has(String(row.skuId)))
      && (storeId === "all" || String(row.storeId) === String(storeId)))
      .slice().sort((a, b) => String(a.week).localeCompare(String(b.week))
        || String(a.skuId).localeCompare(String(b.skuId)) || String(a.storeId).localeCompare(String(b.storeId)));
    if (!rows.length) return { html: `<div class="empty-state">当前筛选下没有完整可售的测试期解释记录。</div>`, sampleId: "" };
    const products = new Map((data.products || []).map(product => [String(product.skuId), product]));
    const stores = new Map((data.stores || []).map(store => [String(store.storeId), store]));
    const features = shap.features || Object.keys(rows[0].contributions || {});
    const importance = features.map(key => ({
      key, label: labelFor(key, shap.labels), value: average(rows.map(row => Math.abs(finite(row.contributions[key]))))
    })).sort((a, b) => b.value - a.value);
    const lastWeek = rows[rows.length - 1].week;
    const fallback = rows.find(row => row.week === lastWeek);
    const defaultSampleId = data.source?.exampleSampleId || shap.metadata?.exampleSampleId || shap.exampleSampleId;
    const selected = rows.find(row => row.sampleId === sampleId)
      || rows.find(row => row.sampleId === defaultSampleId) || fallback;
    const local = features.map(key => ({ key, label: labelFor(key, shap.labels), value: finite(selected.contributions[key]) }))
      .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
    const additivity = Math.abs(finite(selected.baseLogUnits)
      + local.reduce((total, item) => total + item.value, 0) - finite(selected.predictedLogUnits));
    const priceImportance = importance.find(item => item.key === "log_price")?.value || 0;
    const sampleOptions = rows.map(row => {
      const product = products.get(String(row.skuId));
      const label = `${row.week} · ${product?.shortName || product?.productName || row.skuId}（${row.skuId}） · ${stores.get(String(row.storeId))?.storeName || row.storeName || row.storeId}`;
      return `<option value="${escape(row.sampleId)}"${row.sampleId === selected.sampleId ? " selected" : ""}>${escape(label)}</option>`;
    }).join("");
    const table = local.map(item => `<tr><td style="font-size:12px">${escape(item.label)}</td><td style="font-size:12px">${escape(featureValue(item.key, selected.featureValues?.[item.key], products, stores))}</td><td style="font-size:12px;color:${item.value > 0 ? POSITIVE : item.value < 0 ? NEGATIVE : "#737989"}">${signed(item.value)}</td></tr>`).join("");
    const selectedProduct = products.get(String(selected.skuId));
    const selectedChannel = stores.get(String(selected.storeId))?.storeName || selected.storeName || selected.storeId;
    const selectedContext = `${selected.week} · ${selectedProduct?.shortName || selectedProduct?.productName || selected.skuId} · ${selectedChannel}`;
    const markup = `
      ${kpis([
        { label: "测试期解释记录", value: `${integer(rows.length)} 条`, note: `${new Set(rows.map(row => row.skuId)).size} 个 SKU · ${new Set(rows.map(row => row.storeId)).size} 个销售渠道` },
        { label: "平均绝对贡献最高", value: importance[0]?.label || "—", note: `mean(|SHAP|) = ${(importance[0]?.value || 0).toFixed(4)}` },
        { label: "价格平均绝对贡献", value: priceImportance.toFixed(4), note: "log(销量) 贡献尺度", tone: "model" },
        { label: "全量 SHAP 加和误差", value: finite(shap.maxAdditivityAbsError).toExponential(1), note: "基准 + 特征贡献 = 模型 log 预测" }
      ])}
      <div class="shap-grid">
        <section class="market-panel"><div class="market-panel-head"><div><h2>全局预测贡献</h2><p>当前筛选 ${integer(rows.length)} 条测试记录的 mean(|SHAP|)，按贡献幅度排序。</p></div><span class="market-inline-badge">XGBoost TreeSHAP</span></div>${importanceBars(importance)}</section>
        <section class="market-panel"><div class="market-panel-head"><div><h2>价格贡献分布</h2><p>横轴为成交价 / SKU 参考价；颜色区分促销状态。</p></div></div><div class="market-chart-wrap">${priceScatter(rows, products, stores)}</div>${legend([{ label: "无促销", color: NEGATIVE }, { label: "促销", color: POSITIVE }])}</section>
      </div>
      <section class="market-panel" style="margin-top:13px" data-model-sha256="${escape(data.source?.modelSha256 || "")}">
        <div class="market-panel-head"><div><h2>解释一条珀莱雅销量预测</h2><p>${escape(selectedContext)}；各项贡献共同还原同一商品、销售渠道和周次的预测。</p></div><select class="shap-local-select" id="marketShapSample" aria-label="选择周、商品和销售渠道的预测记录">${sampleOptions}</select></div>
        ${kpis([
          { label: "观测销量", value: `${integer(selected.actualUnits)} 件`, note: selected.week, tone: "actual" },
          { label: "XGBoost 预测销量", value: `${amount(selected.predictedUnits)} 件`, note: `销量尺度校正 × ${finite(selected.smearingFactor).toFixed(6)}`, tone: "model" },
          { label: "实际成交价", value: money(selected.price), note: `促销：${finite(selected.promoFlag) ? "是" : "否"} · 参考价 ${money(selected.referencePrice)}` },
          { label: "预测 log(销量)", value: finite(selected.predictedLogUnits).toFixed(4), note: `本条加和误差 ${additivity.toExponential(1)}` }
        ])}
        <div class="shap-waterfall-wrap">${waterfall(selected, local, products, stores)}</div>
        ${legend([{ label: "提高预测", color: POSITIVE }, { label: "降低预测", color: NEGATIVE }])}
        <div class="market-table-wrap"><table class="market-table shap-feature-table"><thead><tr><th style="font-size:12px">特征</th><th style="font-size:12px">模型输入值</th><th style="font-size:12px">SHAP 贡献（log 销量）</th></tr></thead><tbody>${table}</tbody></table></div>
        <p class="table-foot" style="font-size:12px">预测件数 = exp(基准 + 各因素贡献之和) × ${finite(selected.smearingFactor).toFixed(6)}。销量尺度校正用于从对数还原件数，单项 SHAP 贡献不能直接当作增加或减少的件数。</p>
      </section>
      <p class="market-method-note">${escape(shap.method || "XGBoost TreeSHAP")}；贡献单位为 log(销量)。商品与渠道销售单元的编码贡献分别汇总，保留逐条加和性。背景为训练树路径覆盖统计；SHAP 解释同一模型的预测关系，价格响应与调价模拟使用 DML 价格弹性。</p>`;
    return { html: markup, sampleId: selected.sampleId };
  }

  window.MarketShapView = { render };
})();
