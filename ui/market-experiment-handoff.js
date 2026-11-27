/* A market candidate becomes a new, unapproved price experiment design. */
(function () {
  "use strict";
  // Capture before ScenarioNavigation normalizes URL context, so invalid input
  // cannot silently fall back to a different activity or product.
  const incomingHref = window.location.href;
  const handoffKeys = ["marketSource", "marketCandidatePrice", "marketReferencePrice"];
  const near = (a, b) => Math.abs(a - b) <= 1e-7 * Math.max(1, Math.abs(a), Math.abs(b));
  function read({ app = window.APP_DATA, href = incomingHref } = {}) {
    const url = new URL(href);
    if (!handoffKeys.some(key => url.searchParams.has(key))) return null;
    const one = key => {
      const values = url.searchParams.getAll(key);
      if (values.length !== 1 || !values[0].trim()) throw new Error("市场候选方案参数缺失或重复，请返回市场响应页重新选择。");
      return values[0].trim();
    };
    if (one("marketSource") !== "market-response") throw new Error("市场候选方案来源无效，请返回市场响应页重新选择。");
    if (url.searchParams.has("experiment")) throw new Error("市场候选价须创建独立实验草稿，请从市场响应页重新进入。");
    const activityId = one("activity"), productKey = one("product");
    const activity = app?.activities?.find(row => row.id === activityId);
    const belongs = activity?.categoryRows?.some(row => String(row.mainCode || row.materialNo || row.unifiedCode || row.key || "") === productKey);
    if (!activity || productKey !== "10015006" || !belongs) throw new Error("市场候选方案的活动与商品不匹配，请返回市场响应页重新选择。");
    const price = key => {
      const raw = one(key), value = Number(raw);
      if (!/^\d+(?:\.\d+)?$/.test(raw) || !Number.isFinite(value) || value <= 0) throw new Error("市场候选方案须提供有效的正数价格。");
      return value;
    };
    const candidatePrice = price("marketCandidatePrice"), referencePrice = price("marketReferencePrice");
    const archivedPrice = Number(activity.calculationRecords?.[0]?.extremeFinalPrice);
    if (!(archivedPrice > 0) || !Number.isFinite(archivedPrice) || !near(referencePrice, archivedPrice)) throw new Error("市场候选方案的原价已过期，请按当前活动价格重新测算。");
    if (candidatePrice < archivedPrice * 0.8 - 1e-7 || candidatePrice > archivedPrice * 1.2 + 1e-7) throw new Error("市场候选价须在当前活动原价的上下 20% 范围内。");
    if (near(candidatePrice, archivedPrice)) throw new Error("候选价与原价相同，无需创建调价实验。");
    return { activityId, productKey, candidatePrice, referencePrice: archivedPrice };
  }
  function createDraft({ model = window.ExperimentModel, app = window.APP_DATA, today, id, href = incomingHref } = {}) {
    const request = read({ app, href });
    if (!request) return null;
    const original = model.createDraft({ activityId: request.activityId, type: "price", today, id });
    if (original.design.productKey !== request.productKey || !near(original.design.variants.A.price, request.referencePrice)) throw new Error("市场候选方案与当前实验活动不一致，请重新测算。");
    const draft = model.updateDraft(original, {
      name: `${original.design.channel}市场候选价验证`,
      hypothesis: `在商品、渠道及玩法成本保持一致的条件下，比较原价 ${request.referencePrice.toFixed(2)} 元与候选价 ${request.candidatePrice.toFixed(2)} 元，检验销量变化能否抵消单位利润变化，并改善每位入组用户的活动贡献利润。`,
      // A lower candidate needs a matching draft floor. This is still an
      // unapproved design boundary and never changes an existing permission.
      priceFloor: Math.min(original.design.priceFloor, request.candidatePrice),
      variants: { B: { price: request.candidatePrice } }
    });
    draft.audit.push({ action: "marketCandidate", at: today, version: draft.version,
      note: `从市场响应接入候选价 ${request.candidatePrice.toFixed(2)} 元；A 组原价 ${request.referencePrice.toFixed(2)} 元，沿用同一活动成本和玩法。` });
    return draft;
  }
  function consume(draft) {
    const target = new URL(window.location.href);
    handoffKeys.forEach(key => target.searchParams.delete(key));
    target.searchParams.set("activity", draft.design.activityId);
    target.searchParams.set("product", draft.design.productKey);
    target.searchParams.set("experiment", draft.id);
    window.history.replaceState(window.history.state, "", target.href);
  }
  window.MarketExperimentHandoff = { read, createDraft, consume };
})();
