/* Management questions and decision outputs, computed from the shared market estimates. */
(function () {
  "use strict";
  const FLOW = window.MarketDecisionFlow;
  const steps = [
    { key: "overview", title: "经营诊断", question: "经营表现哪里变了？" },
    { key: "models", title: "预测检验", question: "销量预测可靠吗？" },
    { key: "shap", title: "驱动解释", question: "什么在拉动销量？" },
    { key: "elasticity", title: "价格响应", question: "改价后销量怎么变？" },
    { key: "scenario", title: "候选价比较与财务准入", question: "哪个价格更赚钱、能准入？" },
    { key: "experiment", title: "A/B 验证", question: "方案实际有效吗？" }
  ];
  const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const number = value => value == null || !Number.isFinite(Number(value)) ? "—" : Number(value).toLocaleString("zh-CN", { maximumFractionDigits: 1 });
  const money = value => value == null || !Number.isFinite(Number(value)) ? "—" : "¥" + Number(value).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pct = value => value == null || !Number.isFinite(Number(value)) ? "—" : (Number(value) * 100).toFixed(1) + "%";
  const signedPct = value => value == null ? "—" : (value > 0 ? "+" : "") + pct(value);
  const signedMoney = value => (value > 0 ? "+" : value < 0 ? "−" : "") + money(Math.abs(value));
  const action = (key, label, secondary = false) => `<button type="button" class="flow-action${secondary ? " secondary" : ""}" data-flow-view="${key}">${escape(label)}</button>`;
  const card = (label, value, detail) => `<div class="flow-evidence"><label>${escape(label)}</label><strong>${escape(value)}</strong><small>${escape(detail)}</small></div>`;
  const total = (rows, field) => rows.reduce((sum, row) => sum + Number(row[field] || 0), 0);
  const feature = item => item ? `${item.label} ${item.value > 0 ? "+" : ""}${item.value.toFixed(3)}` : "没有对应贡献";

  function brief(context) {
    const { view, data, skuIds, storeIds, sampleId, rows, comparison, inputs, targetMargin } = context;
    const index = steps.findIndex(step => step.key === view), step = steps[index];
    let cards = [], body = "", next = "";
    if (view === "overview") {
      const weeks = [...new Set(rows.map(row => row.weekIndex))].sort((a, b) => a - b).slice(-8);
      const recent = rows.filter(row => weeks.slice(-4).includes(row.weekIndex));
      const prior = rows.filter(row => weeks.slice(0, -4).includes(row.weekIndex));
      const recentUnits = total(recent, "unitsSold"), priorUnits = total(prior, "unitsSold");
      const change = weeks.length === 8 && priorUnits > 0 ? recentUnits / priorUnits - 1 : null;
      const stockout = rows.length ? rows.filter(row => row.availableDays < 7).length / rows.length : null;
      cards = [card("最近四周销量", `${number(recentUnits)} 件`, `所选商品与渠道，${recent[0]?.week || "—"} 起`),
        card("相较前四周", signedPct(change), "结合促销、活动节点与价格变化查看"),
        card("含缺货的周度记录", pct(stockout), "先排查可售天数，再判断需求变化")];
      body = "选定商品与销售渠道，结合成交价、促销和可售天数，明确这次要解决的经营问题。";
      next = "接下来检验：这些历史变化，模型能否在未参与训练的样本上预测出来？";
    } else if (view === "models") {
      const assessment = FLOW.modelAssessment(data, skuIds, storeIds), preferred = assessment.preferred;
      cards = [card("验证集误差最低", preferred?.label || "暂无可比较模型", "以验证集比较模型，测试集留作最终核验"),
        card("该模型验证集 WAPE", pct(preferred?.validation?.wape), `${number(preferred?.validation?.n)} 条记录；误差绝对值合计 / 实际销量合计`),
        card("该模型测试集 WAPE", pct(preferred?.test?.wape), `${number(preferred?.test?.n)} 条未参与拟合与选型的记录`)];
      body = "三种 OLS 逐步加入控制因素和商品差异，XGBoost 补充非线性关系。对比同一批样本的误差，判断预测是否足以支持经营讨论。";
      next = "下一步解释 XGBoost 的具体预测，查看价格、促销和需求各贡献了多少。";
    } else if (view === "shap") {
      const assessment = FLOW.shapAssessment(data, skuIds, storeIds, sampleId), selected = assessment.selected;
      cards = [card("当前样本的销量预测", `${number(assessment.predictedUnits)} 件`, `${selected?.week || "—"} · ${data.products.find(product => product.skuId === selected?.skuId)?.shortName || "—"}`),
        card("本次最大拉低因素", feature(assessment.negative), "SHAP 为模型输出对数销量上的贡献"),
        card("价格对本次预测的贡献", assessment.priceContribution == null ? "—" : assessment.priceContribution.toFixed(3),
          assessment.priceMultiplier == null ? "暂无有效贡献" : `预测分解中的价格乘数 ×${assessment.priceMultiplier.toFixed(3)}，用于解释本次预测`)];
      body = "先看整体上模型常用哪些因素，再看当前商品、渠道与周次的预测分解。价格贡献为负，可作为检查价格竞争力的线索，下一步再判断改价的销量响应。";
      next = "要判断降价是否值得，还要估计改价后的销量响应，再算贡献利润。";
    } else if (view === "elasticity") {
      const assessment = FLOW.elasticityAssessment(data, skuIds), valid = assessment.profiles.filter(profile => profile.dml);
      cards = valid.map(profile => card(profile.product.shortName, `DML 弹性 ${Number(profile.dml.elasticity).toFixed(2)}`,
        `涨价 1%，销量响应约 ${signedPct(profile.responseToOnePercent)}；${profile.intervalCrossesZero ? "区间跨零，方向仍不确定" : "区间方向明确"}`));
      if (valid.length === 1) {
        const profile = valid[0];
        cards.push(card("DML 弹性估计区间", `${Number(profile.dml.lower).toFixed(2)} 至 ${Number(profile.dml.upper).toFixed(2)}`, "95% 区间；在方案比较中传播为销量与利润范围"));
        cards.push(card("与 SKU OLS 对照", profile.ols ? `OLS ${Number(profile.ols.elasticity).toFixed(2)}` : "暂无 OLS 估计", profile.directionAgreement ? "方向一致，进一步比较效应大小与区间" : "方向存在分歧，先核对控制因素与价格变化"));
      }
      body = "OLS 提供加入控制因素后的价格关系；DML 先剔除需求、促销、投放等因素可解释的部分，再估计价格响应。两者对照，关注方向、差异与估计区间。";
      next = "选择一个商品进入方案比较：保留该 SKU 的 DML 弹性，用具体渠道近期销量和统一成本测算。";
    } else if (view === "scenario") {
      const selected = comparison?.rows.find(row => Math.abs(row.price - context.selectedPrice) < 0.005) || comparison?.recommended;
      cards = [card("测算依据", `${inputs?.product?.shortName || "—"} · ${inputs?.store?.channel || "—"}`, "最近四个完整可售周折算至基准价；使用同 SKU 的 DML 弹性"),
        card("统一财务目标", pct(targetMargin), `${inputs?.horizonWeeks || 4} 周贡献利润率，所有候选价采用同一成本`),
        card("当前选中方案", selected ? money(selected.price) : "暂无可行方案", selected ? `预计贡献利润 ${money(selected.profit)}，较原价 ${signedMoney(selected.incrementalProfit)}` : "先核对价格、销量与成本输入")];
      body = "并列比较原价、降价和涨价；每个价格都重算销量、贡献利润与财务销量门槛。优先考虑改善利润且覆盖门槛的候选，再用实验验证。";
      next = "输出具体候选价格、利润变化及准入判断，进入实验设计；实验结果决定是否申请推广。";
    } else {
      const selected = selection(context);
      cards = [card("A 组：当前原价", money(inputs?.reference), "沿用当前商品、渠道、成本和活动玩法"),
        card("B 组：所选候选价", selected ? money(selected.price) : "尚未选择", selected ? `四周预计增量利润 ${signedMoney(selected.incrementalProfit)}` : "返回上一步比较价格方案"),
        card("实验核心指标", "每位入组用户贡献利润", "比较 B−A 的改善及其 95% 区间，同时核验样本与观察周期")];
      body = "把上一步选中的价格作为待检验方案，原价作为对照。用随机分组后的真实成交、成本与退款结果，判断方案是否带来经营改善。";
      next = "进入实验台设定样本、周期和费用边界；结果支持改善后，再申请推广。";
    }
    const nextButton = index < steps.length - 1 ? action(steps[index + 1].key, `下一步：${steps[index + 1].title}`) : "";
    return `<section class="market-flow-brief"><div class="flow-brief-heading"><div><div class="flow-step-kicker">决策分析 · 第 ${index + 1} / ${steps.length} 步 · ${escape(step.title)}</div><h2>${escape(step.question)}</h2><p>${escape(body)}</p></div></div><div class="flow-evidence-grid">${cards.join("")}</div><div class="flow-next-line"><div class="flow-next-copy">${escape(next)}</div>${nextButton}</div></section>`;
  }

  function footer(view) {
    const index = steps.findIndex(step => step.key === view);
    return `<div class="market-flow-footer"><div>${index > 0 ? action(steps[index - 1].key, `上一步：${steps[index - 1].title}`, true) : "从经营现状开始，逐步形成候选方案。"}</div><div>${index < steps.length - 1 ? action(steps[index + 1].key, `下一步：${steps[index + 1].title}`) : "候选测算 → 实验验证 → 经营决策"}</div></div>`;
  }

  function modelRoles() {
    return `<section class="market-panel" style="margin-top:16px"><div class="market-panel-head"><div><h2>这些模型怎样接力回答问题？</h2><p>先比较预测，再解释预测，最后估计调价响应。</p></div></div><div class="market-table-wrap"><table class="flow-model-roles"><thead><tr><th>模型 / 估计</th><th>回答的问题</th><th>在决策流程中的作用</th></tr></thead><tbody>
      <tr><td>简单 OLS</td><td>价格与销量的基础关系是什么？</td><td>纳入商品和销售单元差异，建立比较基线。</td></tr>
      <tr><td>控制因素 OLS</td><td>加入需求、季节、促销、投放和竞品后，关系怎样变化？</td><td>检查基础关系是否混入其他因素的影响。</td></tr>
      <tr><td>SKU 弹性 OLS</td><td>不同商品的价格响应有多大差异？</td><td>允许商品具有不同弹性，与 DML 估计对照。</td></tr>
      <tr><td>XGBoost</td><td>考虑非线性与因素组合后，销量能否预测得更准？</td><td>在验证集比较表现，并在测试集核验；由 SHAP 解释其预测。</td></tr>
      <tr><td>TreeSHAP</td><td>什么因素推高或拉低了这次 XGBoost 预测？</td><td>形成经营诊断线索；价格线索交给价格响应估计进一步检验。</td></tr>
      <tr><td>DML</td><td>控制已观测因素后，价格变化对应多大的销量响应？</td><td>输出各 SKU 弹性及区间，进入具体价格的销量与利润测算。</td></tr>
    </tbody></table></div></section>`;
  }

  function candidateHref(inputs, selected) {
    const url = new URL("ab-test-lab.html", window.location.href);
    url.searchParams.set("activity", inputs.activity.id);
    url.searchParams.set("product", inputs.product.key);
    url.searchParams.set("marketSource", "market-response");
    url.searchParams.set("marketCandidatePrice", selected.price.toFixed(2));
    url.searchParams.set("marketReferencePrice", inputs.reference.toFixed(2));
    return url.pathname.split("/").pop() + url.search;
  }

  function selection({ comparison, selectedPrice }) {
    return comparison?.rows.find(row => Math.abs(row.price - selectedPrice) < 0.005)
      || comparison?.recommended || comparison?.baseline || null;
  }

  function experiment(context) {
    const { inputs, targetMargin, comparison } = context;
    const selected = selection(context);
    if (!selected || !inputs) return `<section id="marketFlowExperiment" class="market-panel"><div class="empty-state">${escape(comparison?.error || "尚无有效候选方案，请返回上一步核对销量、价格和成本。")}</div>${action("scenario", "返回候选价比较", true)}</section>`;
    const current = Math.abs(selected.change) < 1e-8;
    const eligible = !inputs.product.isSupplemental && selected.pointPass && selected.incrementalProfit > 0.005 && !current;
    const reason = inputs.product.isSupplemental ? "需先配置该商品的活动方案、玩法和费用，再进入实验设计。"
      : current ? "当前选择与原价相同，无需创建调价实验；可返回上一步选择其他候选。"
      : !selected.pointPass ? "当前候选预计销量未覆盖财务门槛，先返回上一步调整方案。"
      : selected.incrementalProfit <= 0.005 ? comparison.baseline?.pointPass
        ? "当前候选的预计贡献利润未优于原价，优先保留原方案。"
        : `当前候选覆盖财务目标，但预计贡献利润${selected.incrementalProfit < -0.005 ? "低于原价" : "与原价接近"}；原价未达到当前目标，需要权衡目标要求与利润。当前实验准入要求候选预计增加贡献利润，暂不创建草稿。`
      : "当前候选覆盖财务门槛且预计改善贡献利润，可以创建实验草稿并补齐实验设计。";
    const gate = selected.requiredSales == null ? "当前价格下目标不可达" : `需 ${number(selected.requiredSales)} 件，预计 ${number(selected.quantity)} 件；${selected.intervalPass ? "弹性参数区间下限也覆盖" : selected.pointPass ? "仅点估计覆盖" : "未覆盖"}`;
    return `<section id="marketFlowExperiment" class="market-panel"><div class="market-panel-head"><div><h2>把所选价格交给真实经营结果检验</h2><p>${escape(inputs.product.shortName)} · ${escape(inputs.store.channel)} · 候选来自上一步价格比较</p></div></div><div class="market-table-wrap"><table class="market-table"><thead><tr><th>实验设计要素</th><th>当前方案</th></tr></thead><tbody>
      <tr><td>A 组：当前原价</td><td>${money(inputs.reference)}</td></tr>
      <tr><td>B 组：所选候选价</td><td>${money(selected.price)}</td></tr>
      <tr><td>保持一致的经营条件</td><td>同一商品、渠道与活动玩法；单位变动成本 ${money(inputs.marketUnitVariableCost)}，固定费用 ${money(inputs.fixedCost)}。</td></tr>
      <tr><td>四周预计贡献利润改善</td><td>${signedMoney(selected.incrementalProfit)}；候选贡献利润 ${money(selected.profit)}。</td></tr>
      <tr><td>财务准入 · 目标 ${pct(targetMargin)}</td><td>${escape(gate)}</td></tr>
      <tr><td>需要用实验检验的假设</td><td>价格改变后的销量响应，能否抵消单位利润变化，并改善每位入组用户的贡献利润？</td></tr>
    </tbody></table></div><div class="flow-options-actions"><span>${escape(reason)}</span><div>${eligible ? `<a class="flow-action" href="${escape(candidateHref(inputs, selected))}">以 ${money(selected.price)} 创建调价实验草稿</a>` : ""}${action("scenario", "返回比较与调整", true)}</div></div></section>
      <section class="market-panel" style="margin-top:16px"><div class="market-panel-head"><div><h2>用什么证据决定是否推广？</h2><p>A/B 实验 · 随机分组 · 完整观察期</p></div></div><div class="market-table-wrap"><table class="market-table"><thead><tr><th>要回答的管理问题</th><th>实验台中的验证方法</th></tr></thead><tbody>
      <tr><td>比较是否公平？</td><td>同商品、同渠道随机分组，保留所有入组用户，核验分组比例与数据完整性。</td></tr>
      <tr><td>收益改善是否可信？</td><td>预先设定最小经营改善、样本量与周期；计入退款、商品成本、投放及固定费用，比较 B−A 的每位用户贡献利润及其 95% 区间。</td></tr>
      <tr><td>什么时候做经营决策？</td><td>完成样本、周期和退款观察后，再按预设门槛判断；证据支持改善后申请推广审批。</td></tr>
    </tbody></table></div></section>`;
  }

  function candidates({ inputs, comparison, selectedPrice, targetMargin }) {
    if (!comparison?.rows.length) return `<div class="empty-state">${escape(comparison?.error || "暂无有效候选价格")}</div>`;
    const selected = comparison.rows.find(row => Math.abs(row.price - selectedPrice) < 0.005) || comparison.recommended || comparison.baseline;
    const best = comparison.recommended;
    const feasible = selected.pointPass;
    const improvement = selected.incrementalProfit > 0.005;
    const current = Math.abs(selected.change) < 1e-8;
    let conclusion = !feasible ? "预计销量未覆盖财务门槛，先调整候选方案。"
      : current ? "保留原价，并以原方案作为后续比较基准。"
      : improvement ? "点估计支持进入实验验证，尚待真实经营结果检验。"
      : comparison.baseline?.pointPass ? "该价格覆盖财务门槛，但预计利润未优于原价，优先保留原方案。"
      : `该价格覆盖财务门槛，但预计利润${selected.incrementalProfit < -0.005 ? "低于原价" : "与原价接近"}；原价未达到当前目标，需要权衡目标要求与利润。`;
    const gate = !selected.financeFeasible ? "该价格无法达到目标贡献利润率。"
      : `同价达到 ${pct(targetMargin)} 贡献率需 ${number(selected.requiredSales)} 件；预计 ${number(selected.quantity)} 件。${selected.intervalPass ? "弹性参数区间对应的销量下限也覆盖门槛。" : selected.pointPass ? "点估计覆盖门槛，弹性参数区间下限未覆盖。" : "点估计未覆盖门槛。"}`;
    const link = action("experiment", "下一步：A/B 验证");
    const next = inputs.product.isSupplemental ? "进入活动审批与实验前，需先配置该商品的活动方案、玩法和费用。"
      : "实验以每位入组用户的贡献利润改善为核心，检验销量变化能否抵消单位利润变化；通过后再申请推广。";
    const decisionLink = window.ScenarioNavigation?.href("decision-agent.html", { selectedPrice: selected.price, targetMargin })
      || `decision-agent.html?candidatePrice=${encodeURIComponent(selected.price)}&targetMargin=${encodeURIComponent(targetMargin)}`;
    const shownPrices = new Set([-0.1, -0.05, 0, 0.05, 0.1].map(change => Math.round(inputs.reference * (1 + change) * 100) / 100));
    [comparison.baseline, selected, best, comparison.maxDemand].filter(Boolean).forEach(row => shownPrices.add(row.price));
    const shownRows = comparison.rows.filter(row => shownPrices.has(row.price));
    const rows = shownRows.map(row => `<tr class="${row === selected ? "flow-option-selected" : ""}"><td><strong>${money(row.price)}</strong><br><small>${Math.abs(row.change) < 1e-8 ? "原价" : signedPct(row.change)}${row === best ? " · 利润最高" : ""}${row === comparison.maxDemand ? " · 达标销量最大" : ""}</small></td><td>${number(row.quantity)}<br><small>${number(row.quantityLow)}–${number(row.quantityHigh)}</small></td><td>${money(row.revenue)}</td><td>${money(row.profit)}</td><td class="${row.incrementalProfit > 0 ? "flow-positive" : row.incrementalProfit < 0 ? "flow-negative" : ""}">${signedMoney(row.incrementalProfit)}</td><td>${pct(row.margin)}</td><td>${row.requiredSales == null ? "目标不可达" : `${number(row.requiredSales)} 件`}<br><small>${!row.financeFeasible ? "当前价格无可行解" : row.intervalPass ? "参数区间下限覆盖" : row.pointPass ? "仅点估计覆盖" : "未覆盖门槛"}</small></td><td><button type="button" class="flow-action secondary" data-flow-price="${row.price}" aria-pressed="${row === selected}">${row === selected ? "已选中" : "查看方案"}</button></td></tr>`).join("");
    return `<section class="flow-options-panel"><div class="market-panel-head"><div><h2>先比较候选价格，再决定是否进入实验</h2><p>${escape(inputs.product.shortName)} · ${escape(inputs.store.channel)} · ${inputs.horizonWeeks} 周 · 目标贡献利润率 ${pct(targetMargin)}</p></div></div><div class="market-table-wrap"><table class="market-table"><thead><tr><th>候选成交价</th><th>销量（件）<br>弹性参数对应范围</th><th>销售收入</th><th>贡献利润</th><th>较原价增量利润</th><th>贡献利润率</th><th>同价财务销量门槛</th><th>选择</th></tr></thead><tbody>${rows}</tbody></table></div><p>在原价 ±${pct(window.APP_DATA?.decisionAgentDemo?.marketPriceRangePct ?? 0.2)} 范围内评估 ${comparison.rows.length} 个价格，表中展示常用档位、当前选择及两类达标最优方案。${best ? `全部达标候选中，${money(best.price)} 的预计贡献利润最高，为 ${money(best.profit)}。` : "全部候选价格的点估计均未覆盖财务门槛。"}按最近历史需求与同一成本比较；销量范围仅传播弹性参数区间。</p><div class="flow-options-actions"><span>可继续在下方按目标贡献利润率反推其他价格，再加入比较。</span></div></section><section class="flow-decision-output" aria-live="polite"><p><strong>当前方案：${money(selected.price)} · ${escape(conclusion)}</strong></p><p>${escape(gate)}</p><p>四周贡献利润 ${money(selected.profit)}，相对原价 ${signedMoney(selected.incrementalProfit)}；弹性参数对应的利润范围 ${money(selected.profitLow)}–${money(selected.profitHigh)}。</p><p>${escape(next)}</p><div class="flow-options-actions">${link}${!inputs.product.isSupplemental ? `<a class="flow-action secondary" href="${escape(decisionLink)}">核对选中价格的准入与目标取舍</a>` : ""}</div></section>`;
  }
  window.MarketFlowView = { steps, brief, footer, modelRoles, candidates, experiment };
})();
