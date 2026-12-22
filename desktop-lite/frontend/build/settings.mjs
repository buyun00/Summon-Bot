import { replaceExactOnce } from './transform.mjs';

const remoteConnectionAndWorkspaceSettingsSource = [
  '  const isDesktop = Boolean(window.SummonDesktop?.openConnectionSettings);',
  "  const localInstance = document.documentElement.dataset.localInstance === 'true' || location.hostname === '127.0.0.1' || location.hostname === 'localhost';",
  '  const workspaces = state.workspaces || [];',
  "  const hubSection = window.SummonHub?.renderHubSettingsSection?.() || '';",
  '  return `${renderSettingsNodeSelector()}${hubSection}<div class="settings-section">',
  '      <h3 class="settings-group-label">实例</h3>',
  '      <div class="settings-card">',
  '        <div class="settings-row">',
  '          <div class="settings-row-copy">',
  "            <strong>${isDesktop ? (localInstance ? '本机正式实例' : '远程实例') : '当前服务入口'}</strong>",
  "            <small><i class=\"settings-status-dot ${connected ? 'is-ok' : 'is-warn'}\" aria-hidden=\"true\"></i>${esc(location.origin)} · ${connected ? '实时连接正常' : '连接中断'}</small>",
  '          </div>',
  '          <div class="settings-row-actions">',
  '            <button type="button" class="secondary-button small-button" data-action="refresh">重新连接</button>',
  '          </div>',
  '        </div>',
  '      </div>',
  '    </div>',
  '    <div class="settings-section">',
  '      <div class="settings-group-head">',
  '        <h3 class="settings-group-label">凭据保险箱</h3>',
  '      </div>',
  '      <div class="settings-card">',
  '        <div class="settings-row">',
  '          <div class="settings-row-copy">',
  '            <strong>凭据保险箱与隐私输入</strong>',
  '            <small>集中保存账号、密码、链接、Token 与环境变量（本机可看，AI 仅见替代符）</small>',
  '          </div>',
  '          <div class="settings-row-actions">',
  '            <button type="button" class="secondary-button small-button" data-action="open-secret-input" data-secret-tab="vault">${icon(\'shield\', 14)} 打开</button>',
  '          </div>',
  '        </div>',
  '      </div>',
  '    </div>',
  '    <div class="settings-section">',
  '      <div class="settings-group-head">',
  '        <h3 class="settings-group-label">执行目录（Workspace）</h3>',
  '        <button type="button" class="secondary-button small-button" data-action="edit-workspace">${icon(\'plus\', 14)}登记目录</button>',
  '      </div>',
  '      <div class="settings-card">',
  '        ${workspaces.length ? workspaces.map(item => `<div class="settings-row">',
  '          <div class="settings-row-copy">',
  "            <strong>${esc(item.name)} <span class=\"settings-pill\">${item.write ? '可写' : '只读'}</span></strong>",
  '            <small>${esc(item.path)}</small>',
  '          </div>',
  '          ${item.revision != null ? `<button type="button" class="secondary-button small-button" data-action="edit-workspace" data-id="${esc(item.id)}">编辑</button>` : \'\'}',
  '        </div>`).join(\'\') : \'<div class="settings-row"><div class="settings-row-copy"><strong>未登记执行目录</strong><small>登记本机项目目录后，群聊和执行引擎才能读写对应代码库</small></div></div>\'}',
  '      </div>',
  '    </div>`;',
].join('\n');

const remoteConnectionAndWorkspaceSettingsLite = [
  '  const activeNode = window.SummonHub?.activeNode?.() || null;',
  "  const activeNodeName = activeNode ? (activeNode.name || activeNode.hostname || '远程工作电脑') : '未选择远程工作电脑';",
  '  const workspaces = state.workspaces || [];',
  "  const hubSection = window.SummonHub?.renderHubSettingsSection?.() || '';",
  '  return `${renderSettingsNodeSelector()}${hubSection}<div class="settings-section">',
  '      <h3 class="settings-group-label">当前会话目标</h3>',
  '      <div class="settings-card">',
  '        <div class="settings-row">',
  '          <div class="settings-row-copy">',
  '            <strong>${esc(activeNodeName)}</strong>',
  '            <small><i class="settings-status-dot ${connected ? \'is-ok\' : \'is-warn\'}" aria-hidden="true"></i>${activeNode ? (activeNode.online ? (connected ? \'远端工作电脑实时连接正常\' : \'正在同步远端工作电脑会话\') : \'远端工作电脑离线，正在等待恢复连接\') : \'等待绑定在线工作电脑\'}</small>',
  '          </div>',
  '          <div class="settings-row-actions">',
  '            <button type="button" class="secondary-button small-button" data-action="refresh">重新同步</button>',
  '          </div>',
  '        </div>',
  '      </div>',
  '    </div>',
  '    <div class="settings-section">',
  '      <div class="settings-group-head">',
  '        <h3 class="settings-group-label">远端凭据保险箱</h3>',
  '      </div>',
  '      <div class="settings-card">',
  '        <div class="settings-row">',
  '          <div class="settings-row-copy">',
  '            <strong>远端工作电脑凭据保险箱与隐私输入</strong>',
  '            <small>加密保存在当前连接的远端工作电脑上，AI 仅见替代符</small>',
  '          </div>',
  '          <div class="settings-row-actions">',
  '            <button type="button" class="secondary-button small-button" data-action="open-secret-input" data-secret-tab="vault" ${!ui.protocolReady ? \'disabled\' : \'\'}>${icon(\'shield\', 14)} 打开</button>',
  '          </div>',
  '        </div>',
  '      </div>',
  '    </div>',
  '    <div class="settings-section">',
  '      <div class="settings-group-head">',
  '        <h3 class="settings-group-label">远端工作电脑执行目录（Workspace）</h3>',
  '        <button type="button" class="secondary-button small-button" data-action="edit-workspace" ${!ui.protocolReady ? \'disabled\' : \'\'}>${icon(\'plus\', 14)}登记远端目录</button>',
  '      </div>',
  '      <div class="settings-card">',
  '        ${workspaces.length ? workspaces.map(item => `<div class="settings-row">',
  '          <div class="settings-row-copy">',
  "            <strong>${esc(item.name)} <span class=\"settings-pill\">${item.write ? '可写' : '只读'}</span></strong>",
  '            <small>${esc(item.path)}</small>',
  '          </div>',
  '          ${item.revision != null ? `<button type="button" class="secondary-button small-button" data-action="edit-workspace" data-id="${esc(item.id)}">编辑</button>` : \'\'}',
  '        </div>`).join(\'\') : \'<div class="settings-row"><div class="settings-row-copy"><strong>远端工作电脑未登记执行目录</strong><small>此处路径均属于当前连接的远端工作电脑文件系统</small></div></div>\'}',
  '      </div>',
  '    </div>`;',
].join('\n');

// Remote-only settings panels (no local loopback label, no local onboarding preview, no full-version update guidance).
export function renderSettings(code, label) {
  let out = code;
  out = replaceExactOnce(
    out,
    label,
    'settings-node-selector-with-pinned-offline-node',
    [
      'function renderSettingsNodeSelector() {',
      '  const hub = window.SummonHub;',
      '  const online = hub?.onlineNodes?.() || [];',
      "  if (online.length <= 1) return '';",
      '  return `<div class="hub-node-selector-bar"><span>当前配置的电脑：</span><select data-hub-select="active-node" aria-label="切换配置的电脑">${online.map(n => `<option value="${esc(n.id)}" ${n.id === hub.state.activeNodeId ? \'selected\' : \'\'}>${esc(n.name)}${n.isLocal ? \'（本机）\' : \'\'}</option>`).join(\'\')}</select></div>`;',
      '}',
    ].join('\n'),
    [
      'function renderSettingsNodeSelector() {',
      '  const hub = window.SummonHub;',
      '  const online = hub?.onlineNodes?.() || [];',
      '  const pinned = hub?.activeNode?.() || null;',
      '  const list = pinned && !pinned.online && online.length >= 1 ? [pinned, ...online] : online;',
      "  if (list.length <= 1) return '';",
      '  return `<div class="hub-node-selector-bar"><span>当前配置的远程工作电脑：</span><select data-hub-select="active-node" aria-label="切换配置的远程工作电脑">${list.map(n => `<option value="${esc(n.id)}" ${n.id === hub.state.activeNodeId ? \'selected\' : \'\'} ${!n.online ? \'disabled\' : \'\'}>${esc(n.name)}${!n.online ? \'（离线 · 等待恢复）\' : \'\'}</option>`).join(\'\')}</select></div>`;',
      '}',
    ].join('\n'),
  );
  out = replaceExactOnce(
    out,
    label,
    'account-host-label',
    '  const hostLabel = location.host || location.origin;',
    "  const hostLabel = 'Summon Bot Lite';",
  );
  out = replaceExactOnce(
    out,
    label,
    'remote-connection-and-workspace-settings',
    remoteConnectionAndWorkspaceSettingsSource,
    remoteConnectionAndWorkspaceSettingsLite,
  );
  out = replaceExactOnce(
    out,
    label,
    'lite-update-settings-panel',
    '    <h3 class="settings-group-label">客户端下载与更新</h3>',
    '    <h3 class="settings-group-label">本机 Summon Bot Lite</h3>',
  );
  out = replaceExactOnce(out, label, 'lite-diagnostics',
    `    <h3 class="settings-group-label">网页界面与诊断</h3>
    <div class="settings-card">
      <div class="settings-row">
        <div class="settings-row-copy">
          <strong>网页界面</strong>
          <small>版本 \${esc(UI_BUILD)} · 服务端更新后重新加载生效</small>
        </div>
        <button type="button" class="secondary-button small-button" data-action="update-app">重新加载</button>
      </div>`,
    `    <h3 class="settings-group-label">诊断</h3>
    <div class="settings-card">`);
  out = replaceExactOnce(
    out,
    label,
    'omit-local-onboarding-preview-in-general-tab',
    [
      '      renderAccountSettings(connected),',
      '      renderHostProfileSettings(),',
      '      renderDisplaySettings(),',
      '      renderOnboardingSettings(),',
    ].join('\n'),
    [
      '      renderAccountSettings(connected),',
      '      renderHostProfileSettings(),',
      '      renderDisplaySettings(),',
    ].join('\n'),
  );
  return out;
}

// Document title branding in app/render.js.
export function brandTitle(code, label) {
  return replaceExactOnce(
    code,
    label,
    'lite-document-title',
    "  const next = hasConfirm ? '[待你确认] Summon Bot' : hasReply ? '[等你回复] Summon Bot' : 'Summon Bot';",
    "  const next = hasConfirm ? '[待你确认] Summon Bot Lite' : hasReply ? '[等你回复] Summon Bot Lite' : 'Summon Bot Lite';",
  );
}

// CSP script-src-attr 'none' compliance & remove loopback origin fabrication in webhooks.js.
export function adaptWebhooks(code, label) {
  let out = code;
  out = replaceExactOnce(
    out,
    label,
    'webhooks-preferred-url-no-loopback-origin',
    [
      '  function preferredUrl(item) {',
      '    if (item?.hub_url) return item.hub_url;',
      '    if (item?.short_path) return `${location.origin}${item.short_path}`;',
      '    if (item?.ingest_path) return `${location.origin}${item.ingest_path}`;',
      "    return '';",
      '  }',
    ].join('\n'),
    [
      '  function preferredUrl(item) {',
      '    if (item?.hub_url) return item.hub_url;',
      '    if (item?.short_path) return item.short_path;',
      '    if (item?.ingest_path) return item.ingest_path;',
      "    return '';",
      '  }',
    ].join('\n'),
  );
  out = replaceExactOnce(
    out,
    label,
    'webhooks-open-token-csp-autoselect',
    [
      '  function openToken(openModal, res, title) {',
      '    const hook = res?.webhook || {};',
      "    const primaryUrl = res?.hub_url || preferredUrl(hook) || `${location.origin}${res?.ingest_path || ''}`;",
      "    const localUrl = res?.ingest_path ? `${location.origin}${res.ingest_path}` : '';",
      '    const curlExample = res?.curl_example || `curl -X POST "${primaryUrl}" -H "Content-Type: application/json" -H "X-Webhook-Token: ${res.token}" -H "X-Idempotency-Key: evt-001" -d \'{"title":"测试通知","body":"已接入 Summon Bot"}\'`;',
      "    const urlLabel = res?.hub_url ? '公网中枢短链（推荐 · 离线自动补推）' : '入站短链地址（绑定云端中枢后自动获得公网短链）';",
      "    openModal(title, hook.name || '', `",
      '      <div class="webhook-created-box">',
      '        <label class="form-field"><span>${urlLabel}</span><input type="text" readonly value="${esc(primaryUrl)}" onclick="this.select()"></label>',
      '        <label class="form-field"><span>独立 Token（支持 X-Webhook-Token / Bearer / ?token=）</span><input type="text" readonly value="${esc(res.token)}" onclick="this.select()"></label>',
      '        <label class="form-field"><span>调用示例（兼容 JSON 与纯文本）</span><textarea rows="4" readonly onclick="this.select()">${esc(curlExample)}</textarea></label>',
      '        ${res?.hub_url && localUrl ? `<label class="form-field"><span>本机直连地址（可选）</span><input type="text" readonly value="${esc(localUrl)}" onclick="this.select()"></label>` : \'\'}',
      "      </div>`, async () => {}, '我已保存');",
      '  }',
    ].join('\n'),
    [
      '  function openToken(openModal, res, title) {',
      '    const hook = res?.webhook || {};',
      "    const primaryUrl = res?.hub_url || preferredUrl(hook) || res?.ingest_path || '';",
      '    const curlExample = res?.hub_url && res?.curl_example ? res.curl_example : `curl -X POST "${primaryUrl}" -H "Content-Type: application/json" -H "X-Webhook-Token: ${res.token}" -H "X-Idempotency-Key: evt-001" -d \'{"title":"测试通知","body":"已接入 Summon Bot"}\'`;',
      "    const urlLabel = res?.hub_url ? '公网中枢短链（推荐 · 离线自动补推）' : '远端节点入站路径（远端电脑绑定云端中枢后自动获得公网短链）';",
      "    openModal(title, hook.name || '', `",
      '      <div class="webhook-created-box">',
      '        <label class="form-field"><span>${urlLabel}</span><input type="text" readonly value="${esc(primaryUrl)}" data-lite-autoselect="1"></label>',
      '        <label class="form-field"><span>独立 Token（支持 X-Webhook-Token / Bearer / ?token=）</span><input type="text" readonly value="${esc(res.token)}" data-lite-autoselect="1"></label>',
      '        <label class="form-field"><span>调用示例（兼容 JSON 与纯文本）</span><textarea rows="4" readonly data-lite-autoselect="1">${esc(curlExample)}</textarea></label>',
      "      </div>`, async () => {}, '我已保存');",
      '  }',
    ].join('\n'),
  );
  out = replaceExactOnce(
    out,
    label,
    'webhooks-copy-url-no-loopback-origin',
    "    const fullUrl = url || (path ? `${location.origin}${path}` : '');",
    "    const fullUrl = url || path || '';",
  );
  return out;
}
