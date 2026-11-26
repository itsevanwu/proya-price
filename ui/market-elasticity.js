/* Proya scenario estimates exported by offline training; filtering never refits them. */
(function () {
  "use strict";
  const html = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const count = value => Number(value).toLocaleString("zh-CN");
  const colors = ["#4f5bd5", "#26775f", "#bc8434"];

  function chart(profiles, products) {
    const width = 1120, left = 300, right = 135, top = 45, rowHeight = 78;
    const bottom = top + profiles.length * rowHeight, height = bottom + 70;
    const lower = Math.floor(Math.min(...profiles.map(row => row.lower), -1) * 2) / 2;
    const upper = Math.ceil(Math.max(...profiles.map(row => row.upper), 0) * 2) / 2;
    const x = value => left + (value - lower) / (upper - lower || 1) * (width - left - right);
    const y = index => top + (index + 0.5) * rowHeight;
    const categories = [...new Set(products.map(row => row.category))];
    const out = [];
    for (let tick = 0; tick <= 5; tick++) {
      const value = lower + (upper - lower) * tick / 5;
      out.push(`<line x1="${x(value)}" x2="${x(value)}" y1="${top}" y2="${bottom}" stroke="#e9ebf2"/><text x="${x(value)}" y="${bottom + 25}" text-anchor="middle" fill="#858b9b" font-size="12">${value.toFixed(1)}</text>`);
    }
    out.push(`<line x1="${x(0)}" x2="${x(0)}" y1="${top}" y2="${bottom}" stroke="#aeb3c1" stroke-dasharray="4 4"/><text x="${x(0)}" y="${top - 13}" text-anchor="middle" fill="#858b9b" font-size="12">零效应</text>`);
    profiles.forEach((row, index) => {
      const product = products.find(product => product.skuId === row.skuId);
      const yy = y(index), color = colors[categories.indexOf(product?.category) % colors.length] || colors[0];
      const name = product?.shortName || product?.productName || "未命名商品";
      out.push(`<g data-elasticity-sku="${html(row.skuId)}"><title>${html(product?.productName || name)} · ${row.elasticity.toFixed(4)} [${row.lower.toFixed(4)}, ${row.upper.toFixed(4)}]</title><text x="${left - 22}" y="${yy - 2}" text-anchor="end" fill="#363b4b" font-size="15">${html(name)}</text><text x="${left - 22}" y="${yy + 18}" text-anchor="end" fill="#858b9b" font-size="12">${html(product?.category)}</text><line x1="${x(row.lower)}" x2="${x(row.upper)}" y1="${yy}" y2="${yy}" stroke="${color}" stroke-width="3"/><line x1="${x(row.lower)}" x2="${x(row.lower)}" y1="${yy - 7}" y2="${yy + 7}" stroke="${color}" stroke-width="2"/><line x1="${x(row.upper)}" x2="${x(row.upper)}" y1="${yy - 7}" y2="${yy + 7}" stroke="${color}" stroke-width="2"/><circle cx="${x(row.elasticity)}" cy="${yy}" r="6" fill="${color}" stroke="#fff" stroke-width="2"/><text x="${width - right + 25}" y="${yy + 5}" fill="${color}" font-size="15" font-weight="600">${row.elasticity.toFixed(3)}</text></g>`);
    });
    out.push(`<text x="${(left + width - right) / 2}" y="${height - 12}" text-anchor="middle" fill="#646a79" font-size="12">价格弹性 · 点为估计值，横线为 95% 估计区间</text>`);
    return `<svg class="market-chart elasticity-sku-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${profiles.length} 个 SKU 的价格弹性与 95% 区间">${out.join("")}</svg>`;
  }

  function render({ data, skuIds, method = "dml" }) {
    const products = data.products.filter(product => skuIds.includes(product.skuId));
    const profiles = data.elasticities.filter(row => row.model === method && skuIds.includes(row.skuId));
    if (!profiles.length) return `<div class="empty-state">当前筛选没有可用的 SKU 弹性结果。</div>`;
    const isDml = method === "dml";
    const modelName = isDml ? "DML · 双重机器学习" : "OLS 基线 · SKU 弹性";
    const values = profiles.map(row => row.elasticity).sort((a, b) => a - b);
    const middle = Math.floor(values.length / 2);
    const median = values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
    const sampleCounts = data.trainingSamplesBySku || {};
    const trainingN = profiles.reduce((total, row) => total + (sampleCounts[row.skuId] ?? row.n ?? 0), 0);
    const allTrainingN = data.products.reduce((total, product) => total + (sampleCounts[product.skuId] ?? 0), 0);
    const trainingPeriod = data.source?.trainingWeeks ? `前 ${count(data.source.trainingWeeks)} 周` : "训练期";
    const channelCount = new Set((data.stores || []).map(store => store.storeId)).size;
    const channelScope = channelCount ? `全部 ${channelCount} 个销售渠道` : "全部销售渠道";
    const kpis = [
      ["已展示商品", `${profiles.length} 个 SKU`, `${new Set(products.map(product => product.category)).size} 个品类`],
      ["SKU 弹性中位数", median.toFixed(3), "描述商品分布，不代表总体效应"],
      ["SKU 估计值范围", `${values[0].toFixed(2)} ～ ${values[values.length - 1].toFixed(2)}`, "各商品点估计的最小值至最大值"],
      ["所选 SKU 训练记录", `${count(trainingN)} 条`, `${trainingPeriod} · ${channelScope}`]
    ];
    const tableRows = profiles.map(row => {
      const product = products.find(product => product.skuId === row.skuId);
      const samples = sampleCounts[row.skuId] ?? row.n;
      return `<tr><td>${html(row.skuId)}</td><td>${html(product?.productName)}</td><td>${html(product?.category)}</td><td>${row.elasticity.toFixed(4)}</td><td>${row.lower.toFixed(4)} ～ ${row.upper.toFixed(4)}</td><td>${samples == null ? "未提供" : count(samples)}</td></tr>`;
    }).join("");
    const categoryLegend = [...new Set(data.products.map(product => product.category))].map((category, index) => `<span class="market-legend-item"><i class="market-swatch" style="border-color:${colors[index % colors.length]}"></i>${html(category)}</span>`).join("");
    const pooled = data.elasticities.find(row => row.model === "dml" && row.skuId === "POOLED");
    return `<div class="market-control-line"><label for="marketElasticityMethod">估计方法</label><select id="marketElasticityMethod"><option value="dml" ${isDml ? "selected" : ""}>DML · 双重机器学习</option><option value="controlled_sku" ${!isDml ? "selected" : ""}>OLS 基线 · SKU 弹性</option></select></div>
      <div class="market-kpis">${kpis.map(([label, value, note]) => `<div class="market-kpi model"><div class="market-kpi-label">${label}</div><div class="market-kpi-value">${value}</div><div class="market-kpi-note">${note}</div></div>`).join("")}</div>
      <section class="market-panel"><div class="market-panel-head"><div><h2>珀莱雅 SKU 价格响应</h2><p>${modelName} · 价格提高 1% 时，销量的近似百分比变化。</p></div><span class="market-inline-badge">${profiles.length} 个 SKU</span></div><div class="market-chart-wrap elasticity-chart-wrap">${chart(profiles, data.products)}</div><div class="market-legend">${categoryLegend}</div></section>
      <div class="market-grid" style="margin-top:13px"><section class="market-panel"><div class="market-panel-head"><div><h2>估计口径</h2><p>控制商品、销售渠道与市场因素后估计价格响应；筛选只改变展示范围。</p></div></div><div class="market-table-wrap"><table class="market-table"><tbody><tr><td>因变量</td><td>log(销量)，仅正销量</td></tr><tr><td>价格变量</td><td>log(成交价 / SKU 参考价)</td></tr><tr><td>训练范围</td><td>${trainingPeriod} · ${channelScope}${allTrainingN ? ` · ${count(allTrainingN)} 条记录` : ""}</td></tr><tr><td>95% 区间</td><td>${isDml ? "按周聚类的 t 区间" : "按 SKU × 销售渠道聚类的 t 区间"}</td></tr></tbody></table></div><p class="table-foot">${isDml ? "部分线性模型；对价格与销量进行双重残差化，按连续周块交叉拟合；辅助模型使用 Ridge + XGBoost。" : "在设定回归方程中控制商品、销售渠道、促销、季节、趋势、投放、竞品价格及定价前需求信号。"} 估计依赖无遗漏混杂、有效价格变动等识别假设。区间反映系数估计的不确定性，不是销量预测区间。</p></section>
      <section class="market-panel"><div class="market-panel-head"><div><h2>总体结果与调价模拟</h2><p>商品对比、价格响应与调价使用同一组 SKU 系数。</p></div></div><div class="cost-breakdown">${pooled ? `<div class="cost-line"><span>全体 ${data.products.length} 个 SKU · DML 总体效应</span><strong>${pooled.elasticity.toFixed(4)}</strong></div><div class="cost-line"><span>总体 95% 区间</span><strong>${pooled.lower.toFixed(4)} ～ ${pooled.upper.toFixed(4)}</strong></div><p class="market-note">总体 DML 按剩余价格变动方差加权，不等于 SKU 简单平均；总体结果覆盖全体商品，不随筛选变化。</p>` : ""}<p class="market-note">调价模拟使用对应 SKU 的同一份 DML 系数。切换 OLS 用于比较估计方法。</p></div></section></div>
      <section class="market-panel" style="margin-top:13px"><div class="market-panel-head"><div><h2>SKU 估计明细</h2><p>${isDml ? "样本数为各 SKU 参与估计的销售记录。" : `OLS 在${channelScope}的完整训练样本${allTrainingN ? `（${count(allTrainingN)} 条）` : ""}上联合拟合；下表列出每个 SKU 对应的记录数。`}</p></div></div><div class="market-table-wrap"><table class="market-table"><thead><tr><th>商品编码</th><th>商品</th><th>品类</th><th>弹性</th><th>95% 区间</th><th>训练样本数</th></tr></thead><tbody>${tableRows}</tbody></table></div></section>`;
  }

  window.MarketElasticityView = { render };
})();
