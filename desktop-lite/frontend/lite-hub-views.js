import { hub } from './lite-transport.js';
import { onlineNodes, offlineNodes, activeNode, nodeLabel } from './lite-nodes.js';

export const escapeHubText = value => String(value ?? '').replace(/[&<>"']/g, c => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

export function renderNodeFilterBar() {
  if (!hub.authenticated) return '';
  const online = onlineNodes();
  const offline = offlineNodes();
  const total = hub.nodes.length;

  // Single online machine: direct reach with zero extra strip clutter.
  if (total <= 1 && !offline.length) return '';

  const pills = [];
  if (online.length > 1) {
    pills.push(`<button type="button" class="hub-node-pill ${hub.filterNodeId === 'all' ? 'active' : ''}" data-hub-action="filter-node" data-node-id="all" title="合并浏览全部在线工作电脑的群聊">全部 <span class="hub-pill-count">${online.length}</span></button>`);
  }

  for (const n of hub.nodes) {
    const isCurrent = n.id === hub.activeNodeId;
    if (isCurrent) {
      const selected = hub.filterNodeId !== 'all';
      pills.push(`<button type="button" class="hub-node-pill ${selected ? 'active' : ''} ${!n.online ? 'is-offline is-current-offline' : ''}" data-hub-action="filter-node" data-node-id="${escapeHubText(n.id)}" title="${escapeHubText(n.online ? `当前工作电脑：${n.hostname || n.name}` : `当前工作电脑「${n.name}」离线，正在等待恢复连接`)}"><i class="hub-dot ${n.online ? 'is-online' : 'is-offline'}"></i><span>${escapeHubText(n.name)}</span>${!n.online ? '<em>离线 · 等待恢复</em>' : ''}</button>`);
    } else if (n.online) {
      pills.push(`<button type="button" class="hub-node-pill" data-hub-action="switch-node" data-node-id="${escapeHubText(n.id)}" title="切换到工作电脑「${escapeHubText(n.name)}」"><i class="hub-dot is-online"></i><span>${escapeHubText(n.name)}</span></button>`);
    } else {
      pills.push(`<button type="button" class="hub-node-pill is-offline" data-action="open-settings" data-tab="connection" title="离线电脑 · 点击可在连接设置中管理"><i class="hub-dot is-offline"></i><span>${escapeHubText(n.name)}</span><em>离线</em></button>`);
    }
  }
  return `<div class="hub-node-strip" role="tablist" aria-label="工作电脑节点">${pills.join('')}</div>`;
}

export function renderNoOnlineNodesEmpty() {
  const current = activeNode();
  const otherOnline = onlineNodes().filter(n => n.id !== hub.activeNodeId);
  const offline = offlineNodes();

  if (current && !current.online) {
    return `<div class="hub-empty-online">
        <div class="hub-empty-card">
          <h2>正在等待「${escapeHubText(nodeLabel(current.id))}」恢复在线</h2>
          <p>当前选定的工作电脑处于离线状态，Lite 不会自动改投到其他电脑。该工作电脑恢复运行并连上中枢后，这里会自动接续会话。</p>
          ${otherOnline.length ? `<div class="hub-empty-switch-list">${otherOnline.map(n => `<button type="button" class="primary-button small-button" data-hub-action="switch-node" data-node-id="${escapeHubText(n.id)}">切换到「${escapeHubText(n.name)}」</button>`).join('')}</div>` : ''}
          <div class="hub-empty-actions">
            <button type="button" class="secondary-button" data-hub-action="refresh-nodes">重新检查</button>
            <button type="button" class="secondary-button" data-action="open-settings" data-tab="connection">连接设置</button>
            <button type="button" class="secondary-button" data-action="open-settings" data-tab="updates">更新本机 Lite</button>
          </div>
        </div>
      </div>`;
  }

  return `<div class="hub-empty-online">
      <div class="hub-empty-card">
        <h2>${offline.length ? '已绑定的工作电脑当前离线' : '当前账号暂无已绑定工作电脑'}</h2>
        <p>${offline.length
        ? `已绑定 ${offline.length} 台工作电脑，目前均处于离线状态。待工作电脑上线后会自动连接。`
        : '请在你的远端工作电脑上登录同一 Summon Bot 账号，上线后即可在此直接连接。'}</p>
        ${offline.length ? `<div class="hub-empty-nodes">${offline.map(n => `<span class="hub-node-pill is-offline"><i class="hub-dot is-offline"></i>${escapeHubText(n.name)} · 离线</span>`).join('')}</div>` : ''}
        <div class="hub-empty-actions">
          <button type="button" class="primary-button" data-hub-action="refresh-nodes">重新检查</button>
          <button type="button" class="secondary-button" data-action="open-settings" data-tab="connection">账号与连接设置</button>
          <button type="button" class="secondary-button" data-action="open-settings" data-tab="updates">更新本机 Lite</button>
        </div>
      </div>
    </div>`;
}

export function renderHubSettingsSection() {
  const online = onlineNodes();
  const isAdmin = hub.user?.role === 'admin';
  const accountCard = hub.authenticated && hub.user
    ? `<div class="settings-section">
          <h3 class="settings-group-label">中枢账号与远程互联</h3>
          <div class="settings-card">
            <div class="settings-row">
              <div class="settings-row-copy">
                <strong>${escapeHubText(hub.user.displayName || hub.user.username)} <span class="settings-pill">${hub.user.role === 'admin' ? '管理员' : '成员'}</span></strong>
                <small><i class="settings-status-dot ${hub.sseConnected ? 'is-ok' : 'is-warn'}" aria-hidden="true"></i>@${escapeHubText(hub.user.username)} · ${hub.sseConnected ? '云端中枢实时流已连接' : '正在重连云端中枢'}</small>
              </div>
              <div class="settings-row-actions">
                <button type="button" class="secondary-button small-button" data-hub-action="refresh-nodes">刷新节点</button>
                <button type="button" class="secondary-button small-button" data-hub-action="logout">退出账号</button>
              </div>
            </div>
          </div>
        </div>`
    : `<div class="settings-section">
          <h3 class="settings-group-label">中枢账号</h3>
          <div class="settings-card">
            <div class="settings-row">
              <div class="settings-row-copy">
                <strong>尚未登录云端中枢</strong>
                <small>登录账号后即可连接你名下的远程工作电脑</small>
              </div>
              <div class="settings-row-actions">
                <button type="button" class="primary-button small-button" data-hub-action="open-login">登录 / 注册</button>
              </div>
            </div>
          </div>
        </div>`;

  const nodesCard = `<div class="settings-section">
      <div class="settings-group-head">
        <h3 class="settings-group-label">远程工作电脑节点（${online.length} 台在线 / 共 ${hub.nodes.length} 台）</h3>
      </div>
      <div class="settings-card">
        ${hub.nodes.length ? hub.nodes.map(n => `<div class="settings-row">
          <div class="settings-row-copy">
            <strong><i class="hub-dot ${n.online ? 'is-online' : 'is-offline'}"></i> ${escapeHubText(n.name)}${n.id === hub.activeNodeId ? ` <span class="settings-pill">${n.online ? '当前连接' : '当前目标 · 等待恢复'}</span>` : ''}</strong>
            <small>${n.online ? '在线' : '离线'}${n.hostname ? ' · ' + escapeHubText(n.hostname) : ''}${n.platform && n.platform !== 'unknown' ? ' · ' + escapeHubText(n.platform) : ''}</small>
          </div>
          <div class="settings-row-actions">
            ${n.online && n.id !== hub.activeNodeId ? `<button type="button" class="secondary-button small-button" data-hub-action="switch-node" data-node-id="${escapeHubText(n.id)}">切换到此电脑</button>` : ''}
            <button type="button" class="text-button" data-hub-action="rename-node" data-node-id="${escapeHubText(n.id)}">改名</button>
            ${hub.authenticated ? `<button type="button" class="text-button danger-text" data-hub-action="delete-node" data-node-id="${escapeHubText(n.id)}">解绑</button>` : ''}
          </div>
        </div>`).join('') : '<div class="settings-row"><div class="settings-row-copy"><strong>暂无已绑定的远程工作电脑</strong></div></div>'}
      </div>
    </div>`;

  const invitesCard = isAdmin ? `<div class="settings-section">
      <div class="settings-group-head">
        <h3 class="settings-group-label">试用邀请码（管理员）</h3>
        <button type="button" class="primary-button small-button" data-hub-action="create-invite">生成邀请码</button>
      </div>
      <div class="settings-card">
        ${hub.invites.length ? hub.invites.slice(0, 15).map(inv => {
        const exhausted = inv.revoked || inv.used_count >= inv.max_uses;
        return `<div class="settings-row">
            <div class="settings-row-copy">
              <strong><code>${escapeHubText(inv.code)}</code> <span class="settings-pill">${inv.used_count}/${inv.max_uses}</span>${exhausted ? ' <span class="settings-pill">已失效</span>' : ''}</strong>
              <small>${escapeHubText(inv.note || '普通试用邀请码')}</small>
            </div>
            <div class="settings-row-actions">
              ${!exhausted ? `<button type="button" class="secondary-button small-button" data-hub-action="copy-invite" data-code="${escapeHubText(inv.code)}">复制</button>` : ''}
              ${!inv.revoked ? `<button type="button" class="text-button danger-text" data-hub-action="revoke-invite" data-code="${escapeHubText(inv.code)}">作废</button>` : ''}
            </div>
          </div>`;
      }).join('') : '<div class="settings-row"><div class="settings-row-copy"><strong>点击右上角「生成邀请码」即可分发给试用用户</strong></div></div>'}
      </div>
    </div>` : '';

  return accountCard + nodesCard + invitesCard;
}
