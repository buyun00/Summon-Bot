(() => {
  'use strict';

  const SUMMON_ROOM_ID = 'room-default-bot-maintenance';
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
    stage: 'model', // 'model' | 'engine'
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
    engines: [],
    enginesLoaded: false,
    enginesLoading: false,
    suggestedEngineId: null,
    selectedEngineId: 'none',
    userPickedEngine: false,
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

  function stopOAuthPoll() {
    if (ob.oauthTimer) { clearTimeout(ob.oauthTimer); ob.oauthTimer = null; }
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
    const installed = engines.find(item => item.installed);
    return installed ? installed.id : 'none';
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
          { id: 'agy', name: 'Antigravity (AGY)', summary: 'Google Antigravity CLI（agy）：支持多步工程开发与排障', command: 'agy', installed: false },
          { id: 'codex', name: 'Codex', summary: 'OpenAI Codex CLI：多文件编码、工程重构与构建排障', command: 'codex', installed: false },
          { id: 'opencode', name: 'OpenCode (ACP)', summary: 'OpenCode CLI（ACP 标准协议）：支持多模型编码开发与排障', command: 'opencode', installed: false },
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
            <small>直接复用本机登录态，下一步可按需启用工作引擎</small>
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
            ${ob.phase === 'testing' ? '<span class="ob-spinner"></span>正在检测…' : ob.phase === 'saving' ? '<span class="ob-spinner"></span>正在保存…' : '接通并继续'}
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
        <span class="ob-window-brand"><span data-ob-brand-text>Summon Bot</span> <span class="ob-step-dots"><span class="ob-step-dot is-active"></span><span class="ob-step-dot"></span></span></span>
        <div class="ob-window-controls">${ob.preview ? '<button type="button" class="ob-ghost-pill" data-ob-action="close-preview">退出预览</button>' : ''}</div>
      </div>
      <div class="ob-model-scroll">
        <header class="ob-hero">
          <div class="ob-hero-face ${faceClass}">${avatarSvg('bot-default-eggbot-local', 60, faceState)}</div>
          <h1>点亮你的第一个 AI</h1>
          <p>选择本机订阅或任意模型 API，接通后即可直接进入维护群开始个性化配置。</p>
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
              <p class="ob-engine-summary">直接进入工作台；后续随时可在「设置 → 模型与引擎」中启用与体检。</p>
            </span>
          </button>
        </div>`;

    const ctaLabel = ob.busy
      ? `<span class="ob-spinner"></span>正在进入工作台…`
      : selectedEngine
        ? `启用 ${esc(selectedEngine.name)} 并进入 →`
        : '直接进入工作台 →';

    return `
      <div class="ob-window-bar">
        <span class="ob-window-brand"><span data-ob-brand-text>Summon Bot · 选择工作引擎</span> <span class="ob-step-dots"><span class="ob-step-dot is-done"></span><span class="ob-step-dot is-active"></span></span></span>
        <div class="ob-window-controls">${ob.preview ? '<button type="button" class="ob-ghost-pill" data-ob-action="close-preview">退出预览</button>' : ''}</div>
      </div>
      <div class="ob-model-scroll">
        <header class="ob-hero">
          <div class="ob-hero-face">${avatarSvg('bot-default-eggbot-local', 56, faceState)}</div>
          <h1>选择要对接的工作引擎</h1>
          <p>${esc(modelHint)}选定后将直接进入维护群，引擎能力体检会在后台自动完成，不阻塞开始。</p>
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

  function render() {
    const root = document.getElementById('summon-onboarding-root');
    if (!root) return;
    const stage = root.querySelector('#ob-stage');
    if (!stage) return;
    root.classList.remove('is-stage-bot');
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

  async function morphToEngineStage({ suggestedEngineId = null, preview = false } = {}) {
    stopOAuthPoll();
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

  async function transitionToMaintenanceRoom({ preview = false, skipFinish = false } = {}) {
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
    const enterHandler = ob.callbacks?.onEnterMaintenanceRoom || ob.callbacks?.onEnterNewGroup;
    await enterHandler?.({ preview, roomId: SUMMON_ROOM_ID });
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

  async function handleConfirmEngine() {
    if (ob.busy || !ob.enginesLoaded) return;
    const chosenId = ob.selectedEngineId && ob.selectedEngineId !== 'none' ? ob.selectedEngineId : null;
    if (ob.preview) {
      await transitionToMaintenanceRoom({ preview: true });
      return;
    }
    const api = ob.callbacks?.api;
    if (!api) return;
    ob.busy = true;
    ob.phase = 'saving';
    ob.statusText = '正在进入维护群…';
    render();
    try {
      await api('/api/onboarding/start', 'POST', chosenId ? { checkEngine: chosenId } : { skipEngine: true });
      await transitionToMaintenanceRoom({ preview: false, skipFinish: true });
    } catch (error) {
      ob.busy = false;
      ob.phase = 'error';
      ob.statusText = error.message || '无法进入工作台，请重试。';
      render();
    }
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

  async function openOverlay({ stage = 'model', preview = false, onboarding = null } = {}) {
    const normalizedStage = stage === 'engine' ? 'engine' : 'model';
    if (ob.open && ob.stage === normalizedStage && ob.preview === preview) return;
    ob.open = true;
    ob.preview = preview;
    ob.stage = normalizedStage;
    ob.busy = false;
    ob.phase = 'idle';
    ob.statusText = '';
    ob.localLoaded = false;
    ob.userPickedProvider = false;
    if (window.SummonDesktop) {
      document.documentElement.classList.add('desktop-onboarding-window');
    }
    ensureOverlayElement();
    if (normalizedStage === 'engine') {
      await morphToEngineStage({
        suggestedEngineId: onboarding?.suggestedEngineId ?? ob.suggestedEngineId,
        preview,
      });
      return;
    }
    render();
    await loadCatalogAndLocal({ force: true });
  }

  async function closePreview() {
    if (!ob.preview) return;
    await transitionToMaintenanceRoom({ preview: true });
  }

  function syncState(onboarding) {
    if (!isLocalMode()) {
      if (ob.open && !ob.preview) {
        stopOAuthPoll();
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
    if (ob.open && onboarding.status === 'completed') {
      void transitionToMaintenanceRoom({ preview: false, skipFinish: true });
    }
  }

  function notifyUpdate() {
    // Stage 3 blocking modal removed; maintenance room handles live progress natively.
  }

  document.addEventListener('click', async event => {
    const btn = event.target.closest('[data-ob-action]');
    if (!btn) return;
    const action = btn.dataset.obAction;
    if (action === 'pick-provider') return selectProvider(btn.dataset.provider);
    if (action === 'pick-engine') return selectEngine(btn.dataset.engine);
    if (action === 'redetect-engines') { ob.enginesLoaded = false; return void loadEngines({ force: true }); }
    if (action === 'confirm-engine') return void handleConfirmEngine();
    if (action === 'import-local') return void handleImportLocal(btn.dataset.kind);
    if (action === 'redetect-local') { ob.localLoaded = false; return void loadCatalogAndLocal({ force: true }); }
    if (action === 'start-sub-oauth' || action === 'start-codex-oauth') return void handleStartSubOAuth(btn.dataset.kind || 'codex');
    if (action === 'cancel-oauth') return void handleCancelOAuth();
    if (action === 'close-preview') return void closePreview();
    if (action === 'preview-next') return void morphToEngineStage({ suggestedEngineId: null, preview: true });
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
    }
  });

  window.SummonOnboarding = Object.freeze({
    bind(callbacks) { ob.callbacks = callbacks; },
    preopen(stage = 'model') { void openOverlay({ stage: stage === 'engine' ? 'engine' : 'model', preview: false }); },
    syncState,
    notifyUpdate,
    startPreview() { void openOverlay({ stage: 'model', preview: true }); },
    isActive: () => ob.open,
    SUMMON_ROOM_ID,
  });
})();
