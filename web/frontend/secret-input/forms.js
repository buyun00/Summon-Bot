import { MODEL_PRESETS, SVG, esc, renderSecretField } from './fields.js';
import { renderVaultEditor, renderVaultList } from './vault.js';

function renderStandaloneBody(s) {
  const tab = s.tab || 'vault';

  if (tab === 'vault') {
    return s.vaultDraft ? renderVaultEditor(s.vaultDraft) : renderVaultList(s);
  }

  if (tab === 'env') {
    return renderEnvironmentFields(s);
  }

  if (tab === 'hub') {
    return renderHubFields(s);
  }

  if (tab === 'model') {
    return renderModelFields(s);
  }

  const workspaces = (s.workspaces || []).filter(w => w.write !== false);
  const wsId = s.workspaceId || workspaces[0]?.id || '';
  return `
      <form id="secret-modal-form" class="secret-form" autocomplete="off">
        <div class="secret-field">
          <label class="secret-field-label" for="secret-ws-select">工作区</label>
          ${workspaces.length
          ? `<select id="secret-ws-select" name="workspace" class="secret-select">${workspaces.map(w => `<option value="${esc(w.id)}" ${w.id === wsId ? 'selected' : ''}>${esc(w.name || w.path)}</option>`).join('')}</select>`
          : '<p class="secret-field-hint">暂无可写工作区</p>'}
        </div>
        ${renderSecretField({ id: 'secret-file-path', label: '文件', name: 'path', isSecret: false, required: true, defaultValue: s.filePath || '.env', placeholder: '.env' })}
        ${renderSecretField({ id: 'secret-file-key', label: '变量名', name: 'env_name', isSecret: false, required: true })}
        ${renderSecretField({ id: 'secret-file-val', label: '值', name: 'env_value', isSecret: true, required: true })}
        <div id="secret-modal-error" class="secret-error" hidden></div>
      </form>`;
}

function renderEnvironmentFields(s) {
  const existing = s.envKeys || [];
  const existingHtml = existing.length ? `<div class="secret-existing-box">
        <div class="secret-existing-head"><span>已保存</span><span>${existing.length}</span></div>
        <div class="secret-existing-chips">${existing.map(item => `
          <span class="secret-saved-chip">
            <span>${esc(item.name)}</span>
            <button type="button" data-secret-delete-env="${esc(item.name)}" aria-label="删除 ${esc(item.name)}">&times;</button>
          </span>`).join('')}</div>
      </div>` : '';
  const rows = s.kvRows || [{ name: '' }];
  return `
        <form id="secret-modal-form" class="secret-form" autocomplete="off">
          <div class="secret-kv-list" id="secret-kv-list">
            ${rows.map((row, idx) => `
              <div class="secret-kv-row" data-kv-index="${idx}">
                <input type="text" class="secret-input" data-kv-name placeholder="变量名" value="${esc(row.name || '')}"
                  autocomplete="off" spellcheck="false" autocapitalize="off" required>
                <div class="secret-input-wrap secret-kv-val-wrap">
                  <input id="secret-kv-val-${idx}" type="password" class="secret-input is-secret" data-kv-value placeholder="值"
                    autocomplete="off" spellcheck="false" autocapitalize="off" required>
                  <button type="button" class="secret-eye-btn" data-secret-toggle="secret-kv-val-${idx}" aria-label="显示或隐藏">${SVG.eye}</button>
                </div>
                ${rows.length > 1 ? `<button type="button" class="secret-kv-remove" data-kv-remove="${idx}" aria-label="移除">&times;</button>` : '<span></span>'}
              </div>`).join('')}
          </div>
          <button type="button" class="secret-add-row-btn" data-secret-action="add-kv">+ 添加</button>
          <div id="secret-modal-error" class="secret-error" hidden></div>
        </form>
        ${existingHtml}`;
}

function renderHubFields(s) {
  const hubState = window.SummonHub?.state || {};
  const sub = s.hubSub || (hubState.authenticated ? 'password' : 'login');
  return `
        <div class="secret-subtabs">
          <button type="button" class="secret-subtab ${sub === 'login' ? 'active' : ''}" data-secret-hub-sub="login">登录</button>
          <button type="button" class="secret-subtab ${sub === 'register' ? 'active' : ''}" data-secret-hub-sub="register">注册</button>
          ${hubState.authenticated ? `<button type="button" class="secret-subtab ${sub === 'password' ? 'active' : ''}" data-secret-hub-sub="password">改密码</button>` : ''}
        </div>
        <form id="secret-modal-form" class="secret-form" autocomplete="off">
          ${sub === 'password' ? `
            ${renderSecretField({ id: 'secret-hub-cur', label: '当前密码', name: 'currentPassword', isSecret: true, required: true, autocomplete: 'current-password' })}
            ${renderSecretField({ id: 'secret-hub-new', label: '新密码', name: 'newPassword', isSecret: true, required: true, autocomplete: 'new-password' })}
          ` : `
            ${sub === 'register' ? renderSecretField({ id: 'secret-hub-inv', label: '邀请码', name: 'inviteCode', isSecret: false, required: true }) : ''}
            ${renderSecretField({ id: 'secret-hub-user', label: '用户名', name: 'username', isSecret: false, required: true, defaultValue: hubState.user?.username || '', autocomplete: 'username' })}
            ${renderSecretField({ id: 'secret-hub-pass', label: '密码', name: 'password', isSecret: true, required: true, autocomplete: sub === 'register' ? 'new-password' : 'current-password' })}
            ${renderSecretField({ id: 'secret-hub-url', label: '中枢地址', name: 'hubUrl', isSecret: false, required: false, defaultValue: hubState.hubUrl || '', placeholder: 'https://hub.example.com' })}
          `}
          <div id="secret-modal-error" class="secret-error" hidden></div>
        </form>`;
}

function renderModelFields(s) {
  const apiConns = (s.modelConnections || []).filter(c => c.kind === 'api');
  const selectedTarget = s.modelTarget || (apiConns[0]?.id ? `conn:${apiConns[0].id}` : 'preset:deepseek');
  const isPreset = selectedTarget.startsWith('preset:');
  const preset = isPreset ? (MODEL_PRESETS.find(p => p.id === selectedTarget.slice(7)) || MODEL_PRESETS[0]) : null;
  return `
        <form id="secret-modal-form" class="secret-form" autocomplete="off">
          <div class="secret-field">
            <label class="secret-field-label" for="secret-model-target">连接</label>
            <select id="secret-model-target" name="modelTarget" class="secret-select">
              ${apiConns.length ? `<optgroup label="已有连接">${apiConns.map(c => `<option value="conn:${esc(c.id)}" ${selectedTarget === `conn:${c.id}` ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</optgroup>` : ''}
              <optgroup label="新建">${MODEL_PRESETS.map(p => `<option value="preset:${esc(p.id)}" ${selectedTarget === `preset:${p.id}` ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</optgroup>
            </select>
          </div>
          ${isPreset ? `
            ${renderSecretField({ id: 'secret-model-name', label: '名称', name: 'name', isSecret: false, required: true, defaultValue: preset.name })}
            ${renderSecretField({ id: 'secret-model-url', label: 'API 地址', name: 'base_url', isSecret: false, required: true, defaultValue: preset.baseUrl })}
            ${renderSecretField({ id: 'secret-model-id', label: '模型 ID', name: 'model', isSecret: false, required: true, defaultValue: preset.model })}
          ` : ''}
          ${renderSecretField({ id: 'secret-model-key', label: 'API Key', name: 'api_key', isSecret: true, required: true, placeholder: 'sk-...' })}
          <div id="secret-modal-error" class="secret-error" hidden></div>
        </form>`;
}

export { renderStandaloneBody };
