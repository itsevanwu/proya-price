(function () {
  const items = [
    { key: 'home', label: 'ROE 总览', href: 'index.html' },
    { key: 'data', label: '数据', href: 'data.html' },
    { key: 'finance', label: '财务 Agent', href: 'finance-agent.html' },
    { key: 'market', label: '市场 Agent', href: 'market-agent.html' },
    { key: 'decision', label: '决策 Agent', href: 'decision-agent.html' },
    { key: 'budget', label: '预算分配', href: 'budget-allocation.html' },
    { key: 'lab', label: 'A/B 实验 Lab', href: 'ab-test-lab.html' },
    { key: 'authorization', label: '经营授权', href: 'authorization.html' },
    { key: 'execution', label: '实时监控和反馈迭代', href: 'execution-agent.html' },
  ];

  function renderNavigation() {
    const mount = document.getElementById('portalNavMount');
    if (!mount) return;

    const page = document.body.dataset.page ||
      (document.body.classList.contains('finance-page') ? 'finance' : 'home');
    const links = items.map(item => `
      <a class="portal-nav-link" href="${item.href}"${item.key === page ? ' aria-current="page"' : ''}>${item.label}</a>`).join('');

    mount.innerHTML = `
      <nav class="portal-nav" aria-label="经营利润多智能体实时系统主菜单">
        <a class="portal-brand" href="index.html" aria-label="PROYA 珀莱雅经营利润多智能体实时系统首页">
          <span class="portal-brand-logo"><span class="proya">PROYA</span><span class="sub">珀莱雅</span></span>
          <span class="portal-brand-title">经营利润多智能体实时系统</span>
        </a>
        <div class="portal-nav-list">${links}</div>
      </nav>`;
    window.ScenarioNavigation?.refresh();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', renderNavigation, { once: true });
  } else {
    renderNavigation();
  }
})();
