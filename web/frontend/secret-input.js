(() => {
  'use strict';

  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  const SVG = {
    shield: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/></svg>',
    lock: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 1 1 8 0v4"/></svg>',
    eye: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
    eyeOff: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.9 4.2A10.9 10.9 0 0 1 12 4c6.4 0 10 8 10 8a18.5 18.5 0 0 1-2.2 3.2M6.6 6.6A18.3 18.3 0 0 0 2 12s3.6 8 10 8a10.6 10.6 0 0 0 5.4-1.6"/><path d="m2 2 20 20"/></svg>',
    copy: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
    close: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg>',
  };

  const VAULT_CATEGORIES = [
    { id: 'server', label: '服务器 / SSH' },
    { id: 'account', label: '账号密码' },
    { id: 'token', label: 'Token / API Key' },
    { id: 'url', label: '链接地址' },
    { id: 'env', label: '环境变量' },
    { id: 'general', label: '其他' },
  ];
  const VAULT_CAT_LABEL = Object.fromEntries(VAULT_CATEGORIES.map(c => [c.id, c.label]));

  const MODEL_PRESETS = [
    { id: 'opencode-go', name: 'OpenCode Go', provider: 'opencode-go', api: 'openai-completions', baseUrl: 'https://opencode.ai/inference/go/v1', model: 'deepseek-v4.1-flash' },
    { id: 'opencode', name: 'OpenCode Zen', provider: 'opencode', api: 'openai-completions', baseUrl: 'https://opencode.ai/inference/v1', model: 'deepseek-v4.1-flash' },
    { id: 'deepseek', name: 'DeepSeek', provider: 'deepseek', api: 'openai-completions', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
    { id: 'openai', name: 'OpenAI', provider: 'openai', api: 'openai-responses', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.4' },
    { id: 'anthropic', name: 'Anthropic', provider: 'anthropic', api: 'anthropic-messages', baseUrl: 'https://api.anthropic.com', model: 'claude-sonnet-4-5' },
    { id: 'openrouter', name: 'OpenRouter', provider: 'openrouter', api: 'openai-completions', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-5.4' },
    { id: 'openai-compatible', name: '自定义 API', provider: 'openai-compatible', api: 'openai-completions', baseUrl: '', model: '' },
  ];

  let deps = {
    api: null,
    toast: null,
    onAfterChange: null,
  };

  let state = null;

  function configure(options = {}) {
    deps = { ...deps, ...options };
  }

  const SENSITIVE_FIELD_RE = /(?:api[\s_-]?key|secret|token|password|passwd|pwd|auth|cred|cookie|private[\s_-]?key|pem|cert|密钥|密码|令牌|口令)/i;

  function isPromptQuestionSecret(q) {
    return q?.mode === 'secret'
      || q?.secret === true
      || SENSITIVE_FIELD_RE.test(String(q?.field || ''))
      || SENSITIVE_FIELD_RE.test(String(q?.id || ''))
      || SENSITIVE_FIELD_RE.test(String(q?.env_name || ''))
      || SENSITIVE_FIELD_RE.test(String(q?.label || ''));
  }

  function compactTargetHint(target) {
    if (!target?.kind) return '';
    if (target.kind === 'hub_login' || target.kind === 'hub_register' || target.kind === 'hub_password') {
      const raw = target.hub_url || window.SummonHub?.state?.hubUrl || '';
      return raw.replace(/^https?:\/\//, '');
    }
    if (target.kind === 'vault') return target.vault_name || target.label || '凭据保险箱';
    if (target.kind === 'env') return '凭据保险箱 · 环境变量';
    if (target.kind === 'file_env') return target.path || '.env';
    if (target.kind === 'model_api_key') return target.name || '';
    if (target.kind === 'session_input') return target.label || '';
    return target.label || '';
  }

  function wipeAndClose() {
    if (state?.revealedValues) state.revealedValues.clear();
    if (state?.revealedKeys) state.revealedKeys.clear();
    const root = document.getElementById('summon-secret-root');
    if (root) {
      for (const el of root.querySelectorAll('input, textarea')) {
        try { el.value = ''; } catch {}
      }
      root.remove();
    }
    state = null;
  }

  async function copyText(text, label = '已复制') {
    try {
      await navigator.clipboard.writeText(String(text ?? ''));
      deps.toast?.(label);
    } catch {
      deps.toast?.('复制失败，请手动复制', true);
    }
  }

  async function hubPost(path, body) {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw Object.assign(new Error(data.error || `请求失败（${res.status}）`), { status: res.status, code: data.code });
    }
    return data;
  }

  async function callApi(path, method = 'GET', body) {
    if (deps.api) return deps.api(path, method, body);
    const resolved = window.SummonHub?.apiPath ? window.SummonHub.apiPath(path) : path;
    const headers = { Accept: 'application/json', 'X-Summon-Protocol': '3' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(resolved, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || `请求失败（${res.status}）`), { status: res.status });
    return data;
  }

  function renderSecretField({ id, label, name, isSecret, required, placeholder, defaultValue, envName, autocomplete }) {
    const type = isSecret ? 'password' : 'text';
    const ac = autocomplete || 'off';
    const showEnvChip = envName && envName !== label;
    return `<div class="secret-field">
      <div class="secret-field-head">
        <label class="secret-field-label" for="${esc(id)}">
          <span>${esc(label)}</span>
          ${showEnvChip ? `<code class="secret-env-chip">${esc(envName)}</code>` : ''}
        </label>
        ${!required ? '<span class="secret-field-tag">选填</span>' : ''}
      </div>
      <div class="secret-input-wrap">
        <input id="${esc(id)}" name="${esc(name)}" type="${type}" class="secret-input ${isSecret ? 'is-secret' : ''}"
          value="${isSecret ? '' : esc(defaultValue || '')}"
          placeholder="${esc(placeholder || '')}"
          autocomplete="${esc(ac)}" spellcheck="false" autocapitalize="off" autocorrect="off"
          ${required ? 'required' : ''}>
        ${isSecret ? `<button type="button" class="secret-eye-btn" data-secret-toggle="${esc(id)}" aria-label="显示或隐藏" aria-pressed="false">${SVG.eye}</button>` : ''}
      </div>
    </div>`;
  }

  function supportsVaultSave(target) {
    const kind = target?.kind || 'vault';
    return !['hub_login', 'hub_register', 'hub_password', 'model_api_key'].includes(kind);
  }

  function renderPromptModeBody(s) {
    const prompt = s.prompt;
    const target = prompt.secret_target || { kind: 'vault' };
    const fieldsHtml = (prompt.questions || []).map((q, idx) => {
      const isSecret = isPromptQuestionSecret(q);
      const ac = q.field === 'password' || q.field === 'current_password' ? 'current-password'
        : q.field === 'new_password' ? 'new-password'
        : q.field === 'username' ? 'username'
        : 'off';
      return renderSecretField({
        id: `secret-q-${idx}-${q.id}`,
        label: q.label,
        name: q.id,
        isSecret,
        required: q.required !== false,
        placeholder: q.custom_placeholder || '',
        defaultValue: isSecret ? '' : (q.default_value || ''),
        envName: q.env_name || '',
        autocomplete: ac,
      });
    }).join('');
    const showVaultBox = supportsVaultSave(target);
    const isDirectVault = target.kind === 'vault' || target.kind === 'env';
    const saveChecked = isDirectVault ? true : s.saveToVault !== false;
    const defaultVaultName = s.vaultName ?? (target.vault_name || target.label || prompt.title || '');
    const vaultSaveHtml = showVaultBox ? `
      <div class="vault-save-box">
        <label class="vault-save-toggle">
          <input type="checkbox" name="__save_to_vault" ${saveChecked ? 'checked' : ''} ${isDirectVault ? 'disabled' : ''}>
          <span>保存到凭据保险箱（AI 仅见替代符，客户端可随时查看）</span>
        </label>
        <div class="vault-save-name-row" ${saveChecked ? '' : 'hidden'}>
          <input type="text" class="secret-input" name="__vault_name" value="${esc(defaultVaultName)}"
            placeholder="保险箱条目名称（如：阿里云服务器 / GitHub Token）" autocomplete="off" spellcheck="false">
        </div>
      </div>` : '';
    return `
      <form id="secret-modal-form" class="secret-form" autocomplete="off">
        ${fieldsHtml}
        ${vaultSaveHtml}
        <div id="secret-modal-error" class="secret-error" hidden></div>
      </form>`;
  }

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

  function renderStandaloneBody(s) {
    const tab = s.tab || 'vault';

    if (tab === 'vault') {
      return s.vaultDraft ? renderVaultEditor(s.vaultDraft) : renderVaultList(s);
    }

    if (tab === 'env') {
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

    if (tab === 'hub') {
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

    if (tab === 'model') {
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

  function render() {
    if (!state) return;
    let root = document.getElementById('summon-secret-root');
    if (!root) {
      root = document.createElement('div');
      root.id = 'summon-secret-root';
      root.className = 'secret-overlay';
      root.setAttribute('role', 'dialog');
      root.setAttribute('aria-modal', 'true');
      document.body.appendChild(root);
    }

    const isPrompt = state.mode === 'prompt';
    const isVaultTab = !isPrompt && (state.tab || 'vault') === 'vault';
    const isVaultList = isVaultTab && !state.vaultDraft;
    const title = isPrompt ? (state.prompt.title || '隐私输入') : (isVaultTab ? '凭据保险箱' : '隐私输入');
    const targetHint = isPrompt ? compactTargetHint(state.prompt.secret_target) : '';
    const submitLabel = isPrompt
      ? (state.prompt.submit_label || (state.prompt.secret_target?.kind === 'hub_login' ? '登录' : '确定'))
      : (state.tab === 'hub' ? (state.hubSub === 'password' ? '修改' : state.hubSub === 'register' ? '注册' : '登录') : '保存');

    const tabsHtml = !isPrompt ? `
      <div class="secret-tabs" role="tablist">
        <button type="button" class="secret-tab ${isVaultTab ? 'active' : ''}" data-secret-tab="vault">保险箱${state.vaultItems?.length ? ` (${state.vaultItems.length})` : ''}</button>
        <button type="button" class="secret-tab ${state.tab === 'env' ? 'active' : ''}" data-secret-tab="env">环境变量</button>
        <button type="button" class="secret-tab ${state.tab === 'hub' ? 'active' : ''}" data-secret-tab="hub">云端中枢</button>
        <button type="button" class="secret-tab ${state.tab === 'model' ? 'active' : ''}" data-secret-tab="model">模型 Key</button>
        <button type="button" class="secret-tab ${state.tab === 'file_env' ? 'active' : ''}" data-secret-tab="file_env">.env 文件</button>
      </div>` : '';

    const footHtml = isVaultList
      ? `<div class="secret-foot">
           <span class="vault-foot-hint">点击 <code>{{vault:...}}</code> 复制替代符；AI 永不见明文</span>
           <button type="button" class="secondary-button secret-cancel-btn" data-secret-action="close">关闭</button>
         </div>`
      : `<div class="secret-foot">
           <button type="button" class="secondary-button secret-cancel-btn" data-secret-action="${state.vaultDraft ? 'vault-cancel' : 'close'}">取消</button>
           <button type="submit" form="secret-modal-form" class="secret-submit-btn">${esc(submitLabel)}</button>
         </div>`;

    root.innerHTML = `
      <div class="secret-window ${isVaultTab ? 'is-wide' : ''}">
        <div class="secret-head">
          <div class="secret-head-copy">
            <div class="secret-head-title-row">
              <span class="secret-shield-dot">${SVG.shield}</span>
              <h2 class="secret-title">${esc(title)}</h2>
              <span class="secret-zero-ai-pill">${isVaultTab ? esc(state.vaultProtection?.label || '本机加密存储') : '不进 AI 上下文'}</span>
            </div>
            ${targetHint ? `<p class="secret-subtitle">${esc(targetHint)}</p>` : ''}
          </div>
          <button type="button" class="secret-close-btn" data-secret-action="close" aria-label="关闭">${SVG.close}</button>
        </div>
        ${tabsHtml}
        <div class="secret-body">
          ${isPrompt ? renderPromptModeBody(state) : renderStandaloneBody(state)}
        </div>
        ${footHtml}
      </div>`;

    bindEvents(root);
    if (!isVaultList) {
      const firstEmpty = [...root.querySelectorAll('.secret-input')].find(el => !el.value) || root.querySelector('.secret-input');
      if (firstEmpty) setTimeout(() => firstEmpty.focus(), 20);
    }
  }

  function showError(root, message) {
    const el = root.querySelector('#secret-modal-error');
    if (!el) return;
    el.textContent = message || '请检查输入';
    el.hidden = false;
  }

  function collectPromptSubmission(form) {
    const prompt = state.prompt;
    const target = prompt.secret_target || { kind: 'vault' };
    const questions = prompt.questions || [];
    const values = {};
    const answers = [];
    const visibleValues = [];
    const envEntries = [];
    const fieldMeta = [];

    for (const q of questions) {
      const input = form.elements.namedItem(q.id);
      const val = typeof input?.value === 'string' ? input.value : '';
      const trimmed = val.trim();
      const isSecret = isPromptQuestionSecret(q);
      if (q.required !== false && !trimmed) {
        throw new Error(`请填写${q.label}`);
      }
      if (!trimmed) continue;
      const semanticKey = q.field || q.env_name || q.id;
      values[semanticKey] = isSecret ? val : trimmed;
      if (q.env_name) envEntries.push({ name: q.env_name, value: val });
      fieldMeta.push({
        key: semanticKey,
        label: q.label,
        secret: isSecret,
        ...(q.env_name ? { env_name: q.env_name } : {}),
      });
      answers.push({
        question_id: q.id,
        label: q.label,
        selected_ids: [],
        selected_labels: [],
        ...(isSecret ? { redacted: true } : { custom_text: trimmed }),
      });
      if (!isSecret) visibleValues.push(trimmed);
    }

    if (target.kind === 'hub_login' && (!values.username || !values.password)) {
      throw new Error('请输入用户名和密码');
    }
    if (target.kind === 'hub_register' && (!(values.invite_code || values.inviteCode) || !values.username || !values.password)) {
      throw new Error('请填写邀请码、用户名和密码');
    }
    if (target.kind === 'hub_password' && (!(values.current_password || values.currentPassword) || !(values.new_password || values.newPassword))) {
      throw new Error('请输入当前密码和新密码');
    }

    const saveCheckbox = form.elements.namedItem('__save_to_vault');
    const vaultNameInput = form.elements.namedItem('__vault_name');
    const saveToVault = target.kind === 'vault' || target.kind === 'env'
      ? true
      : (supportsVaultSave(target) ? (saveCheckbox ? Boolean(saveCheckbox.checked) : true) : false);
    const vaultName = typeof vaultNameInput?.value === 'string' ? vaultNameInput.value.trim() : '';

    return { prompt, target, values, answers, visibleValues, envEntries, fieldMeta, saveToVault, vaultName };
  }

  async function executePromptSubmission({ prompt, target, values, answers, visibleValues, envEntries, fieldMeta, saveToVault, vaultName }, callbacks) {
    callbacks.onStart?.();
    try {
      let delivery;
      let placeholders = [];
      if (target.kind === 'hub_login') {
        const hubUrl = values.hub_url || target.hub_url || window.SummonHub?.state?.hubUrl || undefined;
        const res = await hubPost('/hub/auth/login', {
          username: values.username,
          password: values.password,
          ...(hubUrl ? { hubUrl } : {}),
        });
        await window.SummonHub?.applyAuthResult?.(res);
        delivery = { target_kind: 'hub_login', detail: `已登录 ${res?.user?.username || values.username}` };
      } else if (target.kind === 'hub_register') {
        const hubUrl = values.hub_url || target.hub_url || window.SummonHub?.state?.hubUrl || undefined;
        const res = await hubPost('/hub/auth/register', {
          inviteCode: values.invite_code || values.inviteCode,
          username: values.username,
          password: values.password,
          ...(values.display_name || values.displayName ? { displayName: values.display_name || values.displayName } : {}),
          ...(hubUrl ? { hubUrl } : {}),
        });
        await window.SummonHub?.applyAuthResult?.(res);
        delivery = { target_kind: 'hub_register', detail: `已注册 ${res?.user?.username || values.username}` };
      } else if (target.kind === 'hub_password') {
        await hubPost('/hub/auth/password', {
          currentPassword: values.current_password || values.currentPassword,
          newPassword: values.new_password || values.newPassword,
        });
        delivery = { target_kind: 'hub_password', detail: '已修改密码' };
      } else {
        const res = await callApi('/api/secrets/deliver', 'POST', {
          target,
          fields: values,
          field_meta: fieldMeta,
          save_to_vault: saveToVault,
          ...(vaultName ? { vault_name: vaultName } : {}),
          ...(envEntries.length ? { entries: envEntries } : {}),
        });
        placeholders = res.vault_item?.placeholders ?? [];
        delivery = {
          target_kind: res.target_kind || target.kind,
          ...(res.target_label ? { target_label: res.target_label } : {}),
          configured_keys: Array.isArray(res.configured_keys) ? res.configured_keys : [],
          detail: res.detail || '已提交',
        };
      }

      const label = prompt.title || compactTargetHint(target) || '隐私输入';
      const placeholderHint = placeholders.length
        ? ` · 保险箱替代符：${placeholders.join('、')}`
        : '';
      const extra = visibleValues.length
        ? `（${visibleValues.join(' · ')}）`
        : (delivery.configured_keys?.length ? `（${delivery.configured_keys.join('、')}）` : '');
      const summaryText = `已提交：${label}${extra}${placeholderHint}`;

      deps.onAfterChange?.(delivery);
      await callbacks.onSubmitted?.({ answers, secret_delivery: delivery, summaryText });
    } catch (error) {
      callbacks.onError?.(error);
      deps.toast?.(error.message || '提交失败，请重试', true);
    } finally {
      for (const k of Object.keys(values)) values[k] = '';
      for (const item of envEntries) item.value = '';
    }
  }

  function snapshotVaultDraftFromDom(root) {
    if (!state?.vaultDraft) return null;
    const prevFields = state.vaultDraft.fields || [];
    const fields = [...root.querySelectorAll('.vault-editor-field')].map((el, i) => {
      const idx = Number(el.dataset.vfIndex ?? i);
      const prev = prevFields[idx] || {};
      return {
        label: el.querySelector('[data-vf-label]')?.value?.trim() || '',
        key: el.querySelector('[data-vf-key]')?.value?.trim() || '',
        originalKey: prev.originalKey || '',
        hasExisting: Boolean(prev.hasExisting),
        value: el.querySelector('[data-vf-value]')?.value ?? '',
        secret: Boolean(el.querySelector('[data-vf-secret]')?.checked),
        env_name: el.querySelector('[data-vf-env]')?.value?.trim() || '',
      };
    });
    return {
      ...state.vaultDraft,
      name: root.querySelector('#vault-name')?.value?.trim() || '',
      category: root.querySelector('#vault-category')?.value || state.vaultDraft.category || 'general',
      id: root.querySelector('#vault-id')?.value?.trim() || state.vaultDraft.id || '',
      note: root.querySelector('#vault-note')?.value?.trim() || '',
      allowed_hosts: root.querySelector('#vault-allowed-hosts')?.value?.trim() || '',
      fields,
    };
  }

  function collectStandaloneSubmission(root, form) {
    const tab = state.tab || 'vault';
    if (tab === 'vault' && state.vaultDraft) {
      const snap = snapshotVaultDraftFromDom(root);
      if (!snap.name) throw new Error('请填写条目名称');
      const rawFields = (snap.fields || []).filter(f => f.label || f.key || f.value || f.hasExisting);
      if (!rawFields.length) throw new Error('请填写至少一个字段');
      const fields = rawFields.map(f => {
        if (!f.label && !f.key) throw new Error('请填写字段名');
        const keepExisting = Boolean(f.hasExisting && !f.value);
        if (!f.value && !keepExisting) throw new Error(`请填写「${f.label || f.key}」的值`);
        return {
          key: f.key,
          ...(f.originalKey ? { original_key: f.originalKey } : {}),
          label: f.label,
          ...(keepExisting ? { keep_existing: true } : { value: f.value }),
          secret: f.secret,
          env_name: f.env_name,
        };
      });
      const allowedHosts = String(snap.allowed_hosts || '').split(/[,，;\s]+/).map(s => s.trim()).filter(Boolean);
      const baseUrl = String(snap.base_url || '').trim();
      const http_policy = (allowedHosts.length || baseUrl)
        ? { ...(allowedHosts.length ? { allowed_hosts: allowedHosts } : {}), ...(baseUrl ? { base_url: baseUrl } : {}) }
        : null;
      return { tab: 'vault', payload: { id: snap.id || undefined, name: snap.name, category: snap.category, note: snap.note, http_policy, fields } };
    }
    if (tab === 'env') {
      const entries = [];
      for (const row of root.querySelectorAll('.secret-kv-row')) {
        const name = row.querySelector('[data-kv-name]')?.value?.trim() || '';
        const value = row.querySelector('[data-kv-value]')?.value ?? '';
        if (!name && !value) continue;
        if (!name || !value) throw new Error('请填写变量名和值');
        entries.push({ name, value });
      }
      if (!entries.length) throw new Error('请填写至少一项');
      return { tab, entries };
    }
    const data = Object.fromEntries(new FormData(form).entries());
    if (tab === 'hub') {
      const hubState = window.SummonHub?.state || {};
      const sub = state.hubSub || (hubState.authenticated ? 'password' : 'login');
      return { tab, sub, data };
    }
    if (tab === 'model') {
      return { tab, sel: String(data.modelTarget || state.modelTarget || ''), data };
    }
    const workspace = String(data.workspace || state.workspaceId || '').trim();
    const path = String(data.path || '.env').trim();
    const name = String(data.env_name || '').trim();
    const value = String(data.env_value || '');
    if (!workspace) throw new Error('请选择工作区');
    if (!name || !value) throw new Error('请填写变量名和值');
    return { tab, workspace, path, name, value };
  }

  async function refreshStandaloneVault() {
    const [vaultRes, envRes] = await Promise.allSettled([
      callApi('/api/vault'),
      callApi('/api/secrets/env'),
    ]);
    if (!state || state.mode !== 'standalone') return;
    if (vaultRes.status === 'fulfilled') {
      state.vaultItems = vaultRes.value?.items || [];
      state.vaultProtection = vaultRes.value?.protection || null;
      state.revealedKeys?.clear?.();
      state.revealedValues?.clear?.();
    }
    if (envRes.status === 'fulfilled') state.envKeys = envRes.value?.keys || [];
    render();
  }

  async function executeStandaloneSubmission(collected) {
    try {
      let delivery;
      if (collected.tab === 'vault') {
        const res = await callApi('/api/vault', 'POST', collected.payload);
        deps.toast?.(`已保存到保险箱「${res.item?.name || collected.payload.name}」`);
        deps.onAfterChange?.({ target_kind: 'vault', item: res.item });
        if (state && state.mode === 'standalone') {
          state.vaultDraft = null;
          await refreshStandaloneVault();
        }
        return;
      }
      if (collected.tab === 'env') {
        delivery = await callApi('/api/secrets/deliver', 'POST', { target: { kind: 'env' }, entries: collected.entries });
      } else if (collected.tab === 'hub') {
        const { sub, data } = collected;
        if (sub === 'password') {
          await hubPost('/hub/auth/password', { currentPassword: data.currentPassword, newPassword: data.newPassword });
          delivery = { target_kind: 'hub_password', detail: '已修改密码' };
        } else if (sub === 'register') {
          const res = await hubPost('/hub/auth/register', {
            inviteCode: String(data.inviteCode || '').trim(),
            username: String(data.username || '').trim(),
            password: String(data.password || ''),
            ...(String(data.hubUrl || '').trim() ? { hubUrl: String(data.hubUrl).trim() } : {}),
          });
          await window.SummonHub?.applyAuthResult?.(res);
          delivery = { target_kind: 'hub_register', detail: `已登录 ${res?.user?.username || data.username}` };
        } else {
          const res = await hubPost('/hub/auth/login', {
            username: String(data.username || '').trim(),
            password: String(data.password || ''),
            ...(String(data.hubUrl || '').trim() ? { hubUrl: String(data.hubUrl).trim() } : {}),
          });
          await window.SummonHub?.applyAuthResult?.(res);
          delivery = { target_kind: 'hub_login', detail: `已登录 ${res?.user?.username || data.username}` };
        }
      } else if (collected.tab === 'model') {
        const { sel, data } = collected;
        const target = { kind: 'model_api_key' };
        const fields = { api_key: String(data.api_key || '') };
        if (sel.startsWith('conn:')) target.connection_id = sel.slice(5);
        else if (sel.startsWith('preset:')) {
          target.provider = sel.slice(7);
          fields.name = String(data.name || '').trim();
          fields.base_url = String(data.base_url || '').trim();
          fields.model = String(data.model || '').trim();
        }
        delivery = await callApi('/api/secrets/deliver', 'POST', { target, fields });
      } else {
        delivery = await callApi('/api/secrets/deliver', 'POST', {
          target: { kind: 'file_env', workspace: collected.workspace, path: collected.path },
          entries: [{ name: collected.name, value: collected.value }],
        });
      }
      deps.toast?.(delivery?.detail || '已保存');
      deps.onAfterChange?.(delivery);
    } catch (error) {
      deps.toast?.(error.message || '提交失败，请重试', true);
    }
  }

  function findVaultFieldByKey(revealKey) {
    const dot = revealKey.indexOf('.');
    if (dot <= 0) return null;
    const itemId = revealKey.slice(0, dot);
    const fieldKey = revealKey.slice(dot + 1);
    const item = (state?.vaultItems || []).find(i => i.id === itemId);
    return item?.fields?.find(f => f.key === fieldKey) || null;
  }

  function bindEvents(root) {
    root.onclick = async event => {
      if (event.target === root) {
        wipeAndClose();
        return;
      }
      const toggleBtn = event.target.closest('[data-secret-toggle]');
      if (toggleBtn) {
        const input = root.querySelector(`#${CSS.escape(toggleBtn.dataset.secretToggle)}`);
        if (input) {
          const showing = input.type === 'text';
          input.type = showing ? 'password' : 'text';
          toggleBtn.innerHTML = showing ? SVG.eye : SVG.eyeOff;
          toggleBtn.setAttribute('aria-pressed', String(!showing));
        }
        return;
      }
      const revealBtn = event.target.closest('[data-vault-reveal]');
      if (revealBtn && state) {
        const key = revealBtn.dataset.vaultReveal;
        if (!state.revealedKeys) state.revealedKeys = new Set();
        if (!state.revealedValues) state.revealedValues = new Map();
        if (state.revealedKeys.has(key)) {
          state.revealedKeys.delete(key);
          state.revealedValues.delete(key);
          render();
        } else {
          const dot = key.indexOf('.');
          if (dot > 0) {
            try {
              const res = await callApi(`/api/vault/${encodeURIComponent(key.slice(0, dot))}/reveal`, 'POST', { key: key.slice(dot + 1) });
              if (!state) return;
              state.revealedValues.set(key, String(res.value ?? ''));
              state.revealedKeys.add(key);
              render();
            } catch (err) {
              showError(root, err.message || '读取明文失败');
            }
          }
        }
        return;
      }
      const copyValBtn = event.target.closest('[data-vault-copy-val]');
      if (copyValBtn && state) {
        const revealKey = copyValBtn.dataset.vaultCopyVal;
        const field = findVaultFieldByKey(revealKey);
        if (field) {
          let value = field.value;
          if (field.secret !== false && (value === null || value === undefined)) {
            if (state.revealedValues?.has(revealKey)) {
              value = state.revealedValues.get(revealKey);
            } else {
              const dot = revealKey.indexOf('.');
              if (dot > 0) {
                try {
                  const res = await callApi(`/api/vault/${encodeURIComponent(revealKey.slice(0, dot))}/reveal`, 'POST', { key: revealKey.slice(dot + 1) });
                  value = String(res.value ?? '');
                } catch (err) {
                  showError(root, err.message || '读取明文失败');
                  return;
                }
              }
            }
          }
          await copyText(value ?? '', `已复制「${field.label || field.key}」`);
        }
        return;
      }
      const copyPhBtn = event.target.closest('[data-vault-copy-ph]');
      if (copyPhBtn) {
        await copyText(copyPhBtn.dataset.vaultCopyPh, '已复制 AI 替代符');
        return;
      }
      const editVaultBtn = event.target.closest('[data-vault-edit]');
      if (editVaultBtn && state) {
        const item = (state.vaultItems || []).find(i => i.id === editVaultBtn.dataset.vaultEdit);
        if (item) {
          state.vaultDraft = {
            isNew: false,
            id: item.id,
            name: item.name,
            category: item.category || 'general',
            note: item.note || '',
            allowed_hosts: (item.http_policy?.allowed_hosts || []).join(', '),
            base_url: item.http_policy?.base_url || '',
            fields: (item.fields || []).map(f => ({
              key: f.key,
              originalKey: f.key,
              label: f.label || f.key,
              value: f.secret !== false ? '' : (f.value || ''),
              hasExisting: f.has_value !== false,
              secret: f.secret !== false,
              env_name: f.env_name || '',
            })),
          };
          render();
        }
        return;
      }
      const delVaultBtn = event.target.closest('[data-vault-delete]');
      if (delVaultBtn && state) {
        const id = delVaultBtn.dataset.vaultDelete;
        const item = (state.vaultItems || []).find(i => i.id === id);
        if (!confirm(`确定删除保险箱条目「${item?.name || id}」？`)) return;
        try {
          await callApi(`/api/vault/${encodeURIComponent(id)}`, 'DELETE');
          deps.toast?.(`已删除「${item?.name || id}」`);
          await refreshStandaloneVault();
        } catch (err) {
          showError(root, err.message);
        }
        return;
      }
      const vaultActBtn = event.target.closest('[data-vault-action]');
      if (vaultActBtn && state) {
        const act = vaultActBtn.dataset.vaultAction;
        if (act === 'new') {
          state.vaultDraft = blankVaultDraft();
          render();
        } else if (act === 'cancel-edit') {
          state.vaultDraft = null;
          render();
        } else if (act === 'add-field' && state.vaultDraft) {
          const snap = snapshotVaultDraftFromDom(root);
          snap.fields.push({ key: '', label: '', value: '', secret: true, env_name: '' });
          state.vaultDraft = snap;
          render();
        }
        return;
      }
      const removeVf = event.target.closest('[data-vf-remove]');
      if (removeVf && state?.vaultDraft) {
        const idx = Number(removeVf.dataset.vfRemove);
        const snap = snapshotVaultDraftFromDom(root);
        snap.fields = snap.fields.filter((_, i) => i !== idx);
        if (!snap.fields.length) snap.fields = [{ key: '', label: '', value: '', secret: true, env_name: '' }];
        state.vaultDraft = snap;
        render();
        return;
      }
      const actionBtn = event.target.closest('[data-secret-action]');
      if (actionBtn) {
        const action = actionBtn.dataset.secretAction;
        if (action === 'close') wipeAndClose();
        if (action === 'vault-cancel' && state) {
          state.vaultDraft = null;
          render();
        }
        if (action === 'add-kv' && state) {
          const currentNames = [...root.querySelectorAll('[data-kv-name]')].map(el => ({ name: el.value }));
          state.kvRows = [...currentNames, { name: '' }];
          render();
        }
        return;
      }
      const removeKv = event.target.closest('[data-kv-remove]');
      if (removeKv && state) {
        const idx = Number(removeKv.dataset.kvRemove);
        const currentNames = [...root.querySelectorAll('[data-kv-name]')].map(el => ({ name: el.value }));
        state.kvRows = currentNames.filter((_, i) => i !== idx);
        if (!state.kvRows.length) state.kvRows = [{ name: '' }];
        render();
        return;
      }
      const tabBtn = event.target.closest('[data-secret-tab]');
      if (tabBtn && state) {
        state.tab = tabBtn.dataset.secretTab;
        state.vaultDraft = null;
        render();
        return;
      }
      const hubSubBtn = event.target.closest('[data-secret-hub-sub]');
      if (hubSubBtn && state) {
        state.hubSub = hubSubBtn.dataset.secretHubSub;
        render();
        return;
      }
      const delEnvBtn = event.target.closest('[data-secret-delete-env]');
      if (delEnvBtn && state) {
        const name = delEnvBtn.dataset.secretDeleteEnv;
        if (!confirm(`删除 ${name}？`)) return;
        try {
          await callApi(`/api/secrets/env/${encodeURIComponent(name)}`, 'DELETE');
          deps.toast?.(`已删除 ${name}`);
          await refreshStandaloneVault();
        } catch (err) {
          showError(root, err.message);
        }
      }
    };

    const searchInput = root.querySelector('#vault-search-input');
    if (searchInput && state) {
      searchInput.oninput = () => {
        state.vaultQuery = searchInput.value;
        const pos = searchInput.selectionStart;
        render();
        const next = document.querySelector('#vault-search-input');
        if (next) {
          next.focus();
          if (pos != null) next.setSelectionRange(pos, pos);
        }
      };
    }

    const saveVaultCheck = root.querySelector('input[name="__save_to_vault"]');
    if (saveVaultCheck && state) {
      saveVaultCheck.onchange = () => {
        state.saveToVault = saveVaultCheck.checked;
        const nameRow = root.querySelector('.vault-save-name-row');
        if (nameRow) nameRow.hidden = !saveVaultCheck.checked;
      };
    }

    const modelSelect = root.querySelector('#secret-model-target');
    if (modelSelect && state) {
      modelSelect.onchange = () => { state.modelTarget = modelSelect.value; render(); };
    }
    const wsSelect = root.querySelector('#secret-ws-select');
    if (wsSelect && state) {
      wsSelect.onchange = () => { state.workspaceId = wsSelect.value; };
    }

    const form = root.querySelector('#secret-modal-form');
    if (form) {
      form.onsubmit = event => {
        event.preventDefault();
        if (!state) return;
        const errEl = root.querySelector('#secret-modal-error');
        if (errEl) errEl.hidden = true;
        try {
          if (state.mode === 'prompt') {
            const collected = collectPromptSubmission(form);
            const callbacks = {
              onStart: state.onStart,
              onSubmitted: state.onSubmitted,
              onError: state.onError,
            };
            wipeAndClose();
            void executePromptSubmission(collected, callbacks);
          } else {
            const collected = collectStandaloneSubmission(root, form);
            if (collected.tab !== 'vault') wipeAndClose();
            void executeStandaloneSubmission(collected);
          }
        } catch (error) {
          showError(root, error.message);
        }
      };
    }
  }

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && state) {
      event.preventDefault();
      if (state.vaultDraft) {
        state.vaultDraft = null;
        render();
      } else {
        wipeAndClose();
      }
    }
  });

  function openForPrompt(message, { onStart, onSubmitted, onError } = {}) {
    if (!message?.prompt || message.prompt.kind !== 'secret') return;
    wipeAndClose();
    state = {
      mode: 'prompt',
      messageId: message.id,
      prompt: message.prompt,
      saveToVault: true,
      onStart,
      onSubmitted,
      onError,
    };
    render();
  }

  async function openStandalone({ tab = 'vault', hubSub = null, envNames = null } = {}) {
    wipeAndClose();
    const prefilledRows = Array.isArray(envNames) && envNames.length
      ? envNames.filter(n => typeof n === 'string' && n.trim()).map(n => ({ name: n.trim() }))
      : [];
    state = {
      mode: 'standalone',
      tab: prefilledRows.length && tab === 'vault' ? 'env' : tab,
      hubSub,
      kvRows: prefilledRows.length ? prefilledRows : [{ name: '' }],
      vaultItems: [],
      vaultProtection: null,
      vaultQuery: '',
      vaultDraft: null,
      revealedKeys: new Set(),
      revealedValues: new Map(),
      envKeys: [],
      modelConnections: [],
      workspaces: [],
    };
    render();
    const [vaultRes, envRes, modelRes, wsRes] = await Promise.allSettled([
      callApi('/api/vault'),
      callApi('/api/secrets/env'),
      callApi('/api/model-settings'),
      callApi('/api/workspaces'),
    ]);
    if (!state || state.mode !== 'standalone') return;
    if (vaultRes.status === 'fulfilled') {
      state.vaultItems = vaultRes.value?.items || [];
      state.vaultProtection = vaultRes.value?.protection || null;
    }
    if (envRes.status === 'fulfilled') state.envKeys = envRes.value?.keys || [];
    if (modelRes.status === 'fulfilled') state.modelConnections = modelRes.value?.connections || [];
    if (wsRes.status === 'fulfilled') state.workspaces = wsRes.value?.items || [];
    render();
  }

  function isOpen() {
    return Boolean(state);
  }

  window.SummonSecretInput = Object.freeze({
    configure,
    openForPrompt,
    openStandalone,
    close: wipeAndClose,
    isOpen,
    compactTargetHint,
  });
})();
