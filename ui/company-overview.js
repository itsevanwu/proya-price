/* Company return -> contribution totals -> one activity -> finance and market. */
(function () {
  "use strict";
  const APP = window.APP_DATA;
  const NAV = window.ScenarioNavigation;
  const factors = Array.from(document.querySelectorAll("[data-roe-factor]"));
  const factorPanels = Array.from(document.querySelectorAll(".roe-expansion"));
  const sumButton = document.querySelector("[data-expand-contributions]");
  const scope = document.getElementById("contribution-scope");
  const activityList = document.getElementById("overviewActivityList");
  const activities = APP?.activities || [];
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  const initialParams = new URLSearchParams(window.location.search);
  let expandedFactor = "profit";

  function remember(key, value) {
    const url = new URL(window.location.href);
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
    if (key === "branch" && ["#activity-contribution", "#roe-panel-profit", "#roe-panel-assets", "#roe-panel-equity"].includes(url.hash)) {
      const target = value === "profit" ? "activity-contribution" : "roe-panel-" + value;
      url.hash = target;
      if (url.searchParams.has("focus")) url.searchParams.set("focus", target);
    }
    window.history.replaceState(null, "", url.href);
    if (NAV) NAV.set(NAV.get());
  }

  function showFactor(factor, persist = true) {
    expandedFactor = ["assets", "equity"].includes(factor) ? factor : "profit";
    factors.forEach(button => {
      const selected = button.dataset.roeFactor === expandedFactor;
      button.setAttribute("aria-expanded", String(selected));
      button.classList.toggle("is-active", selected);
    });
    factorPanels.forEach(panel => {
      panel.hidden = panel.id !== "roe-panel-" + expandedFactor;
    });
    if (persist) remember("branch", expandedFactor);
  }

  function showScope(expanded, persist = true) {
    scope.hidden = !expanded;
    sumButton.setAttribute("aria-expanded", String(expanded));
    if (persist) remember("scope", expanded ? null : "closed");
  }

  function renderActivity(activityId) {
    const activity = activities.find(row => row.id === activityId) || activities[0];
    if (!activity) return;
    const product = activity.categoryRows?.[0];
    if (NAV) NAV.set({ activityId: activity.id, productKey: String(product?.mainCode || product?.materialNo || product?.unifiedCode || "") });
    document.getElementById("selectedActivityLabel").textContent = activity.title || activity.id;
    document.getElementById("overviewActivityMeta").textContent = [activity.channel, product?.product, "同方案销量比较窗口：4 周"].filter(Boolean).join(" · ");
    activityList.innerHTML = activities.map(row => `<button class="chain-activity-option" type="button" data-overview-activity="${escapeHtml(row.id)}" aria-pressed="${row.id === activity.id}"><strong>${escapeHtml(row.title || row.id)}</strong><small>${escapeHtml(row.channel || "")}</small></button>`).join("");
    const included = (activity.playRows || []).filter(play => play.joined === "是");
    const types = [...new Set(included.map(play => play.playType).filter(Boolean))];
    document.getElementById("overviewPlayNames").innerHTML = types.length ? types.map(type => `<span>${escapeHtml(type)}</span>`).join("") : "<span>常规销售</span>";
  }

  factors.forEach(button => button.addEventListener("click", () => {
    showFactor(button.dataset.roeFactor);
  }));
  sumButton.addEventListener("click", () => showScope(scope.hidden));
  activityList.addEventListener("click", event => {
    const option = event.target.closest("[data-overview-activity]");
    if (!option) return;
    renderActivity(option.dataset.overviewActivity);
    document.getElementById("overviewActivityPicker").open = false;
  });
  showFactor(initialParams.get("branch"), false);
  showScope(initialParams.get("scope") !== "closed", false);
  renderActivity(NAV?.get().activityId || initialParams.get("activity"));
})();
