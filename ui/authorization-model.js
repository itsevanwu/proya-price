/* A local approval state machine for a four-week advertising budget.
 * Allocation values are whole-round targets, never newly granted allowances.
 * Approval records describe permission; no action here sends orders to a platform.
 */
(function () {
  "use strict";
  const MODEL = window.BudgetAllocationModel;
  if (!MODEL) throw new Error("经营授权所需的预算模型未加载。");
  const DAY = 86400000;
  const EPSILON = 1e-6;
  const STATUSES = ["draft", "pending", "authorized", "start_pending", "running", "review_required", "stopped", "revoked"];
  const finite = value => typeof value === "number" && Number.isFinite(value);
  const copy = value => JSON.parse(JSON.stringify(value));
  const object = value => value && typeof value === "object" && !Array.isArray(value);

  function dateValue(value, label) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new TypeError(`${label}须为 YYYY-MM-DD 格式的真实日期。`);
    }
    const time = Date.parse(`${value}T00:00:00.000Z`);
    if (!Number.isFinite(time) || value.slice(0, 4) === "0000"
      || new Date(time).toISOString().slice(0, 10) !== value) {
      throw new RangeError(`${label}不是有效日期。`);
    }
    return time;
  }

  function money(value, label, step = false) {
    if (!finite(value) || value < 0 || value > 100000
      || (step && Math.abs(value / 100 - Math.round(value / 100)) > 1e-8)) {
      throw new RangeError(`${label}须为 0 至 100000 元${step ? "之间的 100 元整数倍" : "之间的有限数值"}。`);
    }
    return value;
  }

  function actualSpend(value) {
    if (!finite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) {
      throw new RangeError("本轮累计实际支出须为不超过安全数值范围的非负有限数值。");
    }
    return value;
  }

  function validatePolicy(policy, portfolio) {
    if (!object(policy) || !portfolio || !Array.isArray(portfolio.candidates)) {
      throw new TypeError("授权范围或预算组合无效。");
    }
    const start = dateValue(policy.startDate, "授权开始日期");
    const end = dateValue(policy.endDate, "授权结束日期");
    if (end - start !== 27 * DAY) throw new RangeError("授权期须为包含首尾日期的连续 28 天，与四周预算模型一致。");
    money(policy.maxBudget, "本轮总预算", true);
    money(policy.maxLoss, "累计亏损止损额");
    if (!Array.isArray(policy.channels) || policy.channels.length !== portfolio.candidates.length) {
      throw new TypeError("授权渠道须完整覆盖预算组合中的渠道。");
    }
    const ids = new Set(portfolio.candidates.map(row => row.id));
    const seen = new Set();
    policy.channels.forEach(row => {
      if (!object(row) || !ids.has(row.id) || seen.has(row.id)) throw new TypeError("授权渠道标识缺失、重复或不属于当前组合。");
      seen.add(row.id);
      if (typeof row.enabled !== "boolean") throw new TypeError("渠道授权状态须为布尔值。");
      money(row.maxSpend, "渠道本轮投放上限", true);
      if (!finite(row.priceFloor) || row.priceFloor <= 0) throw new RangeError("授权价格底线须为正数。");
      if (!Number.isSafeInteger(row.maxAdditionalUnits) || row.maxAdditionalUnits < 0) {
        throw new RangeError("新增供货上限须为非负整数。");
      }
    });
    return policy;
  }

  function validatePackage(pkg) {
    if (!object(pkg) || !Number.isSafeInteger(pkg.version) || pkg.version < 1 || !STATUSES.includes(pkg.status)) {
      throw new TypeError("经营授权方案版本或状态无效。");
    }
    validatePolicy(pkg.policy, pkg.portfolio);
    if (!Array.isArray(pkg.audit) || !Array.isArray(pkg.receipts)) throw new TypeError("授权方案缺少操作记录。");
    if (pkg.approval != null) {
      if (!object(pkg.approval) || pkg.approval.version !== pkg.version
        || JSON.stringify(pkg.approval.policy) !== JSON.stringify(pkg.policy)
        || JSON.stringify(pkg.approval.portfolio) !== JSON.stringify(pkg.portfolio)) {
        throw new Error("当前版本的授权范围或经营口径与批准快照不一致，请通过修订生成新版本。");
      }
    }
    if (pkg.feedback != null) {
      if (!object(pkg.feedback) || !finite(pkg.feedback.realizedProfit)) throw new TypeError("回流经营利润须为有限数值。");
      actualSpend(pkg.feedback.totalSpent);
    }
    return pkg;
  }

  function createPackage({ portfolio, allocations, budget, startDate, endDate } = {}) {
    money(budget, "本轮总预算", true);
    const baseline = MODEL.evaluate({ portfolio, allocations });
    if (!baseline.feasible || baseline.spend > budget + EPSILON) {
      throw new RangeError("请先生成满足预算与供货条件的预算方案，再提交经营授权。");
    }
    const policy = {
      startDate, endDate, maxBudget: budget, maxLoss: 1000,
      channels: portfolio.candidates.map(row => ({
        id: row.id, enabled: row.enabled, maxSpend: row.maxAdditionalSpend,
        priceFloor: row.price, maxAdditionalUnits: row.maxAdditionalUnits
      }))
    };
    validatePolicy(policy, portfolio);
    return {
      version: 1, portfolio: copy(portfolio), allocations: copy(allocations || {}),
      policy: copy(policy), status: "draft", approval: null, pending: null,
      receipts: [], audit: [], history: [], baseline: copy(baseline)
    };
  }

  function check(pkg, { allocations = pkg.allocations, prices = {}, today = null, realizedProfit = null } = {}) {
    validatePackage(pkg);
    if (!object(prices)) throw new TypeError("价格须按渠道标识提供。");
    const ids = new Set(pkg.portfolio.candidates.map(row => row.id));
    Object.keys(prices).forEach(id => {
      if (!ids.has(id)) throw new RangeError(`未知价格渠道：${id}`);
      if (!finite(prices[id]) || prices[id] <= 0) throw new RangeError("活动价格须为正的有限数值。");
    });
    if (realizedProfit !== null && !finite(realizedProfit)) throw new TypeError("回流经营利润须为有限数值。");
    const limits = new Map(pkg.policy.channels.map(row => [row.id, row]));
    const portfolio = copy(pkg.portfolio);
    let critical = false;
    portfolio.candidates.forEach(row => {
      const limit = limits.get(row.id);
      if (Object.prototype.hasOwnProperty.call(prices, row.id)) {
        if (prices[row.id] !== row.price) critical = true;
        row.price = prices[row.id];
      }
      row.enabled = true;
      row.maxAdditionalSpend = limit.maxSpend;
      row.maxAdditionalUnits = limit.maxAdditionalUnits;
    });
    const evaluation = MODEL.evaluate({ portfolio, allocations });
    const reasons = [];
    if (evaluation.spend > pkg.policy.maxBudget + EPSILON) reasons.push("本轮累计目标投放超过总预算授权。");
    evaluation.rows.forEach(row => {
      const limit = limits.get(row.id);
      if (!limit.enabled && row.spend > EPSILON) reasons.push(`${row.channel}未获投放授权。`);
      if (row.price < limit.priceFloor - EPSILON) reasons.push(`${row.channel}活动价格低于授权底线。`);
      if (!row.feasible) reasons.push(`${row.channel}：${row.reason}。`);
    });
    if (today !== null) {
      const time = dateValue(today, "当前日期");
      if (time < dateValue(pkg.policy.startDate, "授权开始日期")) reasons.push("尚未进入授权执行期。");
      if (time > dateValue(pkg.policy.endDate, "授权结束日期")) reasons.push("已超过授权执行期。");
    }
    if (realizedProfit !== null && realizedProfit < -pkg.policy.maxLoss - EPSILON) {
      reasons.push("本轮累计新增经营利润亏损超过授权止损额。");
    }
    return { allowed: reasons.length === 0, reasons, critical, evaluation };
  }

  function freeze(value) {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
    return value;
  }

  function ensureState(pkg, states, action) {
    if (!states.includes(pkg.status)) throw new Error(`当前状态不能${action}。`);
  }

  function requireValid(result) {
    if (!result.allowed || result.critical) throw new Error(result.reasons.join("；") || "价格变化须重新提交关键动作审批。");
  }

  function transition(pkg, action, payload = {}, today) {
    validatePackage(pkg);
    dateValue(today, "操作日期");
    if (!object(payload)) throw new TypeError("操作内容无效。");
    const next = copy(pkg);
    let note = "";
    const currentProfit = next.feedback?.realizedProfit ?? null;
    const executionCheck = () => {
      const result = check(next, { today, realizedProfit: currentProfit });
      if (next.feedback && next.feedback.totalSpent > next.policy.maxBudget + EPSILON) {
        result.allowed = false;
        result.reasons.push("本轮累计实际支出超过总预算授权。");
      }
      return result;
    };

    switch (action) {
      case "submit":
        ensureState(next, ["draft", "revoked", "stopped"], "提交授权申请");
        requireValid(check(next));
        next.status = "pending";
        if (next.approval) (next.history ||= []).push(copy(next.approval));
        next.approval = null;
        next.pending = null;
        next.startRequest = null;
        note = "已提交当前版本授权范围与预算方案，等待审批。";
        break;
      case "approve":
        ensureState(next, ["pending"], "批准授权");
        requireValid(check(next));
        next.approval = copy({
          version: next.version, policy: next.policy, baseline: check(next).evaluation,
          allocations: next.allocations, portfolio: next.portfolio
        });
        next.status = "authorized";
        note = "已批准当前版本授权范围；首次启动仍需关键动作审批。";
        break;
      case "requestStart":
        ensureState(next, ["authorized", "stopped"], "申请启动");
        if (!next.approval || next.approval.version !== next.version) throw new Error("当前版本没有有效授权，请先完成授权审批。");
        requireValid(executionCheck());
        next.pending = null;
        next.startRequest = { version: next.version, allocations: copy(next.allocations), date: today };
        next.status = "start_pending";
        note = "已提交首次启动或恢复原方案申请，等待关键动作审批。";
        break;
      case "approveStart":
        ensureState(next, ["start_pending"], "批准启动");
        if (!next.approval || next.approval.version !== next.version) throw new Error("当前版本没有有效授权。");
        if (!next.startRequest || next.startRequest.version !== next.version
          || JSON.stringify(next.startRequest.allocations) !== JSON.stringify(next.allocations)) {
          throw new Error("当前投放方案与提交启动时的方案不一致，请重新申请启动。");
        }
        requireValid(executionCheck());
        next.status = "running";
        note = "启动方案已批准，可在授权范围内调整；本记录不代表平台已执行。";
        break;
      case "adjust": {
        ensureState(next, ["running"], "调整预算");
        const allocations = payload.allocations ?? next.allocations;
        const prices = payload.prices ?? {};
        const result = check(next, { allocations, prices, today, realizedProfit: currentProfit });
        const current = check(next).evaluation;
        if (next.feedback && next.feedback.totalSpent > next.policy.maxBudget + EPSILON) {
          result.allowed = false;
          result.reasons.push("本轮累计实际支出超过总预算授权。");
        }
        if (next.feedback && next.feedback.totalSpent > 0) {
          result.allowed = false;
          result.reasons.push("已发生实际投放，需先核验各渠道已用金额与剩余额度；整轮预算不能直接重分配。");
        }
        if (!result.allowed || result.critical) {
          const reasons = result.reasons.slice();
          if (result.critical) reasons.push("价格变化属于关键动作，须重新审批。");
          next.status = "review_required";
          next.pending = { allocations: copy(allocations), prices: copy(prices), reasons };
          note = "调整方案需复核，保留原已批准方案并暂停新增调整。";
        } else {
          if (result.evaluation.incrementalProfit <= current.incrementalProfit + EPSILON) {
            throw new Error("调整后的预计新增经营利润须高于当前组合。");
          }
          if (next.feedback && result.evaluation.spend < next.feedback.totalSpent - EPSILON) {
            throw new Error("本轮目标投放不能低于已回报的累计实际支出。");
          }
          next.allocations = copy(allocations);
          next.receipts.push({
            id: next.receipts.length + 1, action: "范围内调整", version: next.version, date: today,
            allocations: copy(allocations), previousProfit: current.incrementalProfit,
            incrementalProfit: result.evaluation.incrementalProfit
          });
          next.pending = null;
          note = "预计新增经营利润改善，已记录同价、授权范围内的本轮目标投放调整。";
        }
        break;
      }
      case "recordFeedback": {
        ensureState(next, ["running", "review_required", "stopped"], "记录经营回流");
        if (!finite(payload.realizedProfit)) throw new TypeError("回流经营利润须为有限数值。");
        actualSpend(payload.totalSpent);
        if (next.feedback && payload.totalSpent < next.feedback.totalSpent - EPSILON) {
          throw new RangeError("本轮累计实际支出不能倒减。");
        }
        next.feedback = { realizedProfit: payload.realizedProfit, totalSpent: payload.totalSpent };
        const result = check(next, { today, realizedProfit: payload.realizedProfit });
        const overBudget = payload.totalSpent > next.policy.maxBudget + EPSILON;
        if (overBudget || !result.allowed) {
          next.status = "stopped";
          next.pending = null;
          next.startRequest = null;
          note = ["已停止新增动作", overBudget ? "本轮累计实际支出超过总预算授权。" : "", ...result.reasons].filter(Boolean).join("；");
        } else {
          note = next.status === "running"
            ? "已记录本轮累计实际支出与新增经营利润，授权边界内继续。"
            : "已记录暂停期间的累计实际支出与新增经营利润，保持暂停状态，未恢复新增动作。";
        }
        break;
      }
      case "stop":
        ensureState(next, ["running", "review_required", "start_pending"], "停止新增动作");
        next.status = "stopped";
        next.pending = null;
        next.startRequest = null;
        note = "已停止新增动作，原授权记录保留；恢复原方案须重新申请启动。";
        break;
      case "revoke":
        ensureState(next, ["authorized", "start_pending", "running", "review_required", "stopped"], "撤销授权");
        if (!next.approval) throw new Error("当前方案没有可撤销的授权。");
        next.status = "revoked";
        next.pending = null;
        next.startRequest = null;
        note = "当前授权已撤销，须重新提交并获批后才能启动。";
        break;
      case "reject":
        ensureState(next, ["pending", "start_pending", "review_required"], "驳回申请");
        next.status = { pending: "draft", start_pending: "authorized", review_required: "stopped" }[next.status];
        next.pending = null;
        next.startRequest = null;
        note = "申请已驳回，未应用待审调整。";
        break;
      case "revise":
        validatePolicy(payload.policy, next.portfolio);
        if (next.approval) (next.history ||= []).push(copy(next.approval));
        next.version += 1;
        next.policy = copy(payload.policy);
        next.status = "draft";
        next.approval = null;
        next.pending = null;
        next.startRequest = null;
        note = "授权范围已修订为新版本草案，旧版批准不适用于新版本。";
        break;
      default:
        throw new RangeError(`未知授权动作：${action}`);
    }
    next.audit.push({ id: next.audit.length + 1, action, version: next.version, date: today, note });
    if (next.approval) freeze(next.approval);
    if (next.history) freeze(next.history);
    return next;
  }

  window.AuthorizationModel = { createPackage, check, transition };
})();
