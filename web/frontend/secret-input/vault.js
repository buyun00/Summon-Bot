import { SVG, VAULT_CATEGORIES, VAULT_CAT_LABEL, esc } from './fields.js';

function blankVaultDraft() {
  return {
    isNew: true,
    id: '',
    name: '',
    category: 'server',
    note: '',
    allowed_hosts: '',
    base_url: '',
    fields: [
      { key: 'host', originalKey: '', label: '地址 / 链接', value: '', hasExisting: false, secret: false, env_name: '' },
      { key: 'secret', originalKey: '', label: '密码 / Token', value: '', hasExisting: false, secret: true, env_name: '' },
    ],
  };
}

function renderVaultEditor(draft) {
  const rowsHtml = (draft.fields || []).map((f, idx) => {
    const isSecret = f.secret !== false;
    const keepBlankOk = Boolean(f.hasExisting && isSecret);
    const valPlaceholder = keepBlankOk
      ? '已加密保存（留空保持不变，输入新值可覆盖）'
      : '输入真实值（仅本机加密存储，AI 仅见替代符）';
    return `
      <div class="vault-editor-field" data-vf-index="${idx}">
        <div class="vault-editor-row-top">
          <input type="text" class="secret-input" data-vf-label value="${esc(f.label || '')}" placeholder="字段名（如 密码 / 地址）" autocomplete="off" spellcheck="false" required>
          <input type="text" class="secret-input vault-mono-input" data-vf-key value="${esc(f.key || '')}" placeholder="英文键（如 password）" autocomplete="off" spellcheck="false">
          ${draft.fields.length > 1 ? `<button type="button" class="secret-kv-remove" data-vf-remove="${idx}" aria-label="移除字段">&times;</button>` : '<span></span>'}
        </div>
        <div class="vault-editor-row-val">
          <div class="secret-input-wrap">
            <input id="vault-vf-val-${idx}" type="${isSecret ? 'password' : 'text'}" class="secret-input ${isSecret ? 'is-secret' : ''}"
              data-vf-value value="${esc(f.value || '')}" placeholder="${esc(valPlaceholder)}" autocomplete="off" spellcheck="false" ${keepBlankOk ? '' : 'required'}>
            <button type="button" class="secret-eye-btn" data-secret-toggle="vault-vf-val-${idx}" aria-label="显示或隐藏">${SVG.eye}</button>
          </div>
        </div>
        <div class="vault-editor-row-meta">
          <label class="vault-inline-check">
            <input type="checkbox" data-vf-secret ${isSecret ? 'checked' : ''}>
            <span>保密遮罩</span>
          </label>
          <input type="text" class="secret-input vault-env-mini" data-vf-env value="${esc(f.env_name || '')}" placeholder="可选环境变量名（如 GITHUB_TOKEN）" autocomplete="off" spellcheck="false">
        </div>
      </div>`;
  }).join('');

  return `
      <div class="vault-editor-head">
        <button type="button" class="secret-subtab" data-vault-action="cancel-edit">← 返回保险箱</button>
        <strong>${draft.isNew ? '新建保险箱条目' : `编辑「${esc(draft.name)}」`}</strong>
      </div>
      <form id="secret-modal-form" class="secret-form" autocomplete="off">
        <div class="vault-editor-grid">
          <div class="secret-field">
            <label class="secret-field-label" for="vault-name">名称</label>
            <input id="vault-name" name="name" type="text" class="secret-input" value="${esc(draft.name || '')}" placeholder="如：阿里云服务器 / TeslaMate 钩子" required>
          </div>
          <div class="secret-field">
            <label class="secret-field-label" for="vault-category">分类</label>
            <select id="vault-category" name="category" class="secret-select">
              ${VAULT_CATEGORIES.map(c => `<option value="${esc(c.id)}" ${draft.category === c.id ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="vault-editor-grid">
          <div class="secret-field">
            <label class="secret-field-label" for="vault-id">短代号 <span class="secret-field-tag">用于 {{vault:代号.字段}}</span></label>
            <input id="vault-id" name="id" type="text" class="secret-input vault-mono-input" value="${esc(draft.id || '')}"
              placeholder="留空自动生成（如 aliyun_ecs）" ${draft.isNew ? '' : 'readonly'}>
          </div>
          <div class="secret-field">
            <label class="secret-field-label" for="vault-note">备注 <span class="secret-field-tag">AI 可见用途</span></label>
            <input id="vault-note" name="note" type="text" class="secret-input" value="${esc(draft.note || '')}" placeholder="简短用途说明（勿写密码）">
          </div>
        </div>
        <div class="secret-field">
          <label class="secret-field-label" for="vault-allowed-hosts">允许 HTTP 代理域名 <span class="secret-field-tag">选填 · api_grants 域名白名单，逗号分隔</span></label>
          <input id="vault-allowed-hosts" name="allowed_hosts" type="text" class="secret-input vault-mono-input" value="${esc(draft.allowed_hosts || '')}" placeholder="如：api.openai.com, *.aliyuncs.com（留空不限制）" autocomplete="off" spellcheck="false">
        </div>
        <div class="vault-fields-list">${rowsHtml}</div>
        <button type="button" class="secret-add-row-btn" data-vault-action="add-field">+ 添加字段</button>
        <div id="secret-modal-error" class="secret-error" hidden></div>
      </form>`;
}

function renderVaultList(s) {
  const query = String(s.vaultQuery || '').trim().toLowerCase();
  const allItems = s.vaultItems || [];
  const items = query
    ? allItems.filter(item => {
        const hay = [item.id, item.name, item.category, item.note, ...(item.http_policy?.allowed_hosts || []), ...(item.fields || []).flatMap(f => [f.key, f.label, f.env_name])].join(' ').toLowerCase();
        return hay.includes(query);
      })
    : allItems;
  const revealed = s.revealedKeys || new Set();
  const revealedValues = s.revealedValues || new Map();

  const cardsHtml = items.length ? items.map(item => {
    const catLabel = VAULT_CAT_LABEL[item.category] || item.category || '其他';
    const allowedHosts = Array.isArray(item.http_policy?.allowed_hosts) ? item.http_policy.allowed_hosts : [];
    const fieldsHtml = (item.fields || []).map(f => {
      const revealKey = `${item.id}.${f.key}`;
      const isSecret = f.secret !== false;
      const isRevealed = !isSecret || (revealed.has(revealKey) && revealedValues.has(revealKey));
      const isMasked = isSecret && !isRevealed;
      const displayValue = isSecret ? (revealedValues.get(revealKey) ?? '') : (f.value ?? '');
      const placeholder = f.placeholder || `{{vault:${item.id}.${f.key}}}`;
      return `<div class="vault-field-row">
          <div class="vault-field-main">
            <span class="vault-field-label">${esc(f.label || f.key)}</span>
            <code class="vault-field-val ${isMasked ? 'is-masked' : ''}">${isMasked ? '••••••••' : esc(displayValue)}</code>
          </div>
          <div class="vault-field-actions">
            ${isSecret ? `<button type="button" class="vault-mini-btn" data-vault-reveal="${esc(revealKey)}" title="${isMasked ? '按需查看明文' : '隐藏明文'}" aria-label="${isMasked ? '按需查看明文' : '隐藏明文'}">${isMasked ? SVG.eye : SVG.eyeOff}</button>` : ''}
            <button type="button" class="vault-mini-btn" data-vault-copy-val="${esc(revealKey)}" title="复制真实值" aria-label="复制真实值">${SVG.copy}</button>
            <button type="button" class="vault-placeholder-chip" data-vault-copy-ph="${esc(placeholder)}" title="复制 AI 替代符">${esc(placeholder)}</button>
          </div>
        </div>`;
    }).join('');
    return `<div class="vault-card">
        <div class="vault-card-head">
          <div class="vault-card-title-wrap">
            <strong class="vault-card-title">${esc(item.name)}</strong>
            <span class="vault-cat-pill">${esc(catLabel)}</span>
            <code class="secret-env-chip">${esc(item.id)}</code>
          </div>
          <div class="vault-card-ops">
            <button type="button" class="vault-text-btn" data-vault-edit="${esc(item.id)}">编辑</button>
            <button type="button" class="vault-text-btn is-danger" data-vault-delete="${esc(item.id)}">删除</button>
          </div>
        </div>
        ${item.note ? `<div class="vault-card-note">${esc(item.note)}</div>` : ''}
        ${allowedHosts.length ? `<div class="vault-card-note">代理白名单：<code>${esc(allowedHosts.join(', '))}</code></div>` : ''}
        <div class="vault-card-fields">${fieldsHtml}</div>
      </div>`;
  }).join('') : `<div class="vault-empty">
      <p>${allItems.length ? '未找到匹配的保险箱条目' : '保险箱暂时为空'}</p>
      <small>可在这里集中加密保存服务器 SSH、账号密码、API Token、链接地址；点击小眼睛按需解密查看，AI 仅能看到替代符 <code>{{vault:代号.字段}}</code>。</small>
    </div>`;

  return `
      <div class="vault-toolbar">
        <input type="search" id="vault-search-input" class="secret-input vault-search" value="${esc(s.vaultQuery || '')}" placeholder="搜索名称、代号、字段…">
        <button type="button" class="secret-submit-btn vault-new-btn" data-vault-action="new">+ 新建条目</button>
      </div>
      <div class="vault-list">${cardsHtml}</div>
      <div id="secret-modal-error" class="secret-error" hidden></div>`;
}

export { blankVaultDraft, renderVaultEditor, renderVaultList };
