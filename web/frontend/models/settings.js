import { renderApiPanel, renderChatPillarTiles, renderSubscriptionPanel } from './connections.js';
import { renderWorkEnginesSection } from './engines.js';
import { usageBody } from './quota.js';
import {
  modelsForConnection, reconcileEditor, resolveSemanticThinkingPreview, syncRoutingDraft,
  thinkingForRole,
} from './routing.js';
import {
  effortOptions, kinds, roleMeta, thinkingLabel, tierMeta, view, workStyleMeta,
} from './state.js';

function render({ esc, icon, embedded = false }) {
  if (!view.data) return `<div class="${embedded ? 'models-embedded' : 'page models-page'}">${embedded ? '' : '<h1>模型与引擎</h1>'}<p class="subtle">${esc(view.error || '正在读取…')}</p><button class="secondary-button small-button" data-action="models-reload">重试</button></div>`;
  const data = view.data, active = data.connections.find(item => item.id === data.activeId), summary = view.summary || data;
  if (!view.routingDraft) syncRoutingDraft(data);
  if (!view.chatTab) reconcileEditor(data);
  const configuredConns = (data.connections || []).filter(c => c.configured === true);
  const enabledEngines = data.enabledEngines || [];

  // 1. Overview cards: Real deduplicated quota/balance fuel tanks
  const tanks = Array.isArray(summary?.tanks) ? summary.tanks : [];
  const overviewCards = tanks.length
    ? tanks.map(tank => {
        const usesText = (tank.uses || []).map(u => u.label).join(' · ') || '已接入';
        return `<section class="models-engine-card">
            <div class="models-engine-title"><span class="model-source-dot ${tank.engineIds?.length && !tank.connectionIds?.length ? 'executor' : ''}"></span><h2>${esc(tank.shortLabel)}</h2><span>${esc(usesText)}</span></div>
            <strong>${esc(tank.name || tank.shortLabel)}</strong>
            ${tank.identity ? `<small class="model-usage-note">${esc(tank.identity)}</small>` : ''}
            ${usageBody(tank.usage, esc)}
          </section>`;
      }).join('')
    : `<section class="models-engine-card"><div class="models-engine-title"><span class="model-source-dot"></span><h2>聊天模型</h2><span>${esc(kinds[active?.kind] || '')}</span></div><strong>${esc(active?.name || '未连接')}</strong>${active?.configured === false ? '<small class="model-usage-note">待连接</small>' : '<small class="model-usage-note">已连接 · 当前账号无独立额度接口</small>'}</section>`;

  const { workStylePicker, chatRoleRows, advancedThinkingHtml } = renderRoleChoices(configuredConns, data, esc);

  const engineBlocks = renderEngineRoutes(enabledEngines, esc, icon);

  const routingSection = `<section class="models-purpose-card">
      <div class="models-section-heading">
        <h2>模型分配</h2>
        <button type="button" class="primary-button small-button" data-action="models-auto-recommend" ${view.busy || view.autoRecommending || (!configuredConns.length && !enabledEngines.length) ? 'disabled' : ''}>${view.autoRecommending ? 'AI 分析中…' : '✨ AI 自动填写'}</button>
      </div>
      <form id="model-routing-form">
        <div class="models-subhead-row"><h3 class="models-subhead">工作风格</h3><small>统一映射主对话与独立 Pi 的思考深度，切模型自动适配</small></div>
        ${workStylePicker}
        <div class="models-subhead-row"><h3 class="models-subhead">聊天角色</h3><small>用于群聊对话、快读与独立 Pi</small></div>
        <div class="models-role-list">${chatRoleRows}</div>
        ${advancedThinkingHtml}
        <div class="models-subhead-row"><h3 class="models-subhead">工作引擎分档</h3><small>用于后台写代码、改文件与工程排障</small></div>
        <div class="models-engine-role-list">${engineBlocks}</div>
        <div class="models-form-actions"><button class="secondary-button" type="submit" ${view.busy || view.autoRecommending ? 'disabled' : ''}>${view.busy ? '保存中…' : '保存分配'}</button></div>
      </form>
    </section>`;

  const chatSourcesSection = renderChatSources(data, esc, icon);

  // 4. Work Engines section
  const workEnginesSection = renderWorkEnginesSection(data, esc, icon);

  const visionWarn = data.chatVisionWarning?.message || summary?.chatVisionWarning?.message || '';
  return `<div class="${embedded ? 'models-embedded' : 'page models-page'}">${embedded ? `<div class="settings-inline-toolbar"><div class="models-legend"><span><i class="model-source-dot"></i>聊天与订阅</span><span><i class="model-source-dot executor"></i>本机工具</span></div><button type="button" class="secondary-button small-button" data-action="models-refresh-usage" ${view.busy || view.refreshingUsage ? 'disabled' : ''}>${icon('refresh', 14)}${view.refreshingUsage ? '刷新中…' : '刷新额度'}</button></div>` : `${globalThis.SummonPageNav?.('models') || ''}<header class="models-header"><h1>模型与本机工具</h1><button class="secondary-button" data-action="models-refresh-usage" ${view.busy || view.refreshingUsage ? 'disabled' : ''}>${icon('refresh', 15)}${view.refreshingUsage ? '刷新中…' : '刷新额度'}</button></header>`}
      ${view.error ? `<p class="models-inline-error" role="alert">${esc(view.error)}</p>` : ''}
      ${visionWarn ? `<p class="models-vision-warning" role="alert">${esc(visionWarn)}</p>` : ''}
      <div class="models-engine-overview">${overviewCards}</div>
      ${routingSection}
      ${chatSourcesSection}
      ${workEnginesSection}
    </div>`;
}

function renderRoleChoices(configuredConns, data, esc) {
  // 2. Model Routing (Work Style + Chat roles + Advanced thinking override + Enabled Work Engines tiers)
  const activeWorkStyle = view.routingDraft.workStyle || 'balanced';
  const activeWorkStyleMeta = workStyleMeta.find(item => item.key === activeWorkStyle) || workStyleMeta[0];
  const deepStatusLabel = data?.effectiveDeepTrack?.label || '';
  const workStylePicker = configuredConns.length ? `<div class="models-workstyle-bar">
      <div class="models-workstyle-pills" role="radiogroup" aria-label="工作风格">${workStyleMeta.map(item => `<button type="button" class="models-workstyle-pill ${activeWorkStyle === item.key ? 'is-active' : ''}" data-action="models-work-style" data-style="${item.key}" aria-pressed="${activeWorkStyle === item.key ? 'true' : 'false'}"><span>${esc(item.title)}</span>${item.badge ? `<em>${esc(item.badge)}</em>` : ''}</button>`).join('')}</div>
      <small class="models-workstyle-desc">${esc(activeWorkStyleMeta.desc)}</small>
      ${deepStatusLabel ? `<small class="models-workstyle-desc" title="群聊进入方案讨论时由系统幕后自动切换独立深思轨，不破坏常规对话 KV 缓存，拍板开工自动回落"><strong>方案深思：</strong>${esc(deepStatusLabel)}</small>` : ''}
    </div>` : '';

  const chatRoleRows = configuredConns.length ? roleMeta.map(({ key, title, optionalFollowFast, managedThinking }) => {
    const draft = view.routingDraft.roles[key] || { connection_id: '', model: '', thinking_level: '' };
    const followingFast = Boolean(optionalFollowFast && !draft.connection_id);
    const connModels = followingFast ? [] : modelsForConnection(data, draft.connection_id);
    const modelOptions = connModels.some(m => m.id === draft.model) || !draft.model
      ? connModels
      : [{ id: draft.model, name: draft.model }, ...connModels];
    const effectiveThinking = followingFast
      ? resolveSemanticThinkingPreview(data, view.routingDraft.roles.fast_read?.connection_id, view.routingDraft.roles.fast_read?.model, 'fast_read', activeWorkStyle)
      : resolveSemanticThinkingPreview(data, draft.connection_id, draft.model, key, activeWorkStyle);
    const thinkingChip = managedThinking
      ? `<span class="models-thinking-chip is-managed" title="内部路由与监督固定由系统托管最低思考档">${esc(followingFast ? '系统托管' : (effectiveThinking ? `系统托管 · ${thinkingLabel(effectiveThinking)}` : '系统托管'))}</span>`
      : draft.thinking_level
        ? `<span class="models-thinking-chip is-override" title="已在下方高级区手动覆写思考深度">${esc(`手动 · ${thinkingLabel(draft.thinking_level)}`)}</span>`
        : `<span class="models-thinking-chip" title="按当前工作风格自动匹配模型最优合法思考档">${esc(effectiveThinking ? `自动 · ${thinkingLabel(effectiveThinking)}` : '自动匹配')}</span>`;
    return `<div class="models-role-row">
        <span class="models-role-label">${esc(title)}</span>
        <div class="models-role-controls">
          <select data-role-key="${key}" data-role-field="connection_id" aria-label="${esc(title)}连接">${optionalFollowFast ? `<option value="" ${followingFast ? 'selected' : ''}>跟随快读（默认）</option>` : ''}${configuredConns.map(c => `<option value="${esc(c.id)}" ${draft.connection_id === c.id ? 'selected' : ''}>${esc(c.vision?.status === 'unsupported' && (key === 'conversation' || key === 'pi_session') ? `${c.name}（不支持看图）` : c.name)}</option>`).join('')}</select>
          <select data-role-key="${key}" data-role-field="model" aria-label="${esc(title)}模型" ${followingFast ? 'disabled' : ''}>${followingFast ? '<option value="">随快读模型</option>' : modelOptions.map(m => { const baseLabel = m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id; const tag = m.vision === 'unsupported' && (key === 'conversation' || key === 'pi_session') ? ' · 不支持看图' : ''; return `<option value="${esc(m.id)}" ${draft.model === m.id ? 'selected' : ''}>${esc(baseLabel + tag)}</option>`; }).join('')}</select>
          ${thinkingChip}
        </div>
      </div>`;
  }).join('') : '<p class="models-empty-note">请先在下方「聊天模型来源」接入订阅或 API</p>';

  const overrideRoles = roleMeta.filter(item => !item.managedThinking);
  const deepDraft = view.routingDraft.deepDiscuss || { mode: 'auto', connection_id: '', model: '', thinking_level: '', engine_id: '', effort: '' };
  const hasManualDeepOverride = deepDraft.mode !== 'auto';
  const hasManualThinkingOverride = overrideRoles.some(({ key }) => Boolean(view.routingDraft.roles[key]?.thinking_level));
  const enabledEngines = data.enabledEngines || [];
  const deepChatModels = deepDraft.mode === 'chat' ? modelsForConnection(data, deepDraft.connection_id) : [];
  const deepChatOpts = deepChatModels.some(m => m.id === deepDraft.model) || !deepDraft.model
    ? deepChatModels
    : [{ id: deepDraft.model, name: deepDraft.model }, ...deepChatModels];
  const deepChatThinkingOpts = deepDraft.mode === 'chat'
    ? thinkingForRole(data, deepDraft.connection_id, deepDraft.model, deepDraft.thinking_level)
    : [];
  const deepSelectedEng = deepDraft.mode === 'engine' ? enabledEngines.find(e => e.id === deepDraft.engine_id) : null;
  const deepEngModels = deepSelectedEng?.models || [];
  const deepEngOpts = deepEngModels.some(m => m.id === deepDraft.model) || !deepDraft.model
    ? deepEngModels
    : [{ id: deepDraft.model, name: deepDraft.model }, ...deepEngModels];
  const deepOverrideHtml = `<div class="models-advanced-row">
      <span class="models-role-label">方案深思</span>
      <select data-deep-field="mode" aria-label="方案深思模式">
        <option value="auto" ${deepDraft.mode === 'auto' ? 'selected' : ''}>自动托管（按家底与油箱自动择优）</option>
        <option value="chat" ${deepDraft.mode === 'chat' ? 'selected' : ''}>手动指定聊天模型</option>
        ${enabledEngines.length ? `<option value="engine" ${deepDraft.mode === 'engine' ? 'selected' : ''}>手动指定工作引擎（只读热会话）</option>` : ''}
        <option value="off" ${deepDraft.mode === 'off' ? 'selected' : ''}>关闭（始终仅用常规主脑）</option>
      </select>
    </div>${deepDraft.mode === 'chat' ? `<div class="models-advanced-row">
      <span class="models-role-label">深思聊天</span>
      <div class="models-role-controls">
        <select data-deep-field="connection_id" aria-label="深思聊天连接">${configuredConns.map(c => `<option value="${esc(c.id)}" ${deepDraft.connection_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
        <select data-deep-field="model" aria-label="深思聊天模型">${deepChatOpts.map(m => `<option value="${esc(m.id)}" ${deepDraft.model === m.id ? 'selected' : ''}>${esc(m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id)}</option>`).join('')}</select>
        <select data-deep-field="thinking_level" aria-label="深思聊天思考深度"><option value="" ${!deepDraft.thinking_level ? 'selected' : ''}>自动最强（含 max）</option>${deepChatThinkingOpts.map(lv => `<option value="${esc(lv)}" ${deepDraft.thinking_level === lv ? 'selected' : ''}>${esc(thinkingLabel(lv))}</option>`).join('')}</select>
      </div>
    </div>` : ''}${deepDraft.mode === 'engine' && enabledEngines.length ? `<div class="models-advanced-row">
      <span class="models-role-label">深思引擎</span>
      <div class="models-role-controls">
        <select data-deep-field="engine_id" aria-label="深思工作引擎">${enabledEngines.map(e => `<option value="${esc(e.id)}" ${deepDraft.engine_id === e.id ? 'selected' : ''}>${esc(e.name)}</option>`).join('')}</select>
        <select data-deep-field="model" aria-label="深思引擎模型"><option value="" ${!deepDraft.model ? 'selected' : ''}>沿用引擎深度档模型</option>${deepEngOpts.map(m => `<option value="${esc(m.id)}" ${deepDraft.model === m.id ? 'selected' : ''}>${esc(m.name && m.name !== m.id ? m.name : m.id)}</option>`).join('')}</select>
        <select data-deep-field="effort" aria-label="深思引擎思考深度">${effortOptions.map(lv => `<option value="${esc(lv)}" ${deepDraft.effort === lv ? 'selected' : ''}>${lv || '沿用深度档'}</option>`).join('')}</select>
      </div>
    </div>` : ''}`;

  const advancedThinkingHtml = configuredConns.length ? `<details class="models-advanced-thinking" ${hasManualThinkingOverride || hasManualDeepOverride ? 'open' : ''}>
      <summary>高级思考深度与方案深思覆写（可选）${hasManualThinkingOverride || hasManualDeepOverride ? ' · 已启用手动覆写' : ''}</summary>
      <div class="models-advanced-thinking-body">
        ${overrideRoles.map(({ key, title }) => {
        const draft = view.routingDraft.roles[key] || { connection_id: '', model: '', thinking_level: '' };
        const thinkingOpts = thinkingForRole(data, draft.connection_id, draft.model, draft.thinking_level);
        const autoLevel = resolveSemanticThinkingPreview(data, draft.connection_id, draft.model, key, activeWorkStyle);
        return `<div class="models-advanced-row">
            <span class="models-role-label">${esc(title)}</span>
            <select data-role-key="${key}" data-role-field="thinking_level" aria-label="${esc(title)}高级思考深度覆写"><option value="" ${!draft.thinking_level ? 'selected' : ''}>${esc(autoLevel ? `跟随工作风格（${thinkingLabel(autoLevel)}）` : '跟随工作风格（推荐）')}</option>${thinkingOpts.map(lv => `<option value="${esc(lv)}" ${draft.thinking_level === lv ? 'selected' : ''}>${esc(thinkingLabel(lv))}</option>`).join('')}</select>
          </div>`;
      }).join('')}
        ${deepOverrideHtml}
        <small class="models-empty-note">快读与任务监督固定由系统托管最低思考档；方案深思默认由系统幕后自动匹配最强可用脑子，并随油箱余量自适应收放。</small>
      </div>
    </details>` : '';
  return { workStylePicker, chatRoleRows, advancedThinkingHtml };
}

function renderEngineRoutes(enabledEngines, esc, icon) {
  const engineBlocks = enabledEngines.length ? enabledEngines.map(eng => {
    const engDraft = view.routingDraft.engines[eng.id] || {};
    const isRefreshing = view.refreshingEngineId === eng.id;
    const baseModels = eng.models || [];
    return `<div class="models-engine-role-block">
        <div class="models-engine-role-head">
          <span class="models-provider-monogram executor">${globalThis.SummonModelIcons.svg({ role: 'executor', id: eng.id, kind: eng.id }, 18)}</span>
          <strong>${esc(eng.name)}</strong>
          <button type="button" class="text-button" data-action="models-refresh-engine-models" data-id="${esc(eng.id)}" ${isRefreshing || view.busy ? 'disabled' : ''}>${icon('refresh', 13)} ${isRefreshing ? '刷新中…' : '刷新列表'}</button>
        </div>
        ${tierMeta.map(({ key, title, required }) => {
        const td = engDraft[key] || { model: '', effort: '' };
        const opts = baseModels.some(m => m.id === td.model) || !td.model
          ? baseModels
          : [{ id: td.model, name: td.model }, ...baseModels];
        const matchedModel = opts.find(m => m.id === td.model);
        const hasExplicitEfforts = Array.isArray(matchedModel?.efforts);
        const availEfforts = !td.model
          ? ['']
          : hasExplicitEfforts
            ? (matchedModel.efforts.length ? [...new Set([...matchedModel.efforts, td.effort].filter(Boolean))] : [''])
            : effortOptions;
        const effortDisabled = !td.model || (hasExplicitEfforts && !matchedModel.efforts.length);
        return `<div class="models-tier-row">
            <span class="models-role-label">${esc(title)}</span>
            <div class="models-tier-controls">
              <select data-eng-id="${esc(eng.id)}" data-eng-tier="${key}" data-eng-field="model" aria-label="${esc(eng.name)}${esc(title)}模型">${required ? '' : `<option value="" ${!td.model ? 'selected' : ''}>不启用</option>`}${opts.map(m => `<option value="${esc(m.id)}" ${td.model === m.id ? 'selected' : ''}>${esc(m.name && m.name !== m.id ? m.name : m.id)}</option>`).join('')}</select>
              <select data-eng-id="${esc(eng.id)}" data-eng-tier="${key}" data-eng-field="effort" aria-label="${esc(title)}思考深度" ${effortDisabled ? 'disabled' : ''}>${availEfforts.map(lv => `<option value="${esc(lv)}" ${td.effort === lv ? 'selected' : ''}>${lv || '默认'}</option>`).join('')}</select>
            </div>
          </div>`;
      }).join('')}
      </div>`;
  }).join('') : '<p class="models-empty-note">暂未启用工作引擎，可在下方「工作引擎（本机 CLI）」一键启用</p>';
  return engineBlocks;
}

function renderChatSources(data, esc, icon) {
  // 3. Chat Model Sources: Clean 3-column pillars (Codex / Grok / API) + single focused compact panel
  const chatPanelHtml = view.chatTab === 'api'
    ? renderApiPanel(data, esc, icon)
    : renderSubscriptionPanel(data, view.chatTab, esc, icon);

  const chatSourcesSection = `<section class="models-section-card is-chat">
      <div class="models-section-head">
        <div class="models-section-head-main">
          <div class="models-section-title-row">
            <span class="model-source-dot"></span>
            <h2>聊天模型来源</h2>
            <span class="models-scope-pill">仅用于聊天 · 快读 · 独立 Pi</span>
          </div>
          <p class="models-section-desc">按需接入 Codex 订阅、Grok 订阅或通用 API，仅用于群聊对话与快读，不影响下方工作引擎。</p>
        </div>
      </div>
      ${renderChatPillarTiles(data, esc)}
      ${chatPanelHtml}
    </section>`;
  return chatSourcesSection;
}

export { render };
