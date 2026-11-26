/* URL-only context shared by the company overview and activity agents. */
(function () {
  "use strict";

  const APP = window.APP_DATA;
  if (!APP) return;
  const activities = APP.activities || [];
  const pages = new Set(["index.html", "finance-agent.html", "market-agent.html", "decision-agent.html", "budget-allocation.html", "budget-a2a.html", "ab-test-lab.html", "authorization.html", "execution-agent.html"]);
  const candidatePages = new Set(["market-agent.html", "decision-agent.html"]);
  const productKey = row => String(row?.mainCode || row?.materialNo || row?.unifiedCode || row?.product || "").trim();
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
  const currentPage = () => window.location.pathname.split("/").pop() || "index.html";

  function decimal(value) {
    if (typeof value !== "number" && typeof value !== "string") return null;
    if (!/^\d+(?:\.\d+)?$/.test(String(value))) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function validate(candidate) {
    const activity = activities.find(item => item.id === candidate.activityId)
      || activities.find(item => item.id === APP.meta?.currentActivityId)
      || activities[0];
    const products = activity?.categoryRows || [];
    const product = products.find(row => productKey(row) === String(candidate.productKey || "")) || products[0];
    const result = { activityId: activity?.id || "", productKey: productKey(product) };
    if (!candidatePages.has(currentPage())) return result;
    const targetMargin = decimal(candidate.targetMargin);
    if (targetMargin !== null && targetMargin >= 0 && targetMargin <= 1) result.targetMargin = targetMargin;
    const selectedPrice = decimal(candidate.selectedPrice);
    const record = activity?.calculationRecords?.[0];
    const archived = decimal(record?.extremeFinalPrice ?? record?.results?.["极限最终到手价"]);
    const reference = archived > 0 ? archived : decimal(product?.standardPrice || product?.retailPrice);
    const sameActivity = !candidate.activityId || candidate.activityId === result.activityId;
    const sameProduct = !candidate.productKey || String(candidate.productKey) === result.productKey;
    if (sameActivity && sameProduct && selectedPrice > 0 && reference > 0
      && Math.abs(selectedPrice * 100 - Math.round(selectedPrice * 100)) < 1e-7
      && selectedPrice >= reference * 0.8 - 1e-8 && selectedPrice <= reference * 1.2 + 1e-8) {
      result.selectedPrice = Math.round(selectedPrice * 100) / 100;
    }
    return result;
  }

  const initial = new URL(window.location.href);
  const oneParameter = key => initial.searchParams.getAll(key).length === 1 ? initial.searchParams.get(key) : null;
  let context = validate({ activityId: initial.searchParams.get("activity"), productKey: initial.searchParams.get("product"),
    selectedPrice: oneParameter("candidatePrice"), targetMargin: oneParameter("targetMargin") });

  function writeCandidateParameters(target, candidate) {
    for (const [parameter, key] of [["candidatePrice", "selectedPrice"], ["targetMargin", "targetMargin"]]) {
      if (candidate[key] !== undefined) target.searchParams.set(parameter, String(candidate[key]));
      else target.searchParams.delete(parameter);
    }
  }

  function get() { return { ...context }; }

  function describe() {
    const activity = activities.find(item => item.id === context.activityId);
    const product = activity?.categoryRows?.find(row => productKey(row) === context.productKey);
    return {
      ...get(), activity, product,
      activityLabel: activity?.title || activity?.requirementNo || context.activityId,
      productLabel: product?.product || product?.series || context.productKey
    };
  }

  function href(page, options = {}) {
    const source = new URL(window.location.href);
    const target = new URL(page, window.location.href);
    target.searchParams.set("activity", context.activityId);
    target.searchParams.set("product", context.productKey);
    ["focus", "view"].forEach(key => {
      if (options[key] !== undefined && options[key] !== null) target.searchParams.set(key, options[key]);
    });
    const branches = ["profit", "assets", "equity"];
    const branch = options.branch ?? source.searchParams.get("branch") ?? target.searchParams.get("branch");
    const selectedBranch = branches.includes(branch) ? branch : "profit";
    const targetName = target.pathname.split("/").pop();
    const candidate = candidatePages.has(currentPage()) && candidatePages.has(targetName)
      ? validate({ ...context,
        selectedPrice: Object.prototype.hasOwnProperty.call(options, "selectedPrice") ? options.selectedPrice : context.selectedPrice,
        targetMargin: Object.prototype.hasOwnProperty.call(options, "targetMargin") ? options.targetMargin : context.targetMargin }) : {};
    writeCandidateParameters(target, candidate);
    if (["ab-test-lab.html", "authorization.html"].includes(targetName) && target.searchParams.get("kind") !== "budget" && source.searchParams.has("experiment") && !target.searchParams.has("experiment")) {
      target.searchParams.set("experiment", source.searchParams.get("experiment"));
      if (targetName === "authorization.html") target.searchParams.set("kind", "experiment");
    }
    target.searchParams.set("branch", selectedBranch);
    if ((options.scope ?? source.searchParams.get("scope")) === "closed") target.searchParams.set("scope", "closed");
    else target.searchParams.delete("scope");
    if ((target.pathname.split("/").pop() || "index.html") === "index.html") {
      const anchor = selectedBranch === "profit" ? "activity-contribution" : "roe-panel-" + selectedBranch;
      const branchAnchors = ["activity-contribution", "roe-panel-profit", "roe-panel-assets", "roe-panel-equity"];
      if (!target.searchParams.has("focus") || branchAnchors.includes(target.searchParams.get("focus"))) {
        target.searchParams.set("focus", anchor);
      }
      if (!target.hash || branchAnchors.includes(target.hash.slice(1))) target.hash = anchor;
    }
    return `${target.pathname.split("/").pop() || "index.html"}${target.search}${target.hash}`;
  }

  function updateURL() {
    const target = new URL(window.location.href);
    target.searchParams.set("activity", context.activityId);
    target.searchParams.set("product", context.productKey);
    writeCandidateParameters(target, context);
    // Keep the current page's branch, focus, view, other query values, and hash.
    window.history.replaceState(window.history.state, "", target.href);
  }

  function refreshLinks() {
    document.querySelectorAll("a[href]").forEach(link => {
      const original = link.getAttribute("href");
      if (!original || original.startsWith("#")) return;
      let target;
      try { target = new URL(original, window.location.href); } catch (_) { return; }
      const name = target.pathname.split("/").pop() || "index.html";
      const sameDirectory = target.pathname.slice(0, target.pathname.lastIndexOf("/")) === window.location.pathname.slice(0, window.location.pathname.lastIndexOf("/"));
      if (target.origin !== window.location.origin || !sameDirectory || !pages.has(name)) return;
      link.setAttribute("href", href(original));
    });
  }

  function mount() {
    const target = document.getElementById("scenarioContextMount");
    if (!target) return;
    const labels = {
      "finance-agent.html": { title: "财务 Agent · 玩法审批与测算", step: "玩法审批 → 财务门槛测算", next: "market-agent.html?view=scenario", action: "查看市场预计销量" },
      "market-agent.html": { title: "市场 Agent · 预计净销量", step: "玩法方案 → 预计净销量", next: "decision-agent.html", action: "进入两侧准入比较" },
      "decision-agent.html": { title: "决策 Agent · 两侧准入比较", step: "所需销量与预计销量 → 准入比较", next: "budget-allocation.html", action: "进入预算分配" },
      "budget-allocation.html": { title: "预算分配 · 组合择优", step: "销量响应 → 增量利润 → 预算组合", next: "authorization.html", action: "进入经营授权" },
      "budget-a2a.html": { title: "预算分配 · A2A协商", step: "独立提案 → 相互质询与重算 → 联合建议", next: "authorization.html?from=budget", action: "进入经营授权" },
      "ab-test-lab.html": { title: "A/B 实验 Lab · 活动与调价验证", step: "设计 → 授权 → 上线回流 → 效果分析 → 推广决策", next: "authorization.html?kind=experiment", action: "查看实验授权" },
      "authorization.html": { title: "经营授权 · 范围与审批", step: "批准授权范围 → 批准启动方案 → 范围内调配", next: "execution-agent.html", action: "查看实时监控和反馈迭代" },
      "execution-agent.html": { title: "实时监控和反馈迭代", step: "实际销量回流 → 参数重估 → 更新预测", next: "authorization.html", action: "查看经营授权" }
    };
    const label = labels[currentPage()];
    if (!label) return;
    const info = describe();
    const returnLabel = {
      assets: "返回母页资产效率拆解",
      equity: "返回母页资本结构拆解"
    }[new URL(window.location.href).searchParams.get("branch")] || "返回该活动在母页中的位置";
    const note = currentPage() === "ab-test-lab.html"
      ? "随机分组保持稳定，以入组用户的活动贡献利润评价活动或调价效果。"
      : currentPage() === "execution-agent.html"
      ? "每日销量回流用于参数重估，并更新后续销量预测。"
      : currentPage() === "authorization.html"
        ? "范围内预算调配由 Agent 提议；首次启动及范围变更由经营者审批。"
      : ["budget-allocation.html", "budget-a2a.html"].includes(currentPage())
        ? "当前活动替换其所在渠道的玩法，其余渠道沿用原方案；同一渠道只纳入一项。"
        : "本页计算活动贡献口径；活动贡献利润率与公司销售净利率分层展示。";
    target.innerHTML = `<div class="scenario-context">
      <nav class="scenario-path" aria-label="经营计算路径"><a href="${escapeHtml(href("index.html"))}">ROE 总览</a><span aria-hidden="true">›</span><span>活动贡献</span><span aria-hidden="true">›</span><span>${escapeHtml(label.title)}</span></nav>
      <div class="scenario-context-row"><strong>${escapeHtml(["budget-allocation.html", "budget-a2a.html", "authorization.html"].includes(currentPage()) ? "跨渠道活动组合" : info.activityLabel)}</strong><span class="scenario-product">${escapeHtml(info.productLabel)}</span><span class="scenario-step">${escapeHtml(label.step)}</span></div>
      <div class="scenario-context-bottom"><span class="scenario-context-note">${escapeHtml(note)}</span><div class="scenario-context-actions"><a href="${escapeHtml(href("index.html"))}">${escapeHtml(returnLabel)}</a><a href="${escapeHtml(href(label.next))}">${escapeHtml(label.action)} ↗</a></div></div>
    </div>`;
  }

  function refresh() { mount(); refreshLinks(); }

  function set(next = {}) {
    const candidate = { ...context, ...next };
    if ((next.activityId !== undefined && next.activityId !== context.activityId)
      || (next.productKey !== undefined && String(next.productKey) !== context.productKey)) delete candidate.selectedPrice;
    context = validate(candidate);
    updateURL();
    refresh();
    return get();
  }

  window.ScenarioNavigation = { get, set, href, describe, mount, refresh };
  updateURL();
  refresh();
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", refresh, { once: true });
})();
