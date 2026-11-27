/* Browser-local planning records; no platform permissions or execution calls. */
(function () {
  "use strict";
  const PREFIX = "proya.operating-authority.v1.";
  const memory = new Map();
  let available = true;
  const clone = value => value == null ? null : JSON.parse(JSON.stringify(value));

  function read(key) {
    try {
      const raw = window.localStorage.getItem(PREFIX + key);
      if (raw) {
        const value = JSON.parse(raw);
        memory.set(key, value);
        return clone(value);
      }
    } catch (_) { available = false; }
    return clone(memory.get(key));
  }

  function write(key, value) {
    memory.set(key, clone(value));
    try { window.localStorage.setItem(PREFIX + key, JSON.stringify(value)); }
    catch (_) { available = false; }
    return clone(value);
  }

  function load(activityId) {
    const value = read("package." + activityId);
    if (!value || value.portfolio?.activityId !== activityId || !Number.isInteger(value.version)
      || !Array.isArray(value.audit) || !value.policy || !value.allocations) return null;
    return value;
  }

  function draft(activityId) {
    const value = read("draft." + activityId);
    return value?.portfolio?.activityId === activityId && value.allocations
      && Number.isFinite(value.budget) ? value : null;
  }

  const labels = {
    draft: "待提交授权", pending: "待批准授权范围", authorized: "范围已授权 · 待启动审批",
    start_pending: "待批准启动方案", running: "启动方案已批准",
    review_required: "新增动作待复核", stopped: "已暂停新增动作", revoked: "授权已撤销"
  };
  window.AuthorizationStore = {
    load, draft,
    save: value => write("package." + value.portfolio.activityId, value),
    saveDraft: value => write("draft." + value.portfolio.activityId, value),
    available: () => available,
    statusLabel: status => labels[status] || "待核验授权状态",
    today: () => new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit"
    }).format(new Date())
  };
})();
