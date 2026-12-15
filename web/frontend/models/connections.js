import {
  connectionsOfKind, defaults, editorThinkingChoices, modelChoices, selectTabEditor,
} from './routing.js';
import { view } from './state.js';

function renderChatPillarTiles(data, esc) {
  const localSources = new Map((data.localSubscriptions?.sources || []).map(item => [item.kind, item]));
  const pillars = [
    { kind: 'codex', title: 'Codex 订阅', fallbackSub: 'ChatGPT 订阅授权', iconItem: { kind: 'codex' } },
    { kind: 'grok', title: 'Grok 订阅', fallbackSub: 'xAI 订阅授权', iconItem: { kind: 'grok' } },
    { kind: 'api', title: '通用 API', fallbackSub: '自定义接口与密钥', iconItem: { kind: 'api', provider: connectionsOfKind(data, 'api')[0]?.provider || 'openai-compatible', model: connectionsOfKind(data, 'api')[0]?.model || '' } },
  ];
  return `<div class="models-pillars" role="tablist" aria-label="聊天模型来源">${pillars.map(p => {
    const list = connectionsOfKind(data, p.kind);
    const configuredList = list.filter(c => c.configured);
    const hasDefault = list.some(c => c.active);
    const localAvailable = p.kind !== 'api' && Boolean(localSources.get(p.kind)?.available);
    const selected = view.chatTab === p.kind;
    let badge = '';
    if (hasDefault) badge = '<span class="models-badge is-primary">默认</span>';
    else if (configuredList.length) badge = `<span class="models-badge is-ok">${p.kind === 'api' && configuredList.length > 1 ? `${configuredList.length} 个` : '已接入'}</span>`;
    else if (list.length) badge = '<span class="models-badge is-warn">待完成</span>';
    else if (localAvailable) badge = '<span class="models-badge is-ok">可导入</span>';
    else badge = '<span class="models-badge">未接入</span>';

    let sub = p.fallbackSub;
    if (p.kind === 'api') {
      if (list.length) sub = list.map(c => c.name).slice(0, 2).join(' · ') + (list.length > 2 ? ` 等 ${list.length} 个` : '');
    } else if (configuredList.length) {
      const first = list.find(c => c.active) || configuredList[0];
      sub = first.identity || first.name;
    } else if (localAvailable) {
      sub = '本机已登录，点此一键导入';
    }

    return `<button type="button" role="tab" aria-selected="${selected}" class="models-pillar ${selected ? 'is-selected' : ''} ${hasDefault ? 'is-default' : ''}" data-action="models-chat-tab" data-kind="${p.kind}">
        <span class="models-pillar-top">
          <span class="models-pillar-brand">
            <span class="models-provider-monogram ${p.kind}">${globalThis.SummonModelIcons.svg(p.iconItem, 18)}</span>
            <strong>${esc(p.title)}</strong>
          </span>
          ${badge}
        </span>
        <small class="models-pillar-sub">${esc(sub)}</small>
      </button>`;
  }).join('')}</div>`;
}

function renderSubscriptionPanel(data, kind, esc, icon) {
  const label = kind === 'codex' ? 'Codex' : 'Grok';
  const list = connectionsOfKind(data, kind);
  const localSource = (data.localSubscriptions?.sources || []).find(s => s.kind === kind);
  const localAvailable = Boolean(localSource?.available);
  const hasLocalConn = list.some(c => c.authMode === `${kind}-local`);
  const editor = view.editor?.kind === kind ? view.editor : selectTabEditor(data, kind);
  const selected = editor?.id ? list.find(c => c.id === editor.id) : null;

  if (!list.length) {
    return renderEmptySubscription(localAvailable, label, kind, icon);
  }

  const activeConn = selected || list[0];
  const isLocal = activeConn.authMode === `${kind}-local`;
  const login = view.login?.id === activeConn.id ? view.login : null;
  const waiting = login && ['starting', 'waiting'].includes(login.status);
  const choices = modelChoices(data, editor || activeConn);
  const thinkingHints = editorThinkingChoices(choices, editor || activeConn, activeConn);
  const testBanner = renderTestBanner(activeConn.id, esc);

  const switcherBar = (list.length > 1 || (localAvailable && !hasLocalConn)) ? `<div class="models-pill-strip">
      ${list.map(item => `<button type="button" class="models-conn-pill ${item.id === activeConn.id ? 'is-active' : ''}" data-action="models-edit" data-id="${esc(item.id)}">${esc(item.name)}${item.active ? '<i class="models-selected-dot" aria-label="默认"></i>' : ''}${item.configured === false ? '<span class="models-pill-warn">待授权</span>' : item.vision?.status === 'unsupported' ? '<span class="models-pill-warn">纯文本</span>' : ''}</button>`).join('')}
      ${localAvailable && !hasLocalConn ? `<button type="button" class="models-conn-pill is-add" data-action="models-import-${kind}" ${view.busy ? 'disabled' : ''}>${icon('plus', 12)} 导入本机</button>` : ''}
      <button type="button" class="models-conn-pill is-add" data-action="models-quick-oauth" data-kind="${kind}" ${view.busy ? 'disabled' : ''}>${icon('plus', 12)} 授权新账号</button>
    </div>` : '';

  const input = (title, name, value, options = {}) => `<label class="models-field"><span>${title}</span><input name="${name}" ${options.type ? `type="${options.type}"` : ''} value="${esc(value ?? '')}" ${options.placeholder ? `placeholder="${esc(options.placeholder)}"` : ''} ${options.list ? `list="${options.list}"` : ''} ${options.type === 'number' ? 'min="128" step="1"' : ''}></label>`;

  return `<div class="models-chat-panel">
      ${switcherBar}
      <div class="models-sub-status-row">
        <div class="models-sub-status-copy">
          <div class="models-engine-name-row">
            <strong>${esc(activeConn.name)}</strong>
            <span class="models-badge-group">
              ${activeConn.active ? '<span class="models-badge is-primary">默认聊天</span>' : ''}
              <span class="models-badge ${activeConn.configured ? 'is-ok' : 'is-warn'}">${isLocal ? '本机登录复用' : activeConn.configured ? '已授权' : '待授权'}</span>
              ${visionBadge(activeConn, esc)}
            </span>
          </div>
          <small>${esc(activeConn.identity || (isLocal ? `复用本机 ${label} CLI 登录态` : '独立网页订阅授权'))}${activeConn.model ? ` · 兜底模型 ${esc(activeConn.model)}` : ''}</small>
        </div>
        <div class="models-sub-status-actions">
          ${isLocal
          ? `<button type="button" class="secondary-button small-button" data-action="models-import-${kind}" ${view.busy ? 'disabled' : ''}>重新同步</button>`
          : `<button type="button" class="${activeConn.configured ? 'secondary-button' : 'primary-button'} small-button" data-action="models-login" data-id="${esc(activeConn.id)}" ${waiting || view.busy ? 'disabled' : ''}>${activeConn.configured ? '重新授权' : '开始授权'}</button>`}
          ${activeConn.configured ? `<button type="button" class="secondary-button small-button" data-action="models-test" data-id="${esc(activeConn.id)}" ${view.busy || view.testingId === activeConn.id ? 'disabled' : ''}>${view.testingId === activeConn.id ? '检测中…' : '测试连通'}</button>` : ''}
          <button type="button" class="secondary-button small-button" data-action="${activeConn.active ? 'models-deactivate' : 'models-activate'}" data-id="${esc(activeConn.id)}" ${view.busy ? 'disabled' : ''}>${activeConn.active ? '取消默认' : '设为默认'}</button>
          ${list.length === 1 && !(localAvailable && !hasLocalConn) ? `<button type="button" class="text-button" data-action="models-quick-oauth" data-kind="${kind}" ${view.busy ? 'disabled' : ''}>${icon('plus', 12)} 授权其他账号</button>` : ''}
          ${!activeConn.active ? `<button type="button" class="text-button models-remove" data-action="models-remove" data-id="${esc(activeConn.id)}" ${view.busy ? 'disabled' : ''}>移除</button>` : ''}
        </div>
      </div>
      ${waiting ? `<div class="models-device-code"><span>${login.status === 'starting' ? '正在获取授权码…' : '请在打开的页面输入授权码'}</span>${login.userCode ? `<strong>${esc(login.userCode)}</strong>` : ''}<div class="models-device-code-actions">${login.verificationUri ? `<a class="primary-button small-button" href="${esc(login.verificationUri)}" target="_blank" rel="noopener noreferrer">打开授权页 ${icon('link', 14)}</a>` : ''}<button type="button" class="text-button" data-action="models-cancel-login" data-id="${esc(activeConn.id)}">取消</button></div></div>` : ''}
      ${login?.error ? `<p class="models-inline-error">${esc(login.error)}</p>` : ''}
      ${testBanner}
      <details class="models-advanced models-panel-advanced">
        <summary>更多设置（名称、兜底模型、思考深度与上下文）</summary>
        <form id="model-connection-form" class="models-compact-form">
          <input type="hidden" name="kind" value="${esc(kind)}">
          <div class="models-form-grid">
            ${input('连接名称', 'name', (editor || activeConn).name)}
            ${input('默认思考深度', 'thinkingLevel', (editor || activeConn).thinkingLevel, { placeholder: '默认', list: 'models-thinking-levels' })}
          </div>
          <div class="models-field-heading"><span>默认兜底模型</span><button type="button" class="text-button" data-action="models-discover" data-id="${esc(activeConn.id)}">拉取目录</button></div>
          <input class="models-model-input" name="model" list="models-choices" value="${esc((editor || activeConn).model)}" placeholder="模型 ID">
          <datalist id="models-choices">${choices.map(item => `<option value="${esc(item.id)}">${esc(item.name || item.id)}</option>`).join('')}</datalist>
          <datalist id="models-thinking-levels">${thinkingHints.map(level => `<option value="${esc(level)}">${level === 'off' ? '关闭' : esc(level)}</option>`).join('')}</datalist>
          <div class="models-form-grid">
            ${input('上下文 Token', 'contextWindow', (editor || activeConn).contextWindow, { type: 'number', placeholder: '默认' })}
            ${input('输出 Token', 'maxTokens', (editor || activeConn).maxTokens, { type: 'number', placeholder: '默认' })}
          </div>
          <div class="models-form-actions">
            <button class="primary-button small-button" type="submit" ${view.busy ? 'disabled' : ''}>${view.busy ? '保存中…' : '保存修改'}</button>
          </div>
        </form>
      </details>
    </div>`;
}

function visionBadge(conn, esc) {
  if (!conn?.vision || conn.vision.status !== 'unsupported') return '';
  return `<span class="models-badge is-warn" title="${esc(conn.vision.detail || '实测不支持图片输入，仅可用于快读与进度观察')}">纯文本 · 不支持看图</span>`;
}

function renderTestBanner(connId, esc) {
  if (!connId || view.testResult?.id !== connId) return '';
  const r = view.testResult;
  if (!r.ok) return `<p class="models-test-result is-error">${esc(r.message)}</p>`;
  const vStatus = r.vision?.status;
  if (vStatus === 'unsupported') {
    return `<p class="models-test-result is-warn">${esc(`连通 ${r.latencyMs}ms · 实测不支持看图，仅可用于快读/观察${r.model ? ` (${r.model})` : ''}`)}</p>`;
  }
  if (vStatus === 'supported') {
    return `<p class="models-test-result is-ok">${esc(`连通 ${r.latencyMs}ms · 支持看图${r.model ? ` (${r.model})` : ''}`)}</p>`;
  }
  return `<p class="models-test-result is-ok">${esc(`连通正常 · ${r.latencyMs}ms${r.model ? ` (${r.model})` : ''}`)}</p>`;
}

function renderApiPanel(data, esc, icon) {
  const list = connectionsOfKind(data, 'api');
  const editor = view.editor?.kind === 'api' ? view.editor : (list[0] ? { ...list[0], apiKey: '' } : defaults('api'));
  const selected = editor?.id ? list.find(c => c.id === editor.id) : null;
  const choices = modelChoices(data, editor);
  const thinkingHints = editorThinkingChoices(choices, editor, selected);
  const testBanner = selected ? renderTestBanner(selected.id, esc) : '';

  const input = (title, name, value, options = {}) => `<label class="models-field"><span>${title}</span><input name="${name}" ${options.type ? `type="${options.type}"` : ''} value="${esc(value ?? '')}" ${options.required ? 'required' : ''} ${options.placeholder ? `placeholder="${esc(options.placeholder)}"` : ''} ${options.list ? `list="${options.list}"` : ''} ${options.type === 'password' ? 'autocomplete="new-password"' : ''} ${options.type === 'number' ? 'min="128" step="1"' : ''}></label>`;
  const select = (title, name, values, current) => `<label class="models-field"><span>${title}</span><select name="${name}">${values.map(([value, label]) => `<option value="${esc(value)}" ${current === value ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>`;

  const connStrip = list.length ? `<div class="models-pill-strip">
      ${list.map(item => `<button type="button" class="models-conn-pill ${selected?.id === item.id ? 'is-active' : ''}" data-action="models-edit" data-id="${esc(item.id)}">${esc(item.name)}${item.active ? '<i class="models-selected-dot" aria-label="默认"></i>' : ''}${item.configured === false ? '<span class="models-pill-warn">缺 Key</span>' : item.vision?.status === 'unsupported' ? '<span class="models-pill-warn">纯文本</span>' : ''}</button>`).join('')}
      <button type="button" class="models-conn-pill is-add ${!selected ? 'is-active' : ''}" data-action="models-new" data-kind="api" ${view.busy ? 'disabled' : ''}>${icon('plus', 12)} 新增 API</button>
    </div>` : '';

  const selectedVisionNote = selected?.vision?.status === 'unsupported'
    ? `<div class="models-badge-group">${visionBadge(selected, esc)}<small class="models-empty-note" style="margin:0">仅可用于快读与任务监督，无法设为主聊天</small></div>`
    : '';

  const presetChips = `<div class="models-preset-bar">
      <span>快速填入：</span>
      ${(data.presets || []).map(preset => `<button type="button" class="models-preset-chip ${editor.provider === preset.id && (!selected || editor.baseUrl === preset.baseUrl) ? 'is-active' : ''}" data-action="models-apply-preset" data-preset="${esc(preset.id)}">${esc(preset.id === 'openai-compatible' ? '自定义' : preset.name)}</button>`).join('')}
    </div>`;

  return `<div class="models-chat-panel">
      ${connStrip}
      ${selectedVisionNote}
      <form id="model-connection-form" class="models-compact-form">
        <input type="hidden" name="kind" value="api">
        ${!selected ? presetChips : ''}
        <div class="models-form-grid">
          ${input('名称', 'name', editor.name, { required: true, placeholder: '例如 DeepSeek / 我的中转站' })}
          ${select('API 格式', 'api', [
          ['openai-completions', 'OpenAI Chat Completions'],
          ['openai-responses', 'OpenAI Responses'],
          ['anthropic-messages', 'Anthropic Messages'],
        ], editor.api || 'openai-completions')}
        </div>
        <div class="models-form-grid">
          ${input('API 地址', 'baseUrl', editor.baseUrl, { required: true, type: 'url', placeholder: 'https://api.example.com/v1' })}
          ${input('API Key', 'apiKey', editor.apiKey, { type: 'password', placeholder: selected?.configured ? '已保存，留空不变' : 'sk-...' })}
        </div>
        <details class="models-advanced models-panel-advanced">
          <summary>更多设置（默认模型、思考深度、免 Key、上下文与余额）</summary>
          ${selected ? presetChips : ''}
          <div class="models-field-heading"><span>默认模型 ID（留空时保存自动探测）</span>${selected ? `<button type="button" class="text-button" data-action="models-discover" data-id="${esc(selected.id)}">拉取目录</button>` : ''}</div>
          <input class="models-model-input" name="model" list="models-choices" value="${esc(editor.model)}" placeholder="自动探测或手动填写模型 ID">
          <datalist id="models-choices">${choices.map(item => `<option value="${esc(item.id)}">${esc(item.name || item.id)}</option>`).join('')}</datalist>
          <div class="models-form-grid">
            ${input('默认思考深度', 'thinkingLevel', editor.thinkingLevel, { placeholder: '默认', list: 'models-thinking-levels' })}
            ${input('服务商 ID', 'provider', editor.provider, { placeholder: 'openai-compatible' })}
          </div>
          <datalist id="models-thinking-levels">${thinkingHints.map(level => `<option value="${esc(level)}">${level === 'off' ? '关闭' : esc(level)}</option>`).join('')}</datalist>
          <label class="models-checkbox"><input name="allowNoKey" type="checkbox" ${editor.allowNoKey ? 'checked' : ''}>无需 API Key（例如本机 Ollama / LM Studio）</label>
          <div class="models-form-grid">
            ${input('上下文 Token', 'contextWindow', editor.contextWindow, { type: 'number', placeholder: '默认' })}
            ${input('输出 Token', 'maxTokens', editor.maxTokens, { type: 'number', placeholder: '默认' })}
          </div>
          ${input('余额查询路径', 'balancePath', editor.balancePath, { placeholder: '/account/balance' })}
          <div class="models-form-grid">
            ${input('余额字段', 'balanceField', editor.balanceField, { placeholder: 'data.balance' })}
            ${input('币种', 'balanceCurrency', editor.balanceCurrency || 'USD', { placeholder: 'USD' })}
          </div>
        </details>
        ${testBanner}
        <div class="models-form-actions">
          <button class="primary-button small-button" type="submit" ${view.busy ? 'disabled' : ''}>${view.busy ? '保存中…' : selected ? '保存' : '保存 API'}</button>
          ${selected?.configured ? `<button class="secondary-button small-button" type="button" data-action="models-test" data-id="${esc(selected.id)}" ${view.busy || view.testingId === selected.id ? 'disabled' : ''}>${view.testingId === selected.id ? '检测中…' : '测试连通'}</button>` : ''}
          ${selected ? `<button class="secondary-button small-button" type="button" data-action="${selected.active ? 'models-deactivate' : 'models-activate'}" data-id="${esc(selected.id)}" ${view.busy ? 'disabled' : ''}>${selected.active ? '取消默认' : '设为默认'}</button>` : ''}
          ${selected && !selected.active ? `<button class="text-button models-remove" type="button" data-action="models-remove" data-id="${esc(selected.id)}" ${view.busy ? 'disabled' : ''}>移除</button>` : ''}
        </div>
      </form>
    </div>`;
}

function renderEmptySubscription(localAvailable, label, kind, icon) {
  return `<div class="models-chat-panel">
        <div class="models-sub-empty">
          <div class="models-sub-empty-copy">
            <strong>${localAvailable ? `检测到本机已登录 ${label} 订阅` : `接入 ${label} 订阅`}</strong>
            <small>${localAvailable
          ? `可直接复用本机 ${label} 登录态作为聊天模型，也可以改用网页授权接入其他账号。`
          : `暂未检测到本机 ${label} 登录，点击下方按钮通过网页设备码完成授权。`}</small>
          </div>
          <div class="models-sub-empty-actions">
            ${localAvailable ? `<button type="button" class="primary-button small-button" data-action="models-import-${kind}" ${view.busy ? 'disabled' : ''}>一键导入本机 ${label}</button>` : ''}
            <button type="button" class="${localAvailable ? 'secondary-button' : 'primary-button'} small-button" data-action="models-quick-oauth" data-kind="${kind}" ${view.busy ? 'disabled' : ''}>${localAvailable ? '网页授权其他账号' : `网页授权 ${label} 订阅`}</button>
            <button type="button" class="text-button" data-action="models-redetect-local" ${view.busy || view.refreshingLocal ? 'disabled' : ''}>${icon('refresh', 13)} ${view.refreshingLocal ? '检测中…' : '重新检测'}</button>
          </div>
        </div>
      </div>`;
}

export { renderApiPanel, renderChatPillarTiles, renderSubscriptionPanel };
