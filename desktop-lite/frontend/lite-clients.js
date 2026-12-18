(() => {
  'use strict';

  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
  ));

  function renderLiteInfo() {
    const content = document.querySelector('#client-release-content');
    if (!content) return;
    const version = window.SummonLite?.version || '';
    const build = window.SummonLite?.buildNumber;
    const label = version ? `v${version}${build ? ` (${build})` : ''}` : '';
    content.innerHTML = `<section class="client-update-card">
      <div>
        <strong>Summon Bot Lite ${esc(label)}</strong>
        <p role="status">轻量化远程桌面端 · 通过云端中枢连接在线工作电脑，本机不运行后台与工作引擎。</p>
      </div>
    </section>`;
  }

  window.SummonClients = Object.freeze({
    open() {
      if (window.SummonOpenSettings) return window.SummonOpenSettings('updates');
      renderLiteInfo();
    },
    mount() { renderLiteInfo(); },
    check() { renderLiteInfo(); },
    install() {},
    getDesktopUpdate: () => null,
  });
})();
