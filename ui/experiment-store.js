/* Local experimental records are separate from operating budget permissions. */
(function () {
  "use strict";
  const PREFIX = "proya.experiments.v1.";
  const memory = new Map();
  let available = true;
  let sequence = 0;
  let fixture = null;
  const fixtureId = "exp-price-history-202609";
  const copy = value => value == null ? null : JSON.parse(JSON.stringify(value));
  function read(key) {
    try {
      const raw = window.localStorage.getItem(PREFIX + key);
      if (raw) { const value = JSON.parse(raw); memory.set(key, value); return copy(value); }
    } catch (_) { available = false; }
    return copy(memory.get(key));
  }
  function write(key, value) {
    memory.set(key, copy(value));
    try { window.localStorage.setItem(PREFIX + key, JSON.stringify(value)); }
    catch (_) { available = false; }
    return copy(value);
  }
  function load(id) {
    const value = read("record." + id);
    if (value?.fixtureId === fixtureId && value.id === fixtureId) {
      if (!window.ExperimentModel) return null;
      fixture ||= window.ExperimentModel.historical();
      value.records = copy(fixture.records);
      delete value.fixtureId;
    }
    return value && value.id === id && value.design && Array.isArray(value.records) && Array.isArray(value.audit) ? value : null;
  }
  function summary(id) {
    const value = read("record." + id);
    return value?.id === id && value.design ? value : null;
  }
  function list() { const value = read("index"); return Array.isArray(value) ? value : []; }
  function save(value) {
    if (!value?.id || !value.design || !Array.isArray(value.records)) throw new Error("实验记录无效，无法保存。");
    // Immutable built-in observations are rehydrated from the fixture. Keep only
    // decisions and approval metadata in storage; ordinary imports retain rows.
    const stored = copy(value);
    if (value.id === fixtureId && value.source === "deterministic-unit-fixture") {
      delete stored.records; stored.fixtureId = fixtureId;
    }
    write("record." + value.id, stored);
    const entries = list().filter(row => row.id !== value.id);
    entries.unshift({ id: value.id, name: value.design.name, activityId: value.design.activityId,
      channel: value.design.channel, type: value.design.type, status: value.status });
    write("index", entries);
    return copy(value);
  }
  function seed() {
    const historical = fixture ||= window.ExperimentModel.historical();
    if (!load(historical.id)) save(historical);
    return historical.id;
  }
  const labels = { draft: "设计中", pending: "待批准实验范围", authorized: "范围已批准",
    start_pending: "待批准启动", running: "观察中", completed: "已完成", stopped: "已停止新入组" };
  window.ExperimentStore = {
    load, summary, list, save, seed, available: () => available,
    uniqueId: type => "exp-" + type + "-" + Date.now().toString(36) + "-" + (++sequence),
    statusLabel: status => labels[status] || "待核验",
    today: () => {
      const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
      const fields = Object.fromEntries(parts.map(part => [part.type, part.value]));
      return `${fields.year}-${fields.month}-${fields.day}`;
    }
  };
})();
