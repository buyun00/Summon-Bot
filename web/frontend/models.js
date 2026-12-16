import {
  quotaCard, renderCardMeters, sortEngineList, tankIconDescriptor, tankMetrics, usageBody,
} from './models/quota.js';
import {
  connectionsOfKind, defaults, editorThinkingChoices, modelChoices, modelsForConnection,
  reconcileEditor, selectTabEditor, syncRoutingDraft,
} from './models/routing.js';
import { render } from './models/settings.js';
import { ACP_PRESETS, kinds, roleMeta, thinkingChoices, tierMeta, view } from './models/state.js';

let bindings, loginTimer, usageTimer, loading, invalidateSidebar;

function notifyRender(forceSettings = false) {
  bindings?.render?.(forceSettings);
}

function sidebar({ esc, icon, invalidate }) {
  invalidateSidebar = invalidate;
  const current = view.summary;
  const allTanks = Array.isArray(current?.tanks) ? current.tanks : [];
  if (!allTanks.length) return '';

  const tankById = new Map(allTanks.map(t => [t.id, t]));
  const rawSlots = Array.isArray(current?.sidebarSlots) && current.sidebarSlots.length
    ? current.sidebarSlots.map(s => ({ tank: tankById.get(s.tankId), roleLabel: s.roleLabel || '' })).filter(s => s.tank)
    : [];
  const shownSlots = rawSlots.length
    ? rawSlots.slice(0, 2)
    : allTanks.slice(0, 2).map((tank, idx) => ({
        tank,
        roleLabel: tank.sidebarRole || (idx === 0 && tank.connectionIds?.length ? '聊天' : (tank.engineIds?.length ? '主引擎' : '')),
      }));

  const shownIds = new Set(shownSlots.map(s => s.tank.id));
  const hiddenTanks = allTanks.filter(t => !shownIds.has(t.id));
  const hiddenAlert = hiddenTanks.some(t => t.alert);
  const moreBadge = hiddenTanks.length > 0
    ? `<span class="quota-more-badge ${hiddenAlert ? 'is-low' : ''}" aria-hidden="true">+${hiddenTanks.length}</span>`
    : '';

  const selected = view.quotaId ? (tankById.get(view.quotaId) || allTanks[0]) : null;
  const selectedUses = selected?.uses?.length ? selected.uses.map(u => u.label).join(' · ') : '已接入账号';

  const popover = selected ? `<aside class="quota-popover" id="model-quota-popover" role="dialog" aria-label="全部订阅与 API 额度">
      <header class="quota-popover-head">
        <div class="quota-popover-title"><strong>全部额度</strong><small>${allTanks.length} 项</small></div>
        <div class="quota-popover-head-actions">
          <button type="button" class="icon-button" data-action="models-refresh-usage" title="刷新额度" aria-label="刷新额度" ${view.busy || view.refreshingUsage ? 'disabled' : ''}>${icon('refresh', 14)}</button>
          <button type="button" class="icon-button" data-action="models-quota-close" aria-label="关闭">${icon('close', 16)}</button>
        </div>
      </header>
      <div class="quota-popover-grid ${allTanks.length === 1 ? 'is-single' : ''}">
        ${allTanks.map(t => {
        const m = tankMetrics(t);
        const isCur = t.id === selected.id;
        const cardCls = [
          'quota-popover-card',
          isCur ? 'is-current' : '',
          m.hasLow ? 'is-low' : '',
          t.stale ? 'is-stale' : '',
        ].filter(Boolean).join(' ');
        return `<button type="button" class="${cardCls}" data-action="models-quota-pick" data-id="${esc(t.id)}" aria-pressed="${isCur}">
            <div class="quota-card-top"><span class="quota-card-brand">${globalThis.SummonModelIcons.svg(tankIconDescriptor(t), 13)}<span>${esc(t.shortLabel || t.brand || t.name)}</span></span>${t.sidebarRole ? `<span class="quota-popover-role-pill">${esc(t.sidebarRole)}</span>` : ''}</div>
            ${renderCardMeters(t, esc)}
          </button>`;
      }).join('')}
      </div>
      <div class="quota-popover-detail">
        <div class="quota-popover-detail-head">
          <span class="quota-popover-icon">${globalThis.SummonModelIcons.svg(tankIconDescriptor(selected), 18)}</span>
          <div><strong>${esc(selected.name || selected.shortLabel)}</strong><small>${esc(selectedUses)}${selected.identity ? ` · ${esc(selected.identity)}` : ''}</small></div>
        </div>
        <div class="quota-popover-usage">${usageBody(selected.usage, esc)}</div>
      </div>
      <footer><button type="button" data-action="open-settings" data-tab="models">模型与本机工具 ${icon('arrow', 14)}</button></footer>
    </aside>` : '';

  return `<section class="sidebar-models" aria-label="当前聊天与主工作引擎额度"><div class="quota-cards-wrap count-${shownSlots.length}">${moreBadge}${shownSlots.map(({ tank, roleLabel }) => quotaCard(tank, roleLabel, esc, Boolean(selected))).join('')}</div>${popover}</section>`;
}

function closeQuota() {
  view.quotaId = null; document.querySelector('.quota-popover')?.remove();
  for (const button of document.querySelectorAll('[data-action="models-quota"]')) button.setAttribute('aria-expanded', 'false');
  invalidateSidebar?.();
}

function start(provided) {
  bindings = provided;
  if (!usageTimer) {
    usageTimer = setInterval(() => { if (!document.hidden) void updateUsage(false); }, 60000);
    void updateUsage(false);
  }
}

async function load(api, render, toast, refresh, { force = false } = {}) {
  start({ api, render, toast, refresh });
  if (!force && view.data && Date.now() - view.loadedAt < 15000) return;
  if (loading) return loading;
  loading = Promise.all([
    api('/api/model-settings'),
    api('/api/engines').catch(() => null),
    api('/api/host-experience').catch(() => null),
  ]).then(([data, engRes, expRes]) => {
    view.data = data;
    view.loadedAt = Date.now();
    view.summary = data;
    view.error = '';
    if (Array.isArray(engRes?.items)) {
      view.engines = sortEngineList(engRes.items);
    }
    if (Array.isArray(engRes?.discovered)) view.discoveredTools = engRes.discovered;
    if (engRes?.known_tools && typeof engRes.known_tools === 'object') view.knownTools = engRes.known_tools;
    if (expRes) {
      view.hostExperience = { content: String(expRes.content || ''), updated_at: expRes.updated_at || null, mtime_ms: Number(expRes.mtime_ms) || 0, loaded: true };
    }
    syncRoutingDraft(data);
    reconcileEditor(data);
  }).catch(error => { view.error = error.message; }).finally(() => { loading = null; });
  return loading;
}

let lastUsageSig = '';
async function updateUsage(force) {
  if (!bindings) return;
  if (force) { view.refreshingUsage = true; invalidateSidebar?.(); notifyRender(false); }
  try {
    const summary = await bindings.api('/api/model-settings/usage', 'POST', { force });
    const nextSig = JSON.stringify(summary || null);
    view.summary = summary;
    if (force || nextSig !== lastUsageSig) {
      lastUsageSig = nextSig;
      invalidateSidebar?.();
      notifyRender(false);
    }
  } catch (error) { if (force) bindings.toast(error.message, true); }
  finally {
    if (force) { view.refreshingUsage = false; invalidateSidebar?.(); notifyRender(false); }
  }
}

async function fetchChoices(id, discover = false) {
  const value = await bindings.api(`/api/model-settings/connections/${encodeURIComponent(id)}/models${discover ? '?discover=1' : ''}`);
  const list = value.models || [];
  view.connModelsCache[id] = list;
  if (view.editor?.id === id) view.choices = list;
}

async function pollLogin(id) {
  clearTimeout(loginTimer);
  try {
    view.login = await bindings.api(`/api/model-settings/connections/${encodeURIComponent(id)}/login`);
    if (['starting', 'waiting'].includes(view.login.status)) loginTimer = setTimeout(() => { void pollLogin(id); }, 2000);
    if (view.login.status === 'completed') {
      view.data = await bindings.api('/api/model-settings'); view.summary = view.data;
      syncRoutingDraft(view.data);
      const found = view.data.connections.find(item => item.id === id);
      if (found) {
        view.chatTab = found.kind;
        view.editor = { ...found, apiKey: '' };
      }
      bindings.toast('订阅已连接');
      await bindings.refresh?.();
    }
    notifyRender(true);
  } catch (error) { view.error = error.message; notifyRender(true); }
}

async function beginLogin(id) {
  view.login = await bindings.api(`/api/model-settings/connections/${encodeURIComponent(id)}/login`, 'POST', {});
  notifyRender(true); void pollLogin(id);
}

async function quickStartOAuth(kind) {
  if (view.busy || !['codex', 'grok'].includes(kind)) return;
  const existingCount = connectionsOfKind(view.data, kind).length;
  const base = defaults(kind);
  if (existingCount > 0) base.name = `${kinds[kind]} ${existingCount + 1}`;
  const previousIds = new Set((view.data?.connections || []).map(item => item.id));
  view.busy = true; view.error = ''; view.testResult = null; notifyRender(true);
  try {
    view.data = await bindings.api('/api/model-settings/connections', 'POST', base);
    syncRoutingDraft(view.data);
    const entry = view.data.connections.find(item => !previousIds.has(item.id));
    view.chatTab = kind;
    view.editor = entry ? { ...entry, apiKey: '' } : selectTabEditor(view.data, kind);
    view.summary = view.data;
    if (entry) await beginLogin(entry.id);
    await bindings.refresh?.();
  } catch (error) {
    view.error = error.message;
    bindings.toast(error.message, true);
  } finally {
    view.busy = false;
    notifyRender(true);
  }
}

async function submit(form) {
  if (view.busy) return;
  const base = view.editor || defaults(form.elements.kind?.value || view.chatTab || 'api');
  const payload = { ...base, ...Object.fromEntries(new FormData(form)), allowNoKey: form.elements.allowNoKey?.checked === true };
  delete payload.preset;
  delete payload.thinkingLevels;
  delete payload.effectivePurposes;
  delete payload.effectiveBudget;
  delete payload.availableModels;
  delete payload.vision;
  payload.thinkingLevel = (payload.thinkingLevel || '').trim() || null;
  const previousIds = new Set(view.data.connections.map(item => item.id));
  view.busy = true; view.error = ''; view.testResult = null; notifyRender(true);
  try {
    view.data = await bindings.api('/api/model-settings/connections', 'POST', payload);
    syncRoutingDraft(view.data);
    const entry = view.data.connections.find(item => payload.id ? item.id === payload.id : !previousIds.has(item.id));
    if (entry) {
      view.chatTab = entry.kind;
      view.editor = { ...entry, apiKey: '' };
    }
    view.summary = view.data;
    if (entry && entry.kind !== 'api' && !entry.configured) await beginLogin(entry.id);
    else bindings.toast('已保存');
    await bindings.refresh?.();
  } catch (error) {
    view.error = error.message;
    bindings.toast(error.message, true);
    if (error.code === 'vision_unsupported_for_chat' || error.code === 'vision_probe_inconclusive' || /不支持图片输入|连接已保存/.test(String(error.message || ''))) {
      try {
        view.data = await bindings.api('/api/model-settings');
        view.summary = view.data;
        syncRoutingDraft(view.data);
        reconcileEditor(view.data);
      } catch {}
    }
  }
  finally { view.busy = false; notifyRender(true); }
}

async function submitRouting() {
  if (view.busy || !view.routingDraft) return;
  view.busy = true; view.error = ''; notifyRender(true);
  try {
    const roleRouting = {};
    for (const { key, optionalFollowFast, managedThinking } of roleMeta) {
      const slot = view.routingDraft.roles[key];
      if (optionalFollowFast && !slot?.connection_id) {
        roleRouting[key] = null;
      } else if (slot?.connection_id && slot?.model?.trim()) {
        roleRouting[key] = {
          connection_id: slot.connection_id,
          model: slot.model.trim(),
          thinking_level: managedThinking ? null : (slot.thinking_level?.trim() || null),
        };
      }
    }
    const engineRouting = {};
    for (const [engId, tiers] of Object.entries(view.routingDraft.engines || {})) {
      const packed = {};
      for (const { key } of tierMeta) {
        const t = tiers[key];
        if (t?.model?.trim()) {
          packed[key] = {
            model: t.model.trim(),
            effort: t.effort?.trim() || null,
            when: t.when?.trim() || '',
          };
        }
      }
      if (Object.keys(packed).length) engineRouting[engId] = packed;
    }
    const rawDeep = view.routingDraft.deepDiscuss || { mode: 'auto' };
    let deepDiscuss = { mode: 'auto' };
    if (rawDeep.mode === 'off') {
      deepDiscuss = { mode: 'off' };
    } else if (rawDeep.mode === 'chat' && rawDeep.connection_id) {
      deepDiscuss = {
        mode: 'chat',
        connection_id: rawDeep.connection_id,
        ...(rawDeep.model?.trim() ? { model: rawDeep.model.trim() } : {}),
        thinking_level: rawDeep.thinking_level?.trim() || null,
      };
    } else if (rawDeep.mode === 'engine' && rawDeep.engine_id) {
      deepDiscuss = {
        mode: 'engine',
        engine_id: rawDeep.engine_id,
        ...(rawDeep.model?.trim() ? { model: rawDeep.model.trim() } : {}),
        ...(rawDeep.effort?.trim() ? { effort: rawDeep.effort.trim() } : {}),
      };
    }
    view.data = await bindings.api('/api/model-settings/routing', 'POST', {
      workStyle: view.routingDraft.workStyle || 'balanced',
      roleRouting,
      engineRouting,
      deepDiscuss,
      autoGrantPurposeConnections: view.routingDraft.autoGrantPurposeConnections !== false,
    });
    view.summary = view.data;
    syncRoutingDraft(view.data);
    invalidateSidebar?.();
    bindings.toast('模型分配已保存');
    await bindings.refresh?.();
  } catch (error) {
    view.error = error.message;
    bindings.toast(error.message, true);
    if (error.code === 'vision_unsupported_for_chat' || error.code === 'vision_probe_inconclusive' || /不支持图片输入|连接已保存/.test(String(error.message || ''))) {
      try {
        view.data = await bindings.api('/api/model-settings');
        view.summary = view.data;
        syncRoutingDraft(view.data);
        reconcileEditor(view.data);
      } catch {}
    }
  }
  finally { view.busy = false; notifyRender(true); }
}

async function runAutoRecommend() {
  if (view.busy || view.autoRecommending) return;
  view.autoRecommending = true; view.error = ''; notifyRender(true);
  try {
    const result = await bindings.api('/api/model-settings/auto-recommend', 'POST', { apply: true });
    view.data = result;
    view.summary = result;
    syncRoutingDraft(result);
    invalidateSidebar?.();
    bindings.toast(result.autoRecommendation?.rationale || 'AI 已自动填写');
    await bindings.refresh?.();
  } catch (error) { view.error = error.message; bindings.toast(error.message, true); }
  finally { view.autoRecommending = false; notifyRender(true); }
}

async function refreshEngineModels(engineId) {
  if (!engineId || view.refreshingEngineId) return;
  view.refreshingEngineId = engineId; notifyRender(true);
  try {
    const res = await bindings.api(`/api/engines/${encodeURIComponent(engineId)}/models?fresh=1`);
    const target = (view.data?.enabledEngines || []).find(e => e.id === engineId);
    if (target && Array.isArray(res?.models)) target.models = res.models;
    bindings.toast(`已刷新（${res?.models?.length || 0} 个模型）`);
  } catch (error) { bindings.toast(error.message, true); }
  finally { view.refreshingEngineId = null; notifyRender(true); }
}

async function refreshLocalSources() {
  if (view.refreshingLocal) return;
  view.refreshingLocal = true; notifyRender(true);
  try {
    const local = await bindings.api('/api/model-settings/local');
    if (view.data) view.data.localSubscriptions = local;
    const found = (local?.sources || []).filter(s => s.available).map(s => s.name);
    bindings.toast(found.length ? `检测到本机订阅：${found.join('、')}` : '暂未检测到本机 Codex / Grok 登录');
  } catch (error) { bindings.toast(error.message, true); }
  finally { view.refreshingLocal = false; notifyRender(true); }
}

async function refreshEnginesList() {
  if (view.refreshingEngines) return;
  view.refreshingEngines = true; notifyRender(true);
  try {
    const [engRes, data, expRes] = await Promise.all([
      bindings.api('/api/engines'),
      bindings.api('/api/model-settings'),
      bindings.api('/api/host-experience').catch(() => null),
    ]);
    view.data = data;
    view.summary = data;
    view.loadedAt = Date.now();
    if (Array.isArray(engRes?.items)) {
      view.engines = sortEngineList(engRes.items);
    }
    if (Array.isArray(engRes?.discovered)) view.discoveredTools = engRes.discovered;
    if (engRes?.known_tools && typeof engRes.known_tools === 'object') view.knownTools = engRes.known_tools;
    if (expRes) {
      view.hostExperience = { content: String(expRes.content || ''), updated_at: expRes.updated_at || null, mtime_ms: Number(expRes.mtime_ms) || 0, loaded: true };
    }
    syncRoutingDraft(data);
    invalidateSidebar?.();
    bindings.toast('已重新检测本机工具与能力');
  } catch (error) { bindings.toast(error.message, true); }
  finally { view.refreshingEngines = false; notifyRender(true); }
}

async function saveHostExperience(form) {
  if (view.savingExperience || !bindings || !view.hostExperience?.loaded) return;
  const content = String(form.elements.content?.value || '');
  view.savingExperience = true;
  notifyRender(true);
  try {
    const payload = { content, ...(typeof view.hostExperience?.mtime_ms === 'number' ? { expected_mtime_ms: view.hostExperience.mtime_ms } : {}) };
    const saved = await bindings.api('/api/host-experience', 'PUT', payload);
    view.hostExperienceDraft = null;
    view.hostExperience = { content: String(saved?.content || ''), updated_at: saved?.updated_at || null, mtime_ms: Number(saved?.mtime_ms) || 0, loaded: true };
    bindings.toast(view.hostExperience.content ? '全局活经验已保存（Bot 与工作工具同步生效）' : '全局活经验已清空');
  } catch (error) {
    bindings.toast(error.message || '保存失败', true);
    if (error?.status === 409) {
      try {
        const fresh = await bindings.api('/api/host-experience');
        view.hostExperienceDraft = null;
        view.hostExperience = { content: String(fresh?.content || ''), updated_at: fresh?.updated_at || null, mtime_ms: Number(fresh?.mtime_ms) || 0, loaded: true };
      } catch {}
    }
  } finally {
    view.savingExperience = false;
    notifyRender(true);
  }
}

async function testConnection(id) {
  if (!id || view.testingId) return;
  view.testingId = id;
  view.testResult = null;
  notifyRender(true);
  try {
    const res = await bindings.api(`/api/model-settings/connections/${encodeURIComponent(id)}/test`, 'POST', {});
    view.testResult = { id, ok: true, latencyMs: res.latencyMs, model: res.model, preview: res.preview, vision: res.vision || null };
    const vStatus = res.vision?.status;
    if (vStatus === 'unsupported') {
      bindings.toast(`连通 ${res.latencyMs}ms · 实测不支持看图，仅可用于快读/观察`, true);
    } else if (vStatus === 'supported') {
      bindings.toast(`连通 ${res.latencyMs}ms · 支持看图`);
    } else {
      bindings.toast(`连接正常（${res.latencyMs}ms）`);
    }
    try {
      view.data = await bindings.api('/api/model-settings');
      view.summary = view.data;
      syncRoutingDraft(view.data);
    } catch {}
  } catch (error) {
    view.testResult = { id, ok: false, message: error.message };
    bindings.toast(error.message, true);
  } finally {
    view.testingId = null;
    notifyRender(true);
  }
}

async function toggleEngine(engineId, enabled) {
  if (!engineId || view.togglingEngineId) return;
  view.togglingEngineId = engineId;
  notifyRender(true);
  try {
    const updated = await bindings.api(`/api/engines/${encodeURIComponent(engineId)}`, 'PATCH', { enabled });
    const [data, engRes] = await Promise.all([
      bindings.api('/api/model-settings'),
      bindings.api('/api/engines'),
    ]);
    view.data = data;
    view.summary = data;
    view.loadedAt = Date.now();
    if (Array.isArray(engRes?.items)) {
      view.engines = sortEngineList(engRes.items);
    }
    syncRoutingDraft(data);
    invalidateSidebar?.();
    bindings.toast(updated.enabled ? `已启用「${updated.name}」` : `已停用「${updated.name}」`);
    await bindings.refresh?.();
  } catch (error) {
    view.error = error.message;
    bindings.toast(error.message, true);
  } finally {
    view.togglingEngineId = null;
    notifyRender(true);
  }
}

async function saveAcpEngine(form) {
  if (view.busy) return;
  const raw = Object.fromEntries(new FormData(form));
  const payload = {
    ...(raw.id?.trim() ? { id: raw.id.trim() } : {}),
    name: (raw.name || '').trim(),
    command: (raw.command || '').trim(),
    args: (raw.args || '').trim(),
    summary: (raw.summary || '').trim(),
    env_slots: (raw.env_slots || '').trim(),
  };
  view.busy = true; view.error = ''; notifyRender(true);
  try {
    const saved = await bindings.api('/api/engines', 'POST', payload);
    const [engRes, data] = await Promise.all([
      bindings.api('/api/engines'),
      bindings.api('/api/model-settings'),
    ]);
    view.data = data;
    view.summary = data;
    view.loadedAt = Date.now();
    if (Array.isArray(engRes?.items)) {
      view.engines = sortEngineList(engRes.items);
    }
    view.acpEditor = null;
    syncRoutingDraft(data);
    invalidateSidebar?.();
    bindings.toast(saved.installed ? `已接入 ACP 工具「${saved.name}」` : `已保存 ACP 工具「${saved.name}」（暂未检测到本机 CLI）`);
    await bindings.refresh?.();
  } catch (error) {
    view.error = error.message;
    bindings.toast(error.message, true);
  } finally {
    view.busy = false;
    notifyRender(true);
  }
}

async function removeEngine(engineId) {
  if (!engineId || view.togglingEngineId || view.busy) return;
  const target = view.engines.find(e => e.id === engineId);
  if (!globalThis.confirm?.(`确定移除自定义工具「${target?.name || engineId}」吗？`)) return;
  view.togglingEngineId = engineId;
  notifyRender(true);
  try {
    await bindings.api(`/api/engines/${encodeURIComponent(engineId)}`, 'DELETE', {});
    const [engRes, data] = await Promise.all([
      bindings.api('/api/engines'),
      bindings.api('/api/model-settings'),
    ]);
    view.data = data;
    view.summary = data;
    view.loadedAt = Date.now();
    if (Array.isArray(engRes?.items)) {
      view.engines = sortEngineList(engRes.items);
    }
    syncRoutingDraft(data);
    invalidateSidebar?.();
    bindings.toast(`已移除工具「${target?.name || engineId}」`);
    await bindings.refresh?.();
  } catch (error) {
    view.error = error.message;
    bindings.toast(error.message, true);
  } finally {
    view.togglingEngineId = null;
    notifyRender(true);
  }
}

async function act(action, element, provided) {
  bindings = provided;
  if (action === 'models-quota') { view.quotaId = view.quotaId === element.dataset.id ? null : element.dataset.id; return provided.render(); }
  if (action === 'models-quota-pick') { view.quotaId = element.dataset.id; return provided.render(); }
  if (action === 'models-quota-close') return closeQuota();
  if (action === 'models-refresh-usage') return updateUsage(true);
  if (action === 'models-auto-recommend') return runAutoRecommend();
  if (action === 'models-work-style') {
    const nextStyle = element.dataset.style;
    if (view.routingDraft && ['balanced', 'economy', 'deep'].includes(nextStyle)) {
      view.routingDraft.workStyle = nextStyle;
      for (const { key, managedThinking } of roleMeta) {
        if (!managedThinking && view.routingDraft.roles?.[key]) {
          view.routingDraft.roles[key].thinking_level = '';
        }
      }
      notifyRender(true);
    }
    return;
  }
  if (action === 'models-refresh-engine-models') return refreshEngineModels(element.dataset.id);
  if (action === 'models-redetect-local') return refreshLocalSources();
  if (action === 'models-refresh-engines') return refreshEnginesList();
  if (action === 'models-test') return testConnection(element.dataset.id);
  if (action === 'models-engine-toggle') return toggleEngine(element.dataset.id, element.dataset.enabled === '1');
  if (action === 'models-engine-remove') return removeEngine(element.dataset.id);
  if (action === 'models-acp-open') { view.acpEditor = { _preset: 'custom', id: '', name: '', command: '', args: 'acp', env_slots: '', summary: '' }; return notifyRender(true); }
  if (action === 'models-acp-close') { view.acpEditor = null; return notifyRender(true); }
  if (action === 'models-acp-preset') {
    const preset = ACP_PRESETS.find(p => p.id === element.dataset.preset);
    if (preset) view.acpEditor = { _preset: preset.id, id: preset.id === 'custom' ? '' : preset.id, name: preset.name, command: preset.command, args: preset.args, env_slots: preset.env_slots, summary: preset.summary };
    return notifyRender(true);
  }
  if (action === 'models-quick-oauth') return quickStartOAuth(element.dataset.kind);
  if (action === 'models-reload') { view.loadedAt = 0; await load(provided.api, provided.render, provided.toast, provided.refresh, { force: true }); return notifyRender(true); }
  return actOnConnection(action, element, provided);
}

document.addEventListener('click', event => {
  if (!view.quotaId) return;
  if (event.target.closest('.quota-popover [data-action="open-settings"]')) { queueMicrotask(closeQuota); return; }
  if (!event.target.closest('.quota-popover,.quota-card')) closeQuota();
});
document.addEventListener('keydown', event => { if (event.key === 'Escape' && view.quotaId) closeQuota(); });
document.addEventListener('submit', event => {
  if (event.target.id === 'model-connection-form') { event.preventDefault(); void submit(event.target); }
  if (event.target.id === 'model-routing-form') { event.preventDefault(); void submitRouting(); }
  if (event.target.id === 'acp-engine-form') { event.preventDefault(); void saveAcpEngine(event.target); }
  if (event.target.id === 'host-experience-form') { event.preventDefault(); void saveHostExperience(event.target); }
});
document.addEventListener('input', event => {
  if (event.target.closest('#host-experience-form') && event.target.name === 'content') {
    view.hostExperienceDraft = event.target.value;
    return;
  }
  if (event.target.closest('#acp-engine-form') && event.target.name && view.acpEditor) {
    view.acpEditor[event.target.name] = event.target.value;
    return;
  }
  if (!event.target.closest('#model-connection-form') || !event.target.name) return;
  if (!view.editor) view.editor = defaults(view.chatTab || 'api');
  view.editor[event.target.name] = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
});
document.addEventListener('change', event => {
  if (event.target.closest('#model-routing-form') && view.routingDraft) {
    if (event.target.dataset.deepField) {
      const field = event.target.dataset.deepField;
      if (!view.routingDraft.deepDiscuss) {
        view.routingDraft.deepDiscuss = { mode: 'auto', connection_id: '', model: '', thinking_level: '', engine_id: '', effort: '' };
      }
      const deep = view.routingDraft.deepDiscuss;
      deep[field] = event.target.value;
      if (field === 'mode') {
        if (deep.mode === 'chat') {
          const configured = (view.data?.connections || []).filter(c => c.configured === true);
          const conn = configured.find(c => c.id === deep.connection_id) || configured.find(c => c.id === view.data?.activeId) || configured[0];
          deep.connection_id = conn?.id || '';
          const models = deep.connection_id ? modelsForConnection(view.data, deep.connection_id) : [];
          deep.model = models[0]?.id || conn?.model || '';
          deep.thinking_level = '';
        } else if (deep.mode === 'engine') {
          const engines = view.data?.enabledEngines || [];
          const eng = engines.find(e => e.id === deep.engine_id) || engines[0];
          deep.engine_id = eng?.id || '';
          deep.model = '';
          deep.effort = '';
        }
        notifyRender(true);
      } else if (field === 'connection_id') {
        const models = modelsForConnection(view.data, deep.connection_id);
        const conn = (view.data?.connections || []).find(c => c.id === deep.connection_id);
        deep.model = models[0]?.id || conn?.model || '';
        deep.thinking_level = '';
        notifyRender(true);
      } else if (field === 'model' || field === 'engine_id') {
        if (field === 'engine_id') { deep.model = ''; deep.effort = ''; }
        else if (deep.mode === 'chat') { deep.thinking_level = ''; }
        notifyRender(true);
      } else {
        notifyRender(true);
      }
      return;
    }
    if (event.target.dataset.roleKey) {
      const roleKey = event.target.dataset.roleKey;
      const field = event.target.dataset.roleField;
      const slot = view.routingDraft.roles[roleKey];
      if (!slot) return;
      slot[field] = event.target.value;
      if (field === 'connection_id') {
        if (!slot.connection_id) {
          slot.model = '';
          slot.thinking_level = '';
          notifyRender(true);
          return;
        }
        const models = modelsForConnection(view.data, slot.connection_id);
        const conn = (view.data?.connections || []).find(c => c.id === slot.connection_id);
        slot.model = models[0]?.id || conn?.model || '';
        slot.thinking_level = '';
        notifyRender(true);
      } else if (field === 'model') {
        slot.thinking_level = '';
        notifyRender(true);
      } else if (field === 'thinking_level') {
        notifyRender(true);
      }
      return;
    }
    if (event.target.dataset.engId) {
      const engId = event.target.dataset.engId;
      const tierKey = event.target.dataset.engTier;
      const field = event.target.dataset.engField;
      const tier = view.routingDraft.engines?.[engId]?.[tierKey];
      if (!tier) return;
      tier[field] = event.target.value;
      if (field === 'model') {
        if (!tier.model) {
          tier.effort = '';
        } else {
          const eng = (view.data?.enabledEngines || []).find(e => e.id === engId);
          const matched = (eng?.models || []).find(m => m.id === tier.model);
          if (Array.isArray(matched?.efforts)) {
            if (!matched.efforts.length) tier.effort = '';
            else if (!matched.efforts.includes(tier.effort)) {
              tier.effort = matched.efforts.includes('high') ? 'high' : matched.efforts[0];
            }
          }
        }
        notifyRender(true);
      }
      return;
    }
  }
  if (!event.target.closest('#model-connection-form') || !event.target.name) return;
  if (!view.editor) view.editor = defaults(view.chatTab || 'api');
  view.editor[event.target.name] = event.target.type === 'checkbox' ? event.target.checked : event.target.value;
  if (event.target.name === 'model' || event.target.name === 'provider') {
    if (event.target.name === 'provider') view.choices = [];
    const choices = modelChoices(view.data, view.editor);
    const selected = view.data.connections.find(item => item.id === view.editor.id && item.provider === view.editor.provider);
    document.querySelector('#models-choices')?.replaceChildren(...choices.map(item => new Option(item.name || item.id, item.id)));
    document.querySelector('#models-thinking-levels')?.replaceChildren(...editorThinkingChoices(choices, view.editor, selected)
      .map(level => new Option(level === 'off' ? '关闭' : level, level)));
  }
});

globalThis.SummonModels = {
  sidebar,
  start,
  load,
  reload: (api, render, toast, refresh) => load(api, render, toast, refresh, { force: true }),
  render,
  act,
  thinkingChoices,
  sync: summary => {
    if (!summary) return;
    if (summary.activeId !== view.summary?.activeId || summary.primaryEngineId !== view.summary?.primaryEngineId || (summary.tanks?.length || 0) !== (view.summary?.tanks?.length || 0)) {
      view.loadedAt = 0;
    }
    view.summary = summary;
    invalidateSidebar?.();
  },
  syncEngines: engines => {
    if (!Array.isArray(engines)) return;
    view.engines = sortEngineList(engines);
  },
  syncHostExperience: exp => {
    if (!exp || typeof exp !== 'object') return;
    const hasUnsavedDraft = Boolean(
      view.hostExperience?.loaded
      && view.hostExperienceDraft !== undefined
      && view.hostExperienceDraft !== null
      && view.hostExperienceDraft !== view.hostExperience.content
    );
    if (hasUnsavedDraft) return;
    view.hostExperience = { content: String(exp.content || ''), updated_at: exp.updated_at || null, mtime_ms: Number(exp.mtime_ms) || 0, loaded: true };
  },
  invalidate: () => { view.loadedAt = 0; },
  current: () => view.summary,
  bind: provided => { bindings = provided; },
};

async function actOnConnection(action, element, provided) {
  if (view.busy) return;
  try {
    view.error = '';
    if (!view.data) await load(provided.api, provided.render, provided.toast, provided.refresh);
    updateConnectionEditor(action, element);
    if (action === 'models-edit') {
      const entry = view.data.connections.find(item => item.id === element.dataset.id);
      if (entry) {
        view.chatTab = entry.kind;
        view.editor = { ...entry, apiKey: '' };
        view.choices = [];
        view.login = null;
        view.testResult = null;
        await fetchChoices(entry.id).catch(() => {});
      }
    }
    if (action === 'models-discover') { view.busy = true; await fetchChoices(element.dataset.id, view.editor?.kind === 'api'); }
    if (['models-import-codex', 'models-import-grok'].includes(action)) {
      const kind = action === 'models-import-codex' ? 'codex' : 'grok';
      view.busy = true; view.testResult = null; notifyRender(true);
      view.data = await provided.api('/api/model-settings/local/import', 'POST', { kind });
      syncRoutingDraft(view.data);
      view.chatTab = kind;
      const imported = view.data.connections.find(item => item.id === view.data.importedId);
      view.editor = imported ? { ...imported, apiKey: '' } : selectTabEditor(view.data, kind);
      view.summary = view.data;
      if (view.editor?.id) await fetchChoices(view.editor.id).catch(() => {});
      provided.toast(`已导入本机 ${kind === 'codex' ? 'Codex' : 'Grok'} 订阅`);
      await provided.refresh?.();
    }
    if (action === 'models-activate' || action === 'models-deactivate') {
      const id = action === 'models-deactivate' ? null : element.dataset.id;
      view.busy = true; notifyRender(true);
      view.data = await provided.api('/api/model-settings/active', 'POST', { id });
      syncRoutingDraft(view.data);
      reconcileEditor(view.data);
      view.summary = view.data;
      view.quotaId = null;
      provided.toast(id === null ? '已取消默认' : '已设为默认聊天连接');
      await provided.refresh?.();
    }
    if (action === 'models-remove') {
      view.busy = true; view.testResult = null; notifyRender(true);
      view.data = await provided.api(`/api/model-settings/connections/${encodeURIComponent(element.dataset.id)}`, 'DELETE', {});
      syncRoutingDraft(view.data);
      view.editor = selectTabEditor(view.data, view.chatTab || 'api');
      view.summary = view.data;
      provided.toast('已移除连接');
      await provided.refresh?.();
    }
    if (action === 'models-login') await beginLogin(element.dataset.id);
    if (action === 'models-cancel-login') { clearTimeout(loginTimer); view.login = await provided.api(`/api/model-settings/connections/${encodeURIComponent(element.dataset.id)}/login`, 'DELETE', {}); }
  } catch (error) { view.error = error.message; provided.toast(error.message, true); }
  finally { view.busy = false; notifyRender(true); }
}

function updateConnectionEditor(action, element) {
  if (action === 'models-chat-tab') {
    const nextKind = element.dataset.kind;
    if (['codex', 'grok', 'api'].includes(nextKind)) {
      view.chatTab = nextKind;
      view.editor = selectTabEditor(view.data, nextKind);
      view.choices = [];
      view.testResult = null;
    }
  }
  if (action === 'models-apply-preset') {
    const preset = (view.data?.presets || []).find(item => item.id === element.dataset.preset);
    if (preset) {
      const target = view.editor?.kind === 'api' ? view.editor : defaults('api');
      Object.assign(target, {
        provider: preset.id,
        baseUrl: preset.baseUrl,
        api: preset.api,
        name: preset.id === 'openai-compatible' ? (target.id ? target.name : '') : preset.name,
        model: preset.defaultModel || preset.models?.[0]?.id || (preset.id === 'openai-compatible' ? '' : target.model),
      });
      view.editor = target;
      view.choices = [];
    }
  }
  if (action === 'models-new') {
    const kind = element.dataset.kind || 'api';
    view.chatTab = kind;
    view.editor = defaults(kind);
    view.choices = [];
    view.login = null;
    view.testResult = null;
  }
}
