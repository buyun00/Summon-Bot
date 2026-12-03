(() => {
  'use strict';

  const SUMMON_ROOM_ID = 'room-default-bot-maintenance';
  const LIVE_STATUSES = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input']);
  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  const PROVIDERS = [
    { id: 'codex', kind: 'codex', name: 'Codex 订阅', subtitle: 'ChatGPT 账号授权', provider: 'openai-codex', api: 'openai-codex-responses', baseUrl: 'https://chatgpt.com/backend-api', defaultModel: 'gpt-6.1-terra' },
    { id: 'grok', kind: 'grok', name: 'Grok 订阅', subtitle: 'Grok 账号授权', provider: 'xai', api: 'openai-responses', baseUrl: 'https://cli-chat-proxy.grok.com/v1', defaultModel: 'grok-4.7' },
    { id: 'opencode-go', kind: 'api', name: 'OpenCode Go', subtitle: 'OpenCode 订阅套餐', provider: 'opencode-go', api: 'openai-completions', baseUrl: 'https://opencode.ai/inference/go/v1', defaultModel: 'deepseek-v4.1-flash' },
    { id: 'deepseek', kind: 'api', name: 'DeepSeek', subtitle: '只需 API Key', provider: 'deepseek', api: 'openai-completions', baseUrl: 'https://api.deepseek.com/v1', defaultModel: 'deepseek-chat' },
    { id: 'openai', kind: 'api', name: 'OpenAI', subtitle: '只需 API Key', provider: 'openai', api: 'openai-responses', baseUrl: 'https://api.openai.com/v1', defaultModel: 'gpt-5.4' },
    { id: 'anthropic', kind: 'api', name: 'Anthropic', subtitle: 'Claude API Key', provider: 'anthropic', api: 'anthropic-messages', baseUrl: 'https://api.anthropic.com', defaultModel: 'claude-sonnet-4-5' },
    { id: 'openrouter', kind: 'api', name: 'OpenRouter', subtitle: '多模型聚合 Key', provider: 'openrouter', api: 'openai-completions', baseUrl: 'https://openrouter.ai/api/v1', defaultModel: 'openai/gpt-5.4' },
    { id: 'openai-compatible', kind: 'api', name: '自定义 API', subtitle: 'Token Plan / 本机', provider: 'openai-compatible', api: 'openai-completions', baseUrl: '', defaultModel: '' },
  ];

  const ENGINE_ORDER = ['agy', 'codex', 'opencode', 'claude-code', 'grok-build'];

  const ob = {
    open: false,
    preview: false,
    stage: 'model', // 'model' | 'engine' | 'bot'
    morphing: false,
    selectedProvider: 'codex',
    userPickedProvider: false,
    localSources: [],
    localLoaded: false,
    localLoading: false,
    catalog: null,
    activeModelLabel: '',
    draft: { name: 'Codex 订阅', baseUrl: 'https://chatgpt.com/backend-api', api: 'openai-codex-responses', model: 'gpt-6.1-terra', apiKey: '', allowNoKey: false },
    busy: false,
    phase: 'idle',
    statusText: '',
    oauthConnId: null,
    oauthState: null,
    oauthTimer: null,
    // Stage 2: work engine selection state
    engines: [],
    enginesLoaded: false,
    enginesLoading: false,
    suggestedEngineId: null,
    selectedEngineId: 'none',
    userPickedEngine: false,
    // Stage 3: single-step work engine self-check state (handled by Summon maintenance lead)
    botId: null,
    botName: '',
    engineId: null,
    engineName: '',
    roomId: SUMMON_ROOM_ID,
    wakeMessageId: null,
    botStartedAt: 0,
    botMessages: [],
    botActivities: [],
    botExecutions: [],
    botExecSeenAt: new Map(),
    botSending: false,
    botPollTimer: null,
    botTickTimer: null,
    botRefreshPending: false,
    callbacks: null,
  };

  const platformName = (navigator.platform || navigator.userAgent || '').toLowerCase();
  if (platformName.includes('win')) {
    document.documentElement.classList.add('is-win');
  } else if (platformName.includes('mac')) {
    document.documentElement.classList.add('is-mac');
  }

  function providerDef(id) {
    return PROVIDERS.find(item => item.id === id) || PROVIDERS[2];
  }

  function isLocalMode() {
    const hubMode = window.SummonHub?.state?.mode;
    return !hubMode || hubMode === 'local';
  }

  function providerModels(providerId) {
    if (!ob.catalog) return [];
    if (providerId === 'codex') return ob.catalog.codexModels || [];
    const preset = (ob.catalog.presets || []).find(item => item.id === providerId);
    return preset?.models || [];
  }

  function formatElapsed(ms) {
    const secs = Math.max(0, Math.floor(ms / 1000));
    const m = String(Math.floor(secs / 60)).padStart(2, '0');
    const s = String(secs % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function renderSimpleMarkdown(raw) {
    const text = String(raw || '').trim();
    if (!text) return '';
    const blocks = [];
    const withPlaceholders = text.replace(/```[^\n]*\n([\s\S]*?)```/g, (_m, code) => {
      const idx = blocks.push(`<pre><code>${esc(code.replace(/\n$/, ''))}</code></pre>`) - 1;
      return `\u0000BLOCK_${idx}\u0000`;
    });
    let html = esc(withPlaceholders)
      .replace(/`([^`\n]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\n/g, '<br>');
    html = html.replace(/\u0000BLOCK_(\d+)\u0000/g, (_m, i) => blocks[Number(i)] || '');
    return html;
  }

  function stopOAuthPoll() {
    if (ob.oauthTimer) { clearTimeout(ob.oauthTimer); ob.oauthTimer = null; }
  }

  function stopBotWatchers() {
    if (ob.botPollTimer) { clearInterval(ob.botPollTimer); ob.botPollTimer = null; }
    if (ob.botTickTimer) { clearInterval(ob.botTickTimer); ob.botTickTimer = null; }
  }

  function avatarSvg(id = 'bot-default-eggbot-local', size = 60, state = 'idle', { key = null, staticOnly = false } = {}) {
    const avatars = window.SummonAvatars;
    if (avatars?.render) {
      const style = avatars.defaults(id);
      if (staticOnly) {
        return avatars.render(style, size, { identity: id, state, static: true });
      }
      return avatars.render(style, size, { key: key || `onboarding:${id}`, identity: id, preview: true, state });
    }
    return `<img src="/icons/icon-192.png" alt="Summon Bot" width="${size}" height="${size}" style="border-radius:16px">`;
  }

  function renderProviderIcon(item) {
    return window.SummonModelIcons?.svg
      ? window.SummonModelIcons.svg({ kind: item.kind, provider: item.provider, model: item.defaultModel }, 17)
      : '';
  }

  function renderEngineIcon(engine) {
    if (!window.SummonModelIcons?.svg) return '';
    const provider = engine.id === 'grok-build' ? 'grok' : engine.id;
    return window.SummonModelIcons.svg({ role: 'executor', id: engine.id, provider }, 17);
  }

  function sortEngines(items, suggestedId = null) {
    const rankOf = id => {
      const idx = ENGINE_ORDER.indexOf(id);
      return idx >= 0 ? idx : ENGINE_ORDER.length;
    };
    return [...(items || [])].sort((a, b) => {
      if (suggestedId && a.id === suggestedId && b.id !== suggestedId) return -1;
      if (suggestedId && b.id === suggestedId && a.id !== suggestedId) return 1;
      if (Boolean(a.installed) !== Boolean(b.installed)) return a.installed ? -1 : 1;
      const ra = rankOf(a.id);
      const rb = rankOf(b.id);
      if (ra !== rb) return ra - rb;
      return String(a.id).localeCompare(String(b.id));
    });
  }

  function defaultSelectedEngine(engines, suggestedId) {
    if (suggestedId) {
      const matched = engines.find(item => item.id === suggestedId);
      if (matched && (suggestedId === 'codex' || suggestedId === 'grok-build' || matched.installed)) {
        return matched.id;
      }
    }
    return 'none';
  }

  function selectEngine(id) {
    ob.userPickedEngine = true;
    ob.selectedEngineId = id || 'none';
    ob.phase = 'idle';
    ob.statusText = '';
    render();
  }

  async function loadEngines({ force = false } = {}) {
    const api = ob.callbacks?.api;
    if (ob.enginesLoading) return;
    if (ob.enginesLoaded && !force) return;
    ob.enginesLoading = true;
    if (force && ob.open && ob.stage === 'engine') render();
    try {
      const tasks = api
        ? [
            api('/api/engines'),
            !ob.activeModelLabel ? api('/api/model-settings') : Promise.resolve(null),
          ]
        : [];
      const [enginesRes, catalogRes] = tasks.length
        ? await Promise.allSettled(tasks)
        : [{ status: 'rejected' }, { status: 'rejected' }];

      let items = [];
      if (enginesRes.status === 'fulfilled' && Array.isArray(enginesRes.value?.items)) {
        items = enginesRes.value.items;
      } else if (ob.preview) {
        items = [
          { id: 'agy', name: 'Antigravity (AGY)', summary: 'Google Antigravity CLI（agy）：支持 Gemini 4 Neon (XHigh) / Gemini 4 Hydrogen (High) 多步工程开发与排障', command: 'agy', installed: false },
          { id: 'codex', name: 'Codex', summary: 'OpenAI Codex CLI：多文件编码、工程重构与构建排障', command: 'codex', installed: false },
          { id: 'opencode', name: 'OpenCode (ACP)', summary: 'OpenCode CLI（ACP 标准协议）：支持 OpenCode Go / Zen 及多模型编码开发与排障', command: 'opencode', installed: false },
          { id: 'claude-code', name: 'Claude Code', summary: 'Anthropic Claude Code CLI：多文件代码实现、架构重构与深度排障', command: 'claude', installed: false },
          { id: 'grok-build', name: 'Grok Build', summary: 'xAI Grok Build CLI：代码开发、工程调研与自动化脚本任务', command: 'grok', installed: false },
        ];
      }
      if (catalogRes.status === 'fulfilled' && catalogRes.value) {
        ob.catalog = catalogRes.value;
        const active = catalogRes.value.connections?.find(c => c.id === catalogRes.value.activeId && c.configured);
        if (active && !ob.activeModelLabel) {
          ob.activeModelLabel = active.model ? `${active.name}（${active.model}）` : active.name;
        }
      }
      ob.engines = sortEngines(items, ob.suggestedEngineId);
      ob.enginesLoaded = true;
      if (!ob.userPickedEngine) {
        ob.selectedEngineId = defaultSelectedEngine(ob.engines, ob.suggestedEngineId);
      }
    } finally {
      ob.enginesLoading = false;
      if (ob.open && ob.stage === 'engine') render();
    }
  }

  function selectProvider(id, { userInitiated = true } = {}) {
    stopOAuthPoll();
    if (userInitiated) ob.userPickedProvider = true;
    ob.selectedProvider = id;
    const def = providerDef(id);
    const models = providerModels(id);
    ob.draft = {
      name: def.name,
      baseUrl: def.baseUrl,
      api: def.api,
      model: models[0]?.id || def.defaultModel || '',
      apiKey: '',
      allowNoKey: false,
    };
    ob.phase = 'idle';
    ob.statusText = '';
    ob.oauthState = null;
    ob.oauthConnId = null;
    render();
  }

  async function loadCatalogAndLocal({ force = false } = {}) {
    const api = ob.callbacks?.api;
    if (!api || ob.localLoading) return;
    if (ob.localLoaded && !force) return;
    ob.localLoading = true;
    if (force && ob.open && ob.stage === 'model') render();
    try {
      const [catalogRes, localRes] = await Promise.allSettled([
        api('/api/model-settings'),
        api('/api/model-settings/local'),
      ]);
      if (catalogRes.status === 'fulfilled' && catalogRes.value) {
        ob.catalog = catalogRes.value;
      }
      if (localRes.status === 'fulfilled' && Array.isArray(localRes.value?.sources)) {
        ob.localSources = localRes.value.sources.filter(item => item.available);
        ob.localLoaded = true;
        if (!ob.userPickedProvider) {
          const nextId = ob.localSources.some(s => s.kind === 'codex')
            ? 'codex'
            : ob.localSources.some(s => s.kind === 'grok')
              ? 'grok'
              : 'deepseek';
          ob.selectedProvider = nextId;
          const def = providerDef(nextId);
          const models = providerModels(nextId);
          ob.draft = {
            name: def.name,
            baseUrl: def.baseUrl,
            api: def.api,
            model: models[0]?.id || def.defaultModel || '',
            apiKey: '',
            allowNoKey: false,
          };
        }
      }
      const models = providerModels(ob.selectedProvider);
      if (!ob.draft.model && models[0]?.id) ob.draft.model = models[0].id;
    } finally {
      ob.localLoading = false;
      if (ob.open && ob.stage === 'model') render();
    }
  }

  function ensureOverlayElement() {
    let root = document.getElementById('summon-onboarding-root');
    if (root) return root;
    root = document.createElement('div');
    root.id = 'summon-onboarding-root';
    root.className = 'ob-root';
    root.innerHTML = `<main class="ob-stage" id="ob-stage" role="dialog" aria-modal="true" aria-label="Summon Bot 初始化"></main>`;
    document.body.appendChild(root);
    requestAnimationFrame(() => root.classList.add('is-ready'));
    return root;
  }

  function renderModelStage() {
    const def = providerDef(ob.selectedProvider);
    const choices = providerModels(ob.selectedProvider);
    const activeExisting = ob.catalog?.connections?.find(c => c.id === ob.catalog.activeId && c.configured);
    const hasLocalCodex = ob.localSources.some(s => s.kind === 'codex');
    const hasLocalGrok = ob.localSources.some(s => s.kind === 'grok');
    const faceState = ob.phase === 'testing' || ob.phase === 'saving' ? 'work' : 'idle';
    const faceClass = ob.phase === 'testing' || ob.phase === 'saving' ? 'is-testing' : ob.phase === 'success' ? 'is-success' : '';

    const previewActiveBanner = ob.preview && activeExisting
      ? `<div class="ob-preview-existing">
          <span>当前已接入 <strong>${esc(activeExisting.name)}</strong>（${esc(activeExisting.model)}）</span>
          <button type="button" class="ob-primary-btn" data-ob-action="preview-next" ${ob.busy ? 'disabled' : ''}>预览下一步 →</button>
        </div>`
      : '';

    const providerGrid = `<div class="ob-provider-grid" role="tablist" aria-label="选择 AI 服务商">${PROVIDERS.map(item => {
      const detected = (item.id === 'codex' && hasLocalCodex) || (item.id === 'grok' && hasLocalGrok);
      return `
      <button type="button" role="tab" aria-selected="${item.id === ob.selectedProvider}" class="ob-provider-tile ${item.id === ob.selectedProvider ? 'is-selected' : ''} ${detected ? 'has-local' : ''}" data-ob-action="pick-provider" data-provider="${esc(item.id)}" ${ob.busy ? 'disabled' : ''}>
        <span class="ob-provider-head">${renderProviderIcon(item)}<strong>${esc(item.name)}</strong></span>
        <small>${esc(detected ? '已登录 · 直接复用' : item.subtitle)}</small>
      </button>`;
    }).join('')}</div>`;

    let formBody = '';
    if (def.kind === 'codex' || def.kind === 'grok') {
      const hasLocal = def.kind === 'codex' ? hasLocalCodex : hasLocalGrok;
      const subLabel = def.kind === 'codex' ? 'Codex' : 'Grok';
      const waiting = ob.oauthState && ['starting', 'waiting'].includes(ob.oauthState.status);
      if (waiting) {
        formBody = `<div class="ob-oauth-box">
          <small>${ob.oauthState.status === 'starting' ? '正在获取授权信息…' : '请在打开的浏览器页面中完成登录'}</small>
          ${ob.oauthState.userCode ? `<div class="ob-device-code">${esc(ob.oauthState.userCode)}</div>` : ''}
          <div class="ob-oauth-actions">
            ${ob.oauthState.verificationUri ? `<a class="ob-primary-btn" href="${esc(ob.oauthState.verificationUri)}" target="_blank" rel="noopener noreferrer">打开登录页面</a>` : ''}
            <button type="button" class="ob-secondary-btn" data-ob-action="cancel-oauth">取消</button>
          </div>
        </div>`;
      } else if (!ob.localLoaded) {
        formBody = `<div class="ob-oauth-box">
          <small class="ob-detecting"><span class="ob-spinner"></span>正在检测本机 ${subLabel} 登录态…</small>
        </div>`;
      } else if (hasLocal) {
        formBody = `<div class="ob-oauth-box is-detected">
          <div class="ob-oauth-detected-head">
            <strong>检测到本机已有 ${subLabel} 订阅</strong>
            <small>直接复用本机登录态，下一步可按需选择工作引擎</small>
          </div>
          <div class="ob-oauth-actions">
            <button type="button" class="ob-primary-btn" data-ob-action="import-local" data-kind="${esc(def.kind)}" ${ob.busy ? 'disabled' : ''}>
              ${ob.busy && ob.phase !== 'idle' ? '<span class="ob-spinner"></span>正在接入…' : '复用并继续'}
            </button>
            <button type="button" class="ob-secondary-btn" data-ob-action="start-sub-oauth" data-kind="${esc(def.kind)}" ${ob.busy ? 'disabled' : ''}>改用其他账号</button>
          </div>
        </div>`;
      } else {
        formBody = `<div class="ob-oauth-box">
          <small>未检测到本机 ${subLabel} 登录，你可以登录 ${subLabel} 订阅账号，或在上方改用 DeepSeek / OpenAI / Anthropic / 自定义 API Key。</small>
          <div class="ob-oauth-actions">
            <button type="button" class="ob-primary-btn" data-ob-action="start-sub-oauth" data-kind="${esc(def.kind)}" ${ob.busy ? 'disabled' : ''}>登录 ${subLabel} 订阅</button>
            <button type="button" class="ob-secondary-btn" data-ob-action="redetect-local" ${ob.busy || ob.localLoading ? 'disabled' : ''}>重新检测</button>
          </div>
        </div>`;
      }
    } else {
      const isCustom = def.id === 'openai-compatible';
      const datalistId = 'ob-model-choices';
      formBody = `<form class="ob-form" id="ob-model-form">
        ${isCustom ? `
          <label class="ob-field"><span>API 地址</span><input name="baseUrl" type="url" required value="${esc(ob.draft.baseUrl)}" placeholder="https://api.example.com/v1" autocomplete="off" spellcheck="false"></label>
          <label class="ob-field"><span>接口协议</span><select name="api">
            <option value="openai-completions" ${ob.draft.api === 'openai-completions' ? 'selected' : ''}>OpenAI Chat Completions</option>
            <option value="openai-responses" ${ob.draft.api === 'openai-responses' ? 'selected' : ''}>OpenAI Responses</option>
            <option value="anthropic-messages" ${ob.draft.api === 'anthropic-messages' ? 'selected' : ''}>Anthropic Messages</option>
          </select></label>
        ` : ''}
        <label class="ob-field">
          <span>API Key${isCustom ? '（本机服务无需密钥可勾选下方）' : ''}</span>
          <input name="apiKey" type="password" ${!isCustom || !ob.draft.allowNoKey ? 'required' : ''} value="${esc(ob.draft.apiKey)}" placeholder="粘贴你的 ${esc(def.name)} API Key" autocomplete="new-password" spellcheck="false">
        </label>
        <label class="ob-field">
          <span>默认模型</span>
          <input name="model" list="${datalistId}" required value="${esc(ob.draft.model)}" placeholder="填写或选择模型 ID" autocomplete="off" spellcheck="false">
          <datalist id="${datalistId}">${choices.map(m => `<option value="${esc(m.id)}">${esc(m.name || m.id)}</option>`).join('')}</datalist>
        </label>
        ${isCustom ? `<label class="ob-checkbox"><input type="checkbox" name="allowNoKey" ${ob.draft.allowNoKey ? 'checked' : ''}>此服务无需 API Key（例如本机 Ollama / LM Studio）</label>` : `
          <details class="ob-advanced">
            <summary>自定义代理地址或协议</summary>
            <div class="ob-advanced-body">
              <label class="ob-field"><span>API 地址</span><input name="baseUrl" type="url" value="${esc(ob.draft.baseUrl)}" placeholder="${esc(def.baseUrl)}"></label>
              <label class="ob-field"><span>接口协议</span><select name="api">
                <option value="openai-completions" ${ob.draft.api === 'openai-completions' ? 'selected' : ''}>OpenAI Chat Completions</option>
                <option value="openai-responses" ${ob.draft.api === 'openai-responses' ? 'selected' : ''}>OpenAI Responses</option>
                <option value="anthropic-messages" ${ob.draft.api === 'anthropic-messages' ? 'selected' : ''}>Anthropic Messages</option>
              </select></label>
            </div>
          </details>
        `}
        <div class="ob-actions">
          <span style="font-size:12px;color:var(--muted)">密钥仅保存在你这台电脑本地</span>
          <button type="submit" class="ob-primary-btn" ${ob.busy ? 'disabled' : ''}>
            ${ob.phase === 'testing' ? '<span class="ob-spinner"></span>正在检测…' : ob.phase === 'saving' ? '<span class="ob-spinner"></span>正在保存…' : '接通并进入'}
          </button>
        </div>
      </form>`;
    }

    const statusBar = ob.statusText
      ? `<div class="ob-status ${ob.phase === 'success' ? 'is-ok' : ob.phase === 'error' ? 'is-error' : 'is-info'}" role="status">
          ${ob.phase === 'testing' || ob.phase === 'saving' || ob.phase === 'oauth' ? '<span class="ob-spinner"></span>' : ''}
          <span>${esc(ob.statusText)}</span>
        </div>`
      : '';

    return `
      <div class="ob-window-bar">
        <span class="ob-window-brand"><span data-ob-brand-text>Summon Bot</span> <span class="ob-step-dots"><span class="ob-step-dot is-active"></span><span class="ob-step-dot"></span><span class="ob-step-dot"></span></span></span>
        <div class="ob-window-controls">${ob.preview ? '<button type="button" class="ob-ghost-pill" data-ob-action="close-preview">退出预览</button>' : ''}</div>
      </div>
      <div class="ob-model-scroll">
        <header class="ob-hero">
          <div class="ob-hero-face ${faceClass}">${avatarSvg('bot-default-eggbot-local', 60, faceState)}</div>
          <h1>点亮你的第一个 AI</h1>
          <p>选择本机订阅或任意模型 API，接通后即可直接建群开工。</p>
        </header>
        ${previewActiveBanner}
        ${providerGrid}
        ${formBody}
        ${statusBar}
      </div>
    `;
  }

  function renderEngineStage() {
    const faceState = ob.busy ? 'work' : 'idle';
    const selectedEngine = ob.engines.find(item => item.id === ob.selectedEngineId) || null;
    const modelHint = ob.activeModelLabel ? `已接通 ${ob.activeModelLabel}。` : '';
    const statusBar = ob.statusText
      ? `<div class="ob-status ${ob.phase === 'error' ? 'is-error' : 'is-info'}" role="status">
          ${ob.busy ? '<span class="ob-spinner"></span>' : ''}
          <span>${esc(ob.statusText)}</span>
        </div>`
      : '';

    const engineCards = !ob.enginesLoaded
      ? `<div class="ob-oauth-box"><small class="ob-detecting"><span class="ob-spinner"></span>正在探测本机工作引擎…</small></div>`
      : `<div class="ob-engine-list" role="radiogroup" aria-label="选择工作引擎">
          ${ob.engines.map(engine => {
            const selected = ob.selectedEngineId === engine.id;
            const isMatched = Boolean(ob.suggestedEngineId && ob.suggestedEngineId === engine.id);
            return `<button type="button" role="radio" aria-checked="${selected}" class="ob-engine-card ${selected ? 'is-selected' : ''}" data-ob-action="pick-engine" data-engine="${esc(engine.id)}" ${ob.busy ? 'disabled' : ''}>
              <span class="ob-engine-radio" aria-hidden="true"></span>
              <span class="ob-engine-body">
                <span class="ob-engine-head">
                  <span class="ob-engine-title">${renderEngineIcon(engine)}<strong>${esc(engine.name)}</strong></span>
                  <span class="ob-engine-tags">
                    ${isMatched ? '<span class="ob-engine-tag is-match">与当前模型匹配</span>' : ''}
                    <span class="ob-engine-tag ${engine.installed ? 'is-detected' : ''}">${engine.installed ? '本机已检测到' : '未检测到 CLI'}</span>
                  </span>
                </span>
                ${engine.summary ? `<p class="ob-engine-summary">${esc(engine.summary)}</p>` : ''}
                ${engine.command ? `<span class="ob-engine-cmd">命令：<code>${esc(engine.command)}</code>${engine.detected_path ? ` · ${esc(engine.detected_path)}` : ''}</span>` : ''}
              </span>
            </button>`;
          }).join('')}
          <button type="button" role="radio" aria-checked="${ob.selectedEngineId === 'none'}" class="ob-engine-card is-skip ${ob.selectedEngineId === 'none' ? 'is-selected' : ''}" data-ob-action="pick-engine" data-engine="none" ${ob.busy ? 'disabled' : ''}>
            <span class="ob-engine-radio" aria-hidden="true"></span>
            <span class="ob-engine-body">
              <span class="ob-engine-head">
                <span class="ob-engine-title"><strong>暂不接入工作引擎</strong></span>
                <span class="ob-engine-tags"><span class="ob-engine-tag">仅使用对话模型</span></span>
              </span>
              <p class="ob-engine-summary">跳过 CLI 工作引擎自检，直接进入工作台建群；后续随时可在「设置 → 模型与引擎」中启用与自检。</p>
            </span>
          </button>
        </div>`;

    const ctaLabel = ob.busy
      ? `<span class="ob-spinner"></span>${selectedEngine ? '正在启动自检…' : '正在进入…'}`
      : selectedEngine
        ? `对接并自检 ${esc(selectedEngine.name)} →`
        : '直接进入工作台 →';

    return `
      <div class="ob-window-bar">
        <span class="ob-window-brand"><span data-ob-brand-text>Summon Bot · 选择工作引擎</span> <span class="ob-step-dots"><span class="ob-step-dot is-done"></span><span class="ob-step-dot is-active"></span><span class="ob-step-dot"></span></span></span>
        <div class="ob-window-controls">${ob.preview ? '<button type="button" class="ob-ghost-pill" data-ob-action="close-preview">退出预览</button>' : ''}</div>
      </div>
      <div class="ob-model-scroll">
        <header class="ob-hero">
          <div class="ob-hero-face">${avatarSvg('bot-default-eggbot-local', 56, faceState)}</div>
          <h1>选择要对接的工作引擎</h1>
          <p>${esc(modelHint)}可按需挑选一个本机 CLI 工作引擎做环境自检，或暂不接入直接开工。</p>
        </header>
        ${engineCards}
        ${statusBar}
        <div class="ob-actions">
          <button type="button" class="ob-secondary-btn" data-ob-action="redetect-engines" ${ob.busy || ob.enginesLoading ? 'disabled' : ''}>重新检测</button>
          <button type="button" class="ob-primary-btn" data-ob-action="confirm-engine" ${ob.busy || !ob.enginesLoaded ? 'disabled' : ''}>${ctaLabel}</button>
        </div>
      </div>
    `;
  }

  function formatClock(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function isAutoWakeMessage(msg) {
    return Boolean(msg && ob.wakeMessageId && msg.id === ob.wakeMessageId);
  }

  function friendlyProgressText(raw, { hasAck = false, hasSessions = false } = {}) {
    const text = String(raw || '').replace(/\s+/g, ' ').trim();
    const fallback = hasSessions ? '正在整理自检结果…' : hasAck ? '正在检查本机环境与登录状态…' : '正在唤醒 Summon 自检工作引擎…';
    if (!text || text.length > 32) return fallback;
    return text;
  }

  function botStageSnapshot() {
    const botId = ob.botId;
    const wakeMsg = ob.botMessages.find(isAutoWakeMessage) || null;
    const wakeIdx = wakeMsg ? ob.botMessages.indexOf(wakeMsg) : -1;
    const relevant = (wakeIdx >= 0 ? ob.botMessages.slice(wakeIdx + 1) : ob.botMessages)
      .filter(m => {
        if (isAutoWakeMessage(m)) return false;
        const sender = m.senderId || m.author?.id;
        return !botId || sender === botId || sender === 'user';
      });
    const botSessions = (ob.botExecutions || []).filter(e =>
      e.kind === 'session' && (!botId || (e.execution_actor?.id || e.bot_id) === botId)
    );
    const activeActivity = (ob.botActivities || []).find(a => !botId || a.bot_id === botId);
    const liveExec = botSessions.find(e => LIVE_STATUSES.has(e.status)) || null;
    const pendingExec = liveExec && ['needs_input', 'awaiting_input'].includes(liveExec.status) ? liveExec : null;
    const pendingPromptMsg = [...relevant].reverse().find(m => m.prompt && !m.prompt_response);
    const hasBotReply = relevant.some(m => (m.senderId || m.author?.id) === botId && (m.content || '').trim());
    const hasAck = Boolean(
      wakeMsg?.acks?.some(a => !botId || a.botId === botId) ||
      botSessions.length ||
      activeActivity ||
      hasBotReply
    );
    const ackAt = wakeMsg?.acks?.find(a => !botId || a.botId === botId)?.at || null;
    const isWorking = Boolean(activeActivity || (liveExec && !pendingExec));
    const isReady = hasBotReply && !isWorking && !pendingExec && !pendingPromptMsg;
    const selectedEngine = ob.engineId ? (ob.engines || []).find(item => item.id === ob.engineId) : null;
    const hasCompletedExec = botSessions.some(e => e.status === 'completed');
    const hasFailedExec = botSessions.some(e => ['failed', 'error', 'unknown', 'unsupported'].includes(e.status));
    const engineUnavailable = Boolean(selectedEngine && (selectedEngine.enabled === false || (selectedEngine.installed === false && !hasCompletedExec)));
    const hasError = isReady && (hasFailedExec || engineUnavailable);
    const progressText = pendingExec
      ? (pendingExec.pending_requests?.[0]?.question || '等待你的确认或输入')
      : friendlyProgressText(activeActivity?.text, { hasAck, hasSessions: botSessions.length > 0 });
    return { wakeMsg, relevant, botSessions, activeActivity, liveExec, pendingExec, pendingPromptMsg, hasBotReply, hasAck, ackAt, isWorking, isReady, hasError, progressText };
  }

  function recordBotProgressSnapshot() {
    const botId = ob.botId;
    const now = Date.now();
    const wakeMsg = ob.botMessages.find(isAutoWakeMessage);
    const baseTs = wakeMsg?.createdAt ? Date.parse(wakeMsg.createdAt) : (ob.botStartedAt || now);
    if (wakeMsg?.createdAt && Number.isFinite(baseTs)) {
      ob.botStartedAt = baseTs;
    }
    const sessions = (ob.botExecutions || []).filter(e =>
      e.kind === 'session' && (!botId || (e.execution_actor?.id || e.bot_id) === botId)
    );
    sessions.forEach((exec, idx) => {
      if (!exec.id || ob.botExecSeenAt.has(exec.id)) return;
      const parsed = Date.parse(exec.started_at || exec.created_at || '');
      if (Number.isFinite(parsed)) {
        ob.botExecSeenAt.set(exec.id, parsed);
      } else if (!LIVE_STATUSES.has(exec.status)) {
        // Already completed before first poll (e.g. after reload): place right after wake, before final reply
        ob.botExecSeenAt.set(exec.id, baseTs + 1000 + idx * 1000);
      } else {
        ob.botExecSeenAt.set(exec.id, now + idx);
      }
    });
  }

  function buildBotFeedItems(snap, label, avatarId) {
    const items = [];
    const makeBotAvatar = () => avatarSvg(avatarId, 28, 'idle', { staticOnly: true });
    const startedTs = snap.wakeMsg?.createdAt ? Date.parse(snap.wakeMsg.createdAt) : (ob.botStartedAt || Date.now());
    const startedClock = formatClock(startedTs);

    // 1. Friendly kickoff bubble on the user side
    items.push({
      key: 'kickoff',
      sig: `kickoff:${label}:${startedClock}`,
      html: `<div class="ob-chat-row is-user">
        <div class="ob-chat-col">
          <div class="ob-chat-meta"><span>你</span><span>${esc(startedClock)}</span></div>
          <div class="ob-bubble is-user">开始对接本机 <strong>${esc(label)}</strong> 并执行环境自检</div>
        </div>
      </div>`,
    });

    // 2. Immediate Bot acknowledgement bubble once Bot wakes / acks
    if (snap.hasAck) {
      const ackTime = snap.ackAt || startedTs;
      const ackClock = formatClock(ackTime);
      items.push({
        key: 'ack',
        sig: `ack:${label}:${ackClock}`,
        html: `<div class="ob-chat-row is-bot">
          <div class="ob-chat-avatar">${makeBotAvatar()}</div>
          <div class="ob-chat-col">
            <div class="ob-chat-meta"><strong>${esc(label)}</strong><span>${esc(ackClock)}</span></div>
            <div class="ob-bubble is-bot">收到，开始检查本机环境与登录状态。</div>
          </div>
        </div>`,
      });
    }

    // 3. Chronological stream of real exec step cards and real room messages (no ephemeral activity duplicates)
    const timeline = [];
    for (const exec of snap.botSessions) {
      const ts = ob.botExecSeenAt.get(exec.id) || Date.parse(exec.started_at || exec.created_at || '') || startedTs + 1;
      timeline.push({ kind: 'exec', ts, id: exec.id, data: exec });
    }
    for (const msg of snap.relevant) {
      const ts = Date.parse(msg.createdAt || '') || Date.now();
      timeline.push({ kind: 'msg', ts, id: msg.id, data: msg });
    }
    timeline.sort((a, b) => a.ts - b.ts);

    for (const entry of timeline) {
      if (entry.kind === 'exec') {
        const exec = entry.data;
        const isLive = LIVE_STATUSES.has(exec.status);
        const isNeedsInput = ['needs_input', 'awaiting_input'].includes(exec.status);
        const isFailed = ['failed', 'error', 'cancelled', 'stopped'].includes(exec.status);
        const stateLabel = isNeedsInput ? '等待确认' : isLive ? '执行中' : isFailed ? '异常' : '已完成';
        const stateClass = isNeedsInput ? 'is-warn' : isLive ? 'is-live' : isFailed ? 'is-err' : 'is-done';
        const title = exec.work_summary || '执行本机自检任务';
        const reqs = isNeedsInput && exec.pending_requests?.length ? exec.pending_requests : [];
        const clock = formatClock(entry.ts);
        const sig = `exec:${exec.id}:${exec.status}:${title}:${reqs.length}:${clock}`;
        items.push({
          key: `exec:${exec.id}`,
          sig,
          html: `<div class="ob-chat-row is-bot">
            <div class="ob-chat-avatar">${makeBotAvatar()}</div>
            <div class="ob-chat-col">
              <div class="ob-chat-meta"><strong>${esc(label)}</strong><span>${esc(clock)}</span></div>
              <div class="ob-step-bubble ${stateClass}">
                <div class="ob-step-head">
                  <span class="ob-step-pill ${stateClass}">
                    ${isLive && !isNeedsInput ? '<span class="ob-spinner"></span>' : isFailed ? '!' : isNeedsInput ? '?' : '✓'}
                    ${esc(stateLabel)}
                  </span>
                  <span class="ob-step-title">${esc(title)}</span>
                </div>
                ${reqs.map(req => `
                  <div class="ob-step-prompt">
                    ${req.question ? `<div>${esc(req.question)}</div>` : ''}
                    ${req.choices?.length ? `<div class="ob-prompt-choices">${req.choices.map(c => `
                      <button type="button" class="ob-secondary-btn" data-ob-action="reply-exec-req" data-exec-id="${esc(exec.execution_ref?.id || exec.id)}" data-req-id="${esc(req.request_id || '')}" data-val="${esc(c.id)}">${esc(c.label || c.id)}</button>`).join('')}</div>` : ''}
                    ${req.plain_text ? `<form class="ob-inline-reply" data-ob-exec-reply="${esc(exec.execution_ref?.id || exec.id)}" data-req-id="${esc(req.request_id || '')}">
                      <input name="val" type="text" placeholder="输入回复…" autocomplete="off">
                      <button type="submit" class="ob-primary-btn">提交</button>
                    </form>` : ''}
                  </div>`).join('')}
              </div>
            </div>
          </div>`,
        });
        continue;
      }

      if (entry.kind === 'msg') {
        const msg = entry.data;
        const isUser = (msg.senderId || msg.author?.id) === 'user';
        const bodyHtml = renderSimpleMarkdown(msg.content);
        const hasPendingPrompt = Boolean(msg.prompt && !msg.prompt_response);
        if (!bodyHtml && !hasPendingPrompt) continue;
        let promptHtml = '';
        if (hasPendingPrompt) {
          const p = msg.prompt;
          if (p.kind === 'secret') {
            promptHtml = `<div class="ob-prompt-card">
              <strong>${esc(p.title || '需要安全录入凭据')}</strong>
              ${p.description ? `<div style="font-size:12.5px;color:var(--muted)">${esc(p.description)}</div>` : ''}
              <div><button type="button" class="ob-primary-btn" data-ob-action="open-secret-prompt" data-msg-id="${esc(msg.id)}">${esc(p.submit_label || '打开隐私输入窗')}</button></div>
            </div>`;
          } else {
            const q = p.questions?.[0];
            const opts = q?.options || [];
            promptHtml = `<div class="ob-prompt-card">
              <strong>${esc(p.title || q?.label || '请确认')}</strong>
              ${opts.length ? `<div class="ob-prompt-choices">${opts.map(opt => `
                <button type="button" class="ob-secondary-btn" data-ob-action="reply-prompt-opt" data-msg-id="${esc(msg.id)}" data-label="${esc(opt.label)}">${esc(opt.label)}</button>`).join('')}</div>` : ''}
            </div>`;
          }
        }
        const clock = formatClock(entry.ts);
        const sig = `msg:${msg.id}:${msg.content || ''}:${hasPendingPrompt ? 'p1' : 'p0'}:${clock}`;
        items.push({
          key: `msg:${msg.id}`,
          sig,
          html: `<div class="ob-chat-row ${isUser ? 'is-user' : 'is-bot'}">
            ${isUser ? '' : `<div class="ob-chat-avatar">${makeBotAvatar()}</div>`}
            <div class="ob-chat-col">
              <div class="ob-chat-meta"><strong>${esc(isUser ? '你' : label)}</strong><span>${esc(clock)}</span></div>
              ${bodyHtml ? `<div class="ob-bubble ${isUser ? 'is-user' : 'is-bot'}">${bodyHtml}</div>` : ''}
              ${promptHtml}
            </div>
          </div>`,
        });
      }
    }

    // 4. Final prominent Bot CTA bubble when docking completes (or clear error + retry card if abnormal!)
    if (snap.isReady) {
      const doneClock = formatClock(Date.now());
      if (snap.hasError) {
        items.push({
          key: 'final-cta',
          sig: `final-err:${label}:${ob.botSending ? '1' : '0'}`,
          html: `<div class="ob-chat-row is-bot">
            <div class="ob-chat-avatar">${makeBotAvatar()}</div>
            <div class="ob-chat-col ob-chat-col-wide">
              <div class="ob-chat-meta"><strong>${esc(label)}</strong><span>${esc(doneClock)}</span></div>
              <div class="ob-final-cta-bubble is-error">
                <div class="ob-final-cta-copy">
                  <strong>自检发现异常，尚未完全就绪</strong>
                  <p>请根据上方提示处理后重新自检，也可以稍后在工作台内继续排查。</p>
                </div>
                <div class="ob-final-cta-actions">
                  <button type="button" class="ob-hero-cta-btn" data-ob-action="retry-bot-check" ${ob.botSending ? 'disabled' : ''}>
                    ${ob.botSending ? '<span class="ob-spinner"></span>正在重新发起自检…' : '重新自检'}
                  </button>
                  <button type="button" class="ob-text-link-btn" data-ob-action="finish-to-main">稍后处理，先进入工作台</button>
                </div>
              </div>
            </div>
          </div>`,
        });
      } else {
        items.push({
          key: 'final-cta',
          sig: `final-ok:${label}`,
          html: `<div class="ob-chat-row is-bot">
            <div class="ob-chat-avatar">${makeBotAvatar()}</div>
            <div class="ob-chat-col ob-chat-col-wide">
              <div class="ob-chat-meta"><strong>${esc(label)}</strong><span>${esc(doneClock)}</span></div>
              <div class="ob-final-cta-bubble">
                <div class="ob-final-cta-copy">
                  <strong>一切就绪，随时可以开工！</strong>
                  <p>点下方按钮展开完整工作台，立刻创建你的第一个群聊。</p>
                </div>
                <button type="button" class="ob-hero-cta-btn" data-ob-action="finish-to-main">进入工作台，开始建群 →</button>
              </div>
            </div>
          </div>`,
        });
      }
    }

    return items;
  }

  function engineDisplayName() {
    if (ob.engineName) return ob.engineName;
    if (ob.engineId === 'agy') return 'Antigravity (AGY)';
    if (ob.engineId === 'opencode') return 'OpenCode (ACP)';
    if (ob.engineId === 'grok-build') return 'Grok Build';
    if (ob.engineId === 'claude-code') return 'Claude Code';
    return 'Codex';
  }

  function mountBotStage(stage) {
    const engineLabel = engineDisplayName();
    const avatarId = ob.botId || 'bot-lead-room-default-bot-maintenance';
    stage.dataset.mountedStage = 'bot';
    stage.innerHTML = `
      <div class="ob-window-bar">
        <span class="ob-window-brand"><span data-ob-brand-text>Summon Bot · 接入 ${esc(engineLabel)}</span> <span class="ob-step-dots"><span class="ob-step-dot is-done"></span><span class="ob-step-dot is-done"></span><span class="ob-step-dot is-active"></span></span></span>
        <div class="ob-window-controls">
          <button type="button" class="ob-ghost-pill" data-ob-action="switch-engine">切换引擎</button>
          <button type="button" class="ob-ghost-pill" data-ob-action="${ob.preview ? 'close-preview' : 'finish-to-main'}">${ob.preview ? '退出预览' : '跳过进入'}</button>
        </div>
      </div>
      <div class="ob-bot-shell">
        <div class="ob-bot-header">
          <div class="ob-bot-identity">
            <div data-ob-bot-avatar>${avatarSvg(avatarId, 44, 'work', { key: `ob-header:${avatarId}` })}</div>
            <div class="ob-bot-titles">
              <h2 data-ob-bot-title>正在对接 ${esc(engineLabel)} 工作引擎</h2>
              <p data-ob-bot-subtitle>自动检测本机 CLI 环境与登录状态，完成后即可建群开工</p>
            </div>
          </div>
          <span class="ob-bot-badge is-live" data-ob-badge>
            <span class="ob-live-dot" data-ob-live-dot></span>
            <span data-ob-badge-text>对接中 00:00</span>
          </span>
        </div>
        <div class="ob-bot-feed" id="ob-bot-feed"></div>
        <div class="ob-bot-live-bar" data-ob-live-bar>
          <span class="ob-bot-live-left">
            <span class="ob-spinner" style="color:var(--ob-accent)"></span>
            <span class="ob-bot-live-text" data-ob-live-text>正在唤醒 Summon 自检工作引擎…</span>
          </span>
          <span class="ob-bot-timer" data-ob-live-timer>00:00</span>
        </div>
      </div>
    `;
    window.SummonAvatars?.hydrate?.(stage);
  }

  function patchBotStage(stage) {
    if (stage.dataset.mountedStage !== 'bot') {
      mountBotStage(stage);
    }
    const snap = botStageSnapshot();
    const engineLabel = engineDisplayName();
    const label = ob.botName || 'Summon';
    const avatarId = ob.botId || 'bot-lead-room-default-bot-maintenance';
    const elapsed = formatElapsed(Date.now() - (ob.botStartedAt || Date.now()));

    const brandEl = stage.querySelector('[data-ob-brand-text]');
    const nextBrand = `Summon Bot · 接入 ${engineLabel}`;
    if (brandEl && brandEl.textContent !== nextBrand) brandEl.textContent = nextBrand;

    const titleEl = stage.querySelector('[data-ob-bot-title]');
    const nextTitle = snap.hasError ? `${engineLabel} 自检异常` : snap.isReady ? `${engineLabel} 工作引擎已就绪` : `正在对接 ${engineLabel} 工作引擎`;
    if (titleEl && titleEl.textContent !== nextTitle) titleEl.textContent = nextTitle;

    const subEl = stage.querySelector('[data-ob-bot-subtitle]');
    const nextSub = snap.hasError
      ? '自检过程中发现问题，请查看下方报错并重试'
      : snap.isReady
        ? '本机环境与接入验证已全部通过，可以直接建群开始工作'
        : '自动检测本机环境与登录状态，完成后即可建群开工';
    if (subEl && subEl.textContent !== nextSub) subEl.textContent = nextSub;

    const avatarWrap = stage.querySelector('[data-ob-bot-avatar]');
    const avatarState = snap.hasError ? 'failed' : snap.isWorking ? 'work' : snap.isReady ? 'done' : 'idle';
    const avatarKey = `${avatarId}:${avatarState}`;
    if (avatarWrap && avatarWrap.dataset.avatarKey !== avatarKey) {
      avatarWrap.dataset.avatarKey = avatarKey;
      avatarWrap.innerHTML = avatarSvg(avatarId, 44, avatarState, { key: `ob-header:${avatarId}` });
      window.SummonAvatars?.hydrate?.(avatarWrap);
    }

    const badgeEl = stage.querySelector('[data-ob-badge]');
    const badgeDot = stage.querySelector('[data-ob-live-dot]');
    const badgeTextEl = stage.querySelector('[data-ob-badge-text]');
    const needsAction = Boolean(!snap.isReady && !snap.hasError && (snap.pendingExec || snap.pendingPromptMsg));
    const nextBadgeText = snap.hasError
      ? '自检异常'
      : snap.isReady
        ? '已就绪 ✓'
        : needsAction
          ? '需要你确认'
          : `对接中 ${elapsed}`;
    if (badgeEl) {
      badgeEl.classList.toggle('is-err', snap.hasError);
      badgeEl.classList.toggle('is-done', snap.isReady && !snap.hasError);
      badgeEl.classList.toggle('is-warn', needsAction);
      badgeEl.classList.toggle('is-live', !snap.isReady && !needsAction);
      if (needsAction) badgeEl.dataset.obAction = 'focus-pending';
      else delete badgeEl.dataset.obAction;
    }
    if (badgeDot) badgeDot.hidden = snap.isReady;
    if (badgeTextEl && badgeTextEl.textContent !== nextBadgeText) badgeTextEl.textContent = nextBadgeText;

    const liveBar = stage.querySelector('[data-ob-live-bar]');
    const liveTextEl = stage.querySelector('[data-ob-live-text]');
    const liveTimerEl = stage.querySelector('[data-ob-live-timer]');
    // Only show bottom spinner bar when no exec step card is currently spinning in the feed (never two spinners at once).
    const showLiveBar = !snap.isReady && !snap.pendingExec && !snap.pendingPromptMsg && !snap.liveExec;
    if (liveBar) liveBar.hidden = !showLiveBar;
    if (liveTextEl && liveTextEl.textContent !== snap.progressText) liveTextEl.textContent = snap.progressText;
    if (liveTimerEl && liveTimerEl.textContent !== elapsed) liveTimerEl.textContent = elapsed;

    // Incremental diff of #ob-bot-feed so existing bubbles NEVER flicker or re-animate!
    const feed = stage.querySelector('#ob-bot-feed');
    if (!feed) return;
    const wasNearBottom = (feed.scrollHeight - feed.scrollTop - feed.clientHeight) < 60;
    const nextItems = buildBotFeedItems(snap, label, avatarId);
    const nextKeySet = new Set(nextItems.map(item => item.key));
    const existingByKey = new Map();
    for (const child of [...feed.children]) {
      const key = child.dataset.feedKey;
      if (!key || !nextKeySet.has(key)) {
        child.remove();
      } else {
        existingByKey.set(key, child);
      }
    }

    let appended = false;
    nextItems.forEach((item, idx) => {
      let node = existingByKey.get(item.key);
      if (!node) {
        node = document.createElement('div');
        node.className = 'ob-feed-item is-enter';
        node.dataset.feedKey = item.key;
        node.dataset.feedSig = item.sig;
        node.innerHTML = item.html;
        appended = true;
      } else if (node.dataset.feedSig !== item.sig) {
        node.dataset.feedSig = item.sig;
        node.classList.remove('is-enter');
        node.innerHTML = item.html;
      }
      const currentAtIdx = feed.children[idx];
      if (currentAtIdx !== node) {
        feed.insertBefore(node, currentAtIdx || null);
      }
    });

    if (appended || wasNearBottom) {
      feed.scrollTop = feed.scrollHeight;
    }
  }

  function render() {
    const root = document.getElementById('summon-onboarding-root');
    if (!root) return;
    const stage = root.querySelector('#ob-stage');
    if (!stage) return;
    root.classList.toggle('is-stage-bot', ob.stage === 'bot');
    if (ob.stage === 'bot') {
      patchBotStage(stage);
      return;
    }
    if (ob.stage === 'engine') {
      stage.dataset.mountedStage = 'engine';
      stage.innerHTML = renderEngineStage();
      window.SummonAvatars?.hydrate?.(stage);
      return;
    }
    stage.dataset.mountedStage = 'model';
    stage.innerHTML = renderModelStage();
    window.SummonAvatars?.hydrate?.(stage);
  }

  async function pollBotStage() {
    if (!ob.open || ob.stage !== 'bot' || ob.preview || ob.botRefreshPending) return;
    const api = ob.callbacks?.api;
    if (!api) return;
    ob.botRefreshPending = true;
    try {
      const [roomRes, execRes] = await Promise.all([
        api(`/api/rooms/${encodeURIComponent(ob.roomId)}/messages`).catch(() => null),
        api(`/api/executions?room=${encodeURIComponent(ob.roomId)}`).catch(() => null),
      ]);
      if (!ob.open || ob.stage !== 'bot') return;
      if (roomRes) {
        ob.botMessages = roomRes.messages || [];
        ob.botActivities = roomRes.activities || [];
      }
      if (execRes) {
        ob.botExecutions = execRes.items || [];
      }
      recordBotProgressSnapshot();
      render();
    } finally {
      ob.botRefreshPending = false;
    }
  }

  function startBotWatchers() {
    stopBotWatchers();
    void pollBotStage();
    ob.botPollTimer = setInterval(() => void pollBotStage(), 1800);
    ob.botTickTimer = setInterval(() => {
      if (!ob.open || ob.stage !== 'bot') return;
      const elapsed = formatElapsed(Date.now() - (ob.botStartedAt || Date.now()));
      const snap = botStageSnapshot();
      const badgeEl = document.querySelector('[data-ob-badge-text]');
      if (badgeEl && !snap.isReady && !snap.pendingExec && !snap.pendingPromptMsg) {
        badgeEl.textContent = `对接中 ${elapsed}`;
      }
      const timerEl = document.querySelector('[data-ob-live-timer]');
      if (timerEl && !snap.isReady) {
        timerEl.textContent = elapsed;
      }
    }, 1000);
  }

  async function morphToEngineStage({ suggestedEngineId = null, preview = false } = {}) {
    stopOAuthPoll();
    stopBotWatchers();
    ob.stage = 'engine';
    ob.busy = false;
    ob.phase = 'idle';
    ob.statusText = '';
    ob.suggestedEngineId = suggestedEngineId || null;
    ob.userPickedEngine = false;
    ob.enginesLoaded = false;
    const stageEl = document.querySelector('#ob-stage');
    if (stageEl) delete stageEl.dataset.mountedStage;
    if (window.SummonDesktop && !preview) {
      try { history.replaceState(null, '', '/?onboarding_window=engine'); } catch {}
    }
    render();
    void window.SummonDesktop?.morphWindow?.('model', { duration: 360 });
    await loadEngines({ force: true });
  }

  async function handleConfirmEngine() {
    if (ob.busy || !ob.enginesLoaded) return;
    const chosenId = ob.selectedEngineId && ob.selectedEngineId !== 'none' ? ob.selectedEngineId : null;
    if (!chosenId) {
      if (ob.preview) {
        await transitionToMainNewGroup({ preview: true });
        return;
      }
      const api = ob.callbacks?.api;
      if (!api) return;
      ob.busy = true;
      ob.phase = 'saving';
      ob.statusText = '正在进入工作台…';
      render();
      try {
        await api('/api/onboarding/start', 'POST', { skipEngine: true });
        await transitionToMainNewGroup({ preview: false, skipFinish: true });
      } catch (error) {
        ob.busy = false;
        ob.phase = 'error';
        ob.statusText = error.message || '无法进入工作台，请重试。';
        render();
      }
      return;
    }

    const chosen = ob.engines.find(item => item.id === chosenId);
    const engineName = chosen?.name || chosenId;
    if (ob.preview) {
      await morphToBotStage({
        botId: 'bot-lead-room-default-bot-maintenance',
        botName: 'Summon',
        engineId: chosenId,
        engineName,
        preview: true,
      });
      return;
    }
    const api = ob.callbacks?.api;
    if (!api) return;
    ob.busy = true;
    ob.phase = 'saving';
    ob.statusText = `正在启动 ${engineName} 环境自检…`;
    render();
    try {
      const started = await api('/api/onboarding/start', 'POST', { checkEngine: chosenId });
      if (started?.status === 'configuring_bot' && started.botId) {
        await morphToBotStage({
          botId: started.botId,
          botName: started.botName || 'Summon',
          engineId: started.engineId || chosenId,
          engineName: started.engineName || started.engine?.name || engineName,
          roomId: started.roomId || SUMMON_ROOM_ID,
          wakeMessageId: started.wakeMessageId || null,
        });
      } else {
        await transitionToMainNewGroup({ preview: false, skipFinish: true });
      }
    } catch (error) {
      ob.busy = false;
      ob.phase = 'error';
      ob.statusText = error.message || `无法启动 ${engineName} 自检，请重试。`;
      render();
    }
  }

  async function handleSwitchEngine() {
    if (ob.busy || ob.morphing) return;
    stopBotWatchers();
    if (ob.preview) {
      await morphToEngineStage({ suggestedEngineId: ob.suggestedEngineId, preview: true });
      return;
    }
    const api = ob.callbacks?.api;
    const started = api ? await api('/api/onboarding/start', 'POST', { chooseEngine: true }).catch(() => null) : null;
    await morphToEngineStage({ suggestedEngineId: started?.suggestedEngineId ?? ob.suggestedEngineId, preview: false });
  }

  async function morphToBotStage({ botId, botName, engineId, engineName, roomId, wakeMessageId, preview = false }) {
    ob.stage = 'bot';
    ob.busy = false;
    ob.phase = 'idle';
    ob.statusText = '';
    ob.botId = botId || 'bot-lead-room-default-bot-maintenance';
    ob.botName = botName || 'Summon';
    ob.engineId = engineId || 'codex';
    ob.engineName = engineName || (ob.engineId === 'agy' ? 'Antigravity (AGY)' : ob.engineId === 'grok-build' ? 'Grok Build' : ob.engineId === 'claude-code' ? 'Claude Code' : 'Codex');
    ob.roomId = roomId || SUMMON_ROOM_ID;
    ob.wakeMessageId = wakeMessageId || null;
    ob.botStartedAt = Date.now();
    ob.botExecSeenAt = new Map();
    ob.botMessages = preview
      ? [{ id: 'preview-reply', senderId: ob.botId, createdAt: new Date().toISOString(), content: `**自检完成**\n- ${ob.engineName} CLI 与本机登录态均已验证，所有群聊可直接调用。\n\n随时可以建群开始干活。` }]
      : [];
    ob.botActivities = [];
    ob.botExecutions = preview
      ? [
          { kind: 'session', id: 'preview-exec-1', bot_id: ob.botId, status: 'completed', work_summary: `检查本机 ${ob.engineName} CLI 与登录态` },
          { kind: 'session', id: 'preview-exec-2', bot_id: ob.botId, status: 'completed', work_summary: `验证 ${ob.engineName} 工作引擎端到端响应` },
        ]
      : [];
    const stageEl = document.querySelector('#ob-stage');
    if (stageEl) delete stageEl.dataset.mountedStage;
    if (window.SummonDesktop && !preview) {
      try { history.replaceState(null, '', '/?onboarding_window=bot'); } catch {}
    }
    render();
    void window.SummonDesktop?.morphWindow?.('bot', { duration: 400 });
    if (!preview) startBotWatchers();
  }

  async function transitionToMainNewGroup({ preview = false, skipFinish = false } = {}) {
    if (ob.morphing) return;
    ob.morphing = true;
    const api = ob.callbacks?.api;
    if (!preview && !skipFinish && api) {
      try { await api('/api/onboarding/finish', 'POST', {}); }
      catch (error) {
        ob.morphing = false;
        ob.callbacks?.toast?.(error.message || '无法进入工作台，请重试。', true);
        return;
      }
    }
    stopOAuthPoll();
    stopBotWatchers();
    // Prepare the New Group Draft screen underneath BEFORE fading out overlay so reveal is instant & 0-flash!
    await ob.callbacks?.onEnterNewGroup?.({ preview });
    document.documentElement.classList.remove('desktop-onboarding-window');
    document.body.classList.add('ob-revealing-main');
    if (location.search.includes('onboarding_window')) {
      try { history.replaceState(null, '', '/'); } catch {}
    }

    const root = document.getElementById('summon-onboarding-root');
    const morphPromise = window.SummonDesktop?.morphWindow?.('main', { duration: 440 }) || Promise.resolve();
    if (root) {
      requestAnimationFrame(() => root.classList.add('is-morphing-to-main'));
    }
    await Promise.all([morphPromise, new Promise(r => setTimeout(r, 380))]);
    root?.remove();
    ob.open = false;
    ob.preview = false;
    ob.stage = 'model';
    ob.busy = false;
    ob.morphing = false;
    ob.enginesLoaded = false;
    ob.userPickedEngine = false;
    setTimeout(() => document.body.classList.remove('ob-revealing-main'), 480);
  }

  async function verifyAndContinue(connId, label, { suggestedEngine = null } = {}) {
    const api = ob.callbacks?.api;
    if (!api) return;
    ob.busy = true;
    ob.phase = 'testing';
    ob.statusText = `正在测试「${label || '模型'}」连通性…`;
    render();
    try {
      const test = await api(`/api/model-settings/connections/${encodeURIComponent(connId)}/test`, 'POST', {});
      ob.phase = 'success';
      ob.activeModelLabel = test?.model ? `${label || '模型'}（${test.model}）` : (label || '');
      ob.statusText = `连接成功 · ${test.model}（${test.latencyMs}ms）`;
      render();
      if (ob.preview) {
        await new Promise(r => setTimeout(r, 320));
        await morphToEngineStage({ suggestedEngineId: suggestedEngine, preview: true });
        return;
      }
      // Atomically activate model + enter engine selection so SSE never transiently sees status='completed'.
      const started = await api('/api/onboarding/start', 'POST', {
        connectionId: connId,
        chooseEngine: true,
      });
      await morphToEngineStage({
        suggestedEngineId: started?.suggestedEngineId ?? suggestedEngine,
        preview: false,
      });
    } catch (error) {
      ob.busy = false;
      ob.phase = 'error';
      ob.statusText = error.message || '模型连通性检测未通过，请检查配置后重试。';
      render();
    }
  }

  async function handleImportLocal(kind) {
    if (ob.busy) return;
    const api = ob.callbacks?.api;
    if (!api) return;
    ob.busy = true;
    ob.phase = 'saving';
    ob.statusText = `正在导入本机 ${kind === 'codex' ? 'Codex' : 'Grok'} 订阅…`;
    render();
    try {
      const res = await api('/api/model-settings/local/import', 'POST', { kind, activate: false });
      const connId = res.importedId || `${kind}-local`;
      const suggestedEngine = kind === 'codex' ? 'codex' : kind === 'grok' ? 'grok-build' : null;
      await verifyAndContinue(connId, `本机 ${kind === 'codex' ? 'Codex' : 'Grok'} 订阅`, { suggestedEngine });
    } catch (error) {
      ob.busy = false;
      ob.phase = 'error';
      ob.statusText = error.message || '导入本机登录失败';
      render();
    }
  }

  async function handleStartSubOAuth(kind = 'codex') {
    if (ob.busy) return;
    const api = ob.callbacks?.api;
    if (!api) return;
    const subLabel = kind === 'grok' ? 'Grok' : 'Codex';
    const defaultModel = kind === 'grok' ? 'grok-4.7' : 'gpt-6.1-terra';
    ob.busy = true;
    ob.phase = 'oauth';
    ob.statusText = `正在创建 ${subLabel} 订阅连接并获取授权码…`;
    render();
    try {
      const saved = await api('/api/model-settings/connections', 'POST', {
        kind, name: `${subLabel} 订阅`, model: ob.draft.model || defaultModel,
      });
      const connId = saved.savedId || saved.connections?.find(c => c.kind === kind && c.authMode !== `${kind}-local`)?.id;
      if (!connId) throw new Error(`未能创建 ${subLabel} 订阅连接`);
      ob.oauthConnId = connId;
      ob.oauthState = await api(`/api/model-settings/connections/${encodeURIComponent(connId)}/login`, 'POST', {});
      ob.busy = false;
      ob.statusText = '请在浏览器中完成授权，授权完成后将自动衔接下一步…';
      render();
      void pollSubOAuth(connId, kind);
    } catch (error) {
      ob.busy = false;
      ob.phase = 'error';
      ob.statusText = error.message || `无法发起 ${subLabel} 授权`;
      render();
    }
  }

  async function pollSubOAuth(connId, kind = 'codex') {
    stopOAuthPoll();
    const api = ob.callbacks?.api;
    if (!api || !ob.open || ob.oauthConnId !== connId) return;
    const subLabel = kind === 'grok' ? 'Grok' : 'Codex';
    try {
      const status = await api(`/api/model-settings/connections/${encodeURIComponent(connId)}/login`);
      ob.oauthState = status;
      if (['starting', 'waiting'].includes(status.status)) {
        render();
        ob.oauthTimer = setTimeout(() => void pollSubOAuth(connId, kind), 2000);
        return;
      }
      if (status.status === 'completed') {
        const suggestedEngine = kind === 'codex' ? 'codex' : kind === 'grok' ? 'grok-build' : null;
        await verifyAndContinue(connId, `${subLabel} 订阅`, { suggestedEngine });
        return;
      }
      ob.phase = status.status === 'failed' ? 'error' : 'idle';
      ob.statusText = status.status === 'failed' ? (status.error || `${subLabel} 授权未完成，请重试。`) : '';
      render();
    } catch (error) {
      ob.phase = 'error';
      ob.statusText = error.message || '读取授权状态失败';
      render();
    }
  }

  async function handleCancelOAuth() {
    stopOAuthPoll();
    const api = ob.callbacks?.api;
    if (api && ob.oauthConnId) {
      await api(`/api/model-settings/connections/${encodeURIComponent(ob.oauthConnId)}/login`, 'DELETE', {}).catch(() => {});
    }
    ob.oauthConnId = null;
    ob.oauthState = null;
    ob.phase = 'idle';
    ob.statusText = '';
    render();
  }

  async function handleModelSubmit(form) {
    if (ob.busy) return;
    const api = ob.callbacks?.api;
    if (!api) return;
    const def = providerDef(ob.selectedProvider);
    const fd = new FormData(form);
    const baseUrl = String(fd.get('baseUrl') || ob.draft.baseUrl || def.baseUrl || '').trim();
    const apiProto = String(fd.get('api') || ob.draft.api || def.api || 'openai-completions').trim();
    const model = String(fd.get('model') || '').trim();
    const apiKey = String(fd.get('apiKey') || '').trim();
    const allowNoKey = form.elements.allowNoKey?.checked === true;
    ob.draft = { ...ob.draft, baseUrl, api: apiProto, model, apiKey, allowNoKey };

    ob.busy = true;
    ob.phase = 'saving';
    ob.statusText = '正在保存模型配置…';
    render();
    try {
      const saved = await api('/api/model-settings/connections', 'POST', {
        kind: 'api',
        name: def.id === 'openai-compatible' ? (model || '自定义 API') : def.name,
        provider: def.provider, api: apiProto, baseUrl, model, apiKey, allowNoKey, activate: false,
      });
      const connId = saved.savedId || saved.activeId || saved.connections?.at(-1)?.id;
      if (!connId) throw new Error('未能保存模型配置');
      const suggestedEngine = (def.provider === 'opencode-go' || def.provider === 'opencode')
        ? 'opencode'
        : def.provider === 'anthropic' ? 'claude-code' : null;
      await verifyAndContinue(connId, def.name, { suggestedEngine });
    } catch (error) {
      ob.busy = false;
      ob.phase = 'error';
      ob.statusText = error.message || '模型配置保存失败';
      render();
    }
  }

  async function sendBotReply(text) {
    const clean = String(text || '').trim();
    if (!clean || ob.botSending) return;
    const api = ob.callbacks?.api;
    if (!api) return;
    ob.botSending = true;
    render();
    try {
      await api(`/api/rooms/${encodeURIComponent(ob.roomId)}/messages`, 'POST', {
        text: clean,
        ...(ob.botId ? { mentions: [{ kind: 'bot', id: ob.botId }] } : {}),
      });
      const input = document.querySelector('#ob-bot-reply-form input[name=text]');
      if (input) input.value = '';
      await pollBotStage();
    } catch (error) {
      ob.callbacks?.toast?.(error.message || '发送失败', true);
    } finally {
      ob.botSending = false;
      render();
    }
  }

  async function openOverlay({ stage = 'model', preview = false, onboarding = null } = {}) {
    if (ob.open && ob.stage === stage && ob.preview === preview) return;
    ob.open = true;
    ob.preview = preview;
    ob.stage = stage;
    ob.busy = false;
    ob.phase = 'idle';
    ob.statusText = '';
    ob.localLoaded = false;
    ob.userPickedProvider = false;
    if (window.SummonDesktop) {
      document.documentElement.classList.add('desktop-onboarding-window');
    }
    ensureOverlayElement();
    if (stage === 'engine') {
      await morphToEngineStage({
        suggestedEngineId: onboarding?.suggestedEngineId ?? ob.suggestedEngineId,
        preview,
      });
      return;
    }
    if (stage === 'bot') {
      await morphToBotStage({
        botId: onboarding?.botId || ob.botId,
        botName: onboarding?.botName || ob.botName,
        engineId: onboarding?.engineId || ob.engineId,
        engineName: onboarding?.engineName || ob.engineName,
        roomId: onboarding?.roomId || SUMMON_ROOM_ID,
        wakeMessageId: onboarding?.wakeMessageId || null,
        preview,
      });
      return;
    }
    render();
    await loadCatalogAndLocal({ force: true });
  }

  async function closePreview() {
    if (!ob.preview) return;
    await transitionToMainNewGroup({ preview: true });
  }

  function syncState(onboarding) {
    if (!isLocalMode()) {
      if (ob.open && !ob.preview) {
        stopOAuthPoll();
        stopBotWatchers();
        document.getElementById('summon-onboarding-root')?.remove();
        document.documentElement.classList.remove('desktop-onboarding-window');
        ob.open = false;
      }
      return;
    }
    if (ob.preview || ob.morphing || ob.busy || !onboarding) return;
    if (onboarding.status === 'awaiting_model' && !onboarding.hasActiveModel) {
      if (!ob.open || ob.stage !== 'model') {
        void openOverlay({ stage: 'model', preview: false, onboarding });
      } else if (!ob.localLoaded && !ob.localLoading) {
        void loadCatalogAndLocal();
      }
      return;
    }
    if (onboarding.status === 'choosing_engine') {
      if (!ob.open || ob.stage !== 'engine') {
        void openOverlay({ stage: 'engine', preview: false, onboarding });
      } else if (!ob.enginesLoaded && !ob.enginesLoading) {
        void loadEngines();
      }
      return;
    }
    if (onboarding.status === 'configuring_bot') {
      if (!ob.open || ob.stage !== 'bot') {
        void openOverlay({ stage: 'bot', preview: false, onboarding });
      } else {
        const prevBotId = ob.botId;
        const prevWakeId = ob.wakeMessageId;
        if (onboarding.botId && !ob.botId) ob.botId = onboarding.botId;
        if (onboarding.botName && !ob.botName) ob.botName = onboarding.botName;
        if (onboarding.engineId && !ob.engineId) ob.engineId = onboarding.engineId;
        if (onboarding.engineName && !ob.engineName) ob.engineName = onboarding.engineName;
        if (onboarding.roomId) ob.roomId = onboarding.roomId;
        if (onboarding.wakeMessageId && !ob.wakeMessageId) ob.wakeMessageId = onboarding.wakeMessageId;
        if (ob.botId !== prevBotId || ob.wakeMessageId !== prevWakeId || !ob.botMessages.length) {
          void pollBotStage();
        }
      }
      return;
    }
    if (ob.open && onboarding.status === 'completed') {
      void transitionToMainNewGroup({ preview: false, skipFinish: true });
    }
  }

  function notifyUpdate() {
    if (ob.open && ob.stage === 'bot' && !ob.preview) {
      void pollBotStage();
    }
  }

  document.addEventListener('click', async event => {
    const btn = event.target.closest('[data-ob-action]');
    if (!btn) return;
    const action = btn.dataset.obAction;
    if (action === 'pick-provider') return selectProvider(btn.dataset.provider);
    if (action === 'pick-engine') return selectEngine(btn.dataset.engine);
    if (action === 'redetect-engines') { ob.enginesLoaded = false; return void loadEngines({ force: true }); }
    if (action === 'confirm-engine') return void handleConfirmEngine();
    if (action === 'switch-engine') return void handleSwitchEngine();
    if (action === 'import-local') return void handleImportLocal(btn.dataset.kind);
    if (action === 'redetect-local') { ob.localLoaded = false; return void loadCatalogAndLocal({ force: true }); }
    if (action === 'start-sub-oauth' || action === 'start-codex-oauth') return void handleStartSubOAuth(btn.dataset.kind || 'codex');
    if (action === 'cancel-oauth') return void handleCancelOAuth();
    if (action === 'close-preview') return void closePreview();
    if (action === 'preview-next') return void morphToEngineStage({ suggestedEngineId: null, preview: true });
    if (action === 'focus-pending') {
      const feed = document.getElementById('ob-bot-feed');
      const target = feed?.querySelector('.ob-prompt-card, .ob-step-prompt');
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      else if (feed) feed.scrollTo({ top: feed.scrollHeight, behavior: 'smooth' });
      return;
    }
    if (action === 'finish-to-main') {
      btn.disabled = true;
      try { await transitionToMainNewGroup({ preview: ob.preview }); }
      finally { btn.disabled = false; }
      return;
    }
    if (action === 'retry-bot-check') {
      const botLabel = ob.botName || 'Summon';
      const engineLabel = engineDisplayName();
      return void sendBotReply(`@${botLabel} 请重新自检工作引擎 ${engineLabel}（id: ${ob.engineId || 'codex'}）；若全部正常请简洁告知已就绪，不要输出退出码或内部细节。`);
    }
    if (action === 'reply-prompt-opt') return void sendBotReply(btn.dataset.label || '');
    if (action === 'open-secret-prompt') {
      const msg = ob.botMessages.find(m => m.id === btn.dataset.msgId);
      if (msg?.prompt && window.SummonSecretInput?.open) {
        window.SummonSecretInput.open({ roomId: ob.roomId, message: msg, prompt: msg.prompt });
      }
      return;
    }
    if (action === 'reply-exec-req') {
      const api = ob.callbacks?.api;
      if (!api) return;
      try {
        await api('/api/executions/input', 'POST', {
          target: { kind: 'session', id: btn.dataset.execId },
          kind: 'reply',
          ...(btn.dataset.reqId ? { request_id: btn.dataset.reqId } : {}),
          input: btn.dataset.val || '',
        });
        await pollBotStage();
      } catch (error) {
        ob.callbacks?.toast?.(error.message || '提交失败', true);
      }
    }
  });

  document.addEventListener('input', event => {
    const form = event.target.closest('#ob-model-form');
    if (!form || !event.target.name) return;
    ob.draft[event.target.name] = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
    if (event.target.name === 'allowNoKey') render();
  });

  document.addEventListener('submit', async event => {
    if (event.target.id === 'ob-model-form') {
      event.preventDefault();
      void handleModelSubmit(event.target);
    } else if (event.target.dataset?.obExecReply) {
      event.preventDefault();
      const input = event.target.querySelector('input[name=val]');
      const val = String(input?.value || '').trim();
      const api = ob.callbacks?.api;
      if (!val || !api) return;
      try {
        await api('/api/executions/input', 'POST', {
          target: { kind: 'session', id: event.target.dataset.obExecReply },
          kind: 'reply',
          ...(event.target.dataset.reqId ? { request_id: event.target.dataset.reqId } : {}),
          input: val,
        });
        if (input) input.value = '';
        await pollBotStage();
      } catch (error) {
        ob.callbacks?.toast?.(error.message || '提交失败', true);
      }
    }
  });

  window.SummonOnboarding = Object.freeze({
    bind(callbacks) { ob.callbacks = callbacks; },
    preopen(stage = 'model') { void openOverlay({ stage: ['model', 'engine', 'bot'].includes(stage) ? stage : 'model', preview: false }); },
    syncState,
    notifyUpdate,
    startPreview() { void openOverlay({ stage: 'model', preview: true }); },
    isActive: () => ob.open,
    SUMMON_ROOM_ID,
  });
})();
