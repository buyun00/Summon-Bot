'use strict';
globalThis.SummonModels = (() => {
  const view = {
    data: null,
    engines: [],
    discoveredTools: [],
    knownTools: {},
    hostExperience: { content: '', updated_at: null, loaded: false },
    savingExperience: false,
    summary: null,
    chatTab: null, // 'codex' | 'grok' | 'api'
    editor: null,
    acpEditor: null,
    choices: [],
    connModelsCache: {},
    routingDraft: null,
    testResult: null,
    error: '',
    busy: false,
    autoRecommending: false,
    refreshingUsage: false,
    refreshingLocal: false,
    refreshingEngines: false,
    refreshingEngineId: null,
    testingId: null,
    togglingEngineId: null,
    login: null,
    loadedAt: 0,
    quotaId: null,
  };
  let bindings, loginTimer, usageTimer, loading, invalidateSidebar;
  const kinds = { codex: 'Codex 订阅', grok: 'Grok 订阅', api: '通用 API' };
  const roleMeta = [
    { key: 'fast_read', title: '快读', managedThinking: true },
    { key: 'task_observer', title: '任务监督', optionalFollowFast: true, managedThinking: true },
    { key: 'conversation', title: '主对话' },
    { key: 'pi_session', title: '独立 Pi' },
  ];
  const workStyleMeta = [
    { key: 'balanced', title: '标准均衡', badge: '推荐', desc: '主对话平衡档（如 medium/high），独立 Pi 标准工作档（high）' },
    { key: 'economy', title: '省流', badge: '', desc: '主对话轻度思考（low），独立 Pi 降至平衡档，减少日常消耗' },
    { key: 'deep', title: '深度攻坚', badge: '', desc: '主对话深度推理（high），独立 Pi 维持标准上限（high）' },
  ];
  const tierMeta = [
    { key: 'standard', title: '常规', required: true },
    { key: 'deep', title: '深度', required: false },
    { key: 'fast', title: '轻量', required: false },
  ];
  const ENGINE_ORDER = ['agy', 'codex', 'opencode', 'claude-code', 'grok-build'];
  const ACP_PRESETS = [
    { id: 'gemini', name: 'Gemini CLI (ACP)', command: 'gemini', args: '--acp', env_slots: 'GEMINI_API_KEY', summary: 'Google Gemini CLI（ACP 标准协议）：多文件开发、排障与调研' },
    { id: 'goose', name: 'Goose (ACP)', command: 'goose', args: 'acp', env_slots: '', summary: 'Block Goose CLI（ACP 标准协议）：通用工程开发与工具执行' },
    { id: 'kiro', name: 'Kiro (ACP)', command: 'kiro-cli', args: 'acp', env_slots: '', summary: 'Kiro CLI（ACP 标准协议）：工程实现与代码重构' },
    { id: 'custom', name: '', command: '', args: 'acp', env_slots: '', summary: '' },
  ];
  const commonThinkingLevels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
  const effortOptions = ['', 'low', 'medium', 'high', 'xhigh', 'max'];
  const thinkingChoices = (levels, current) => [...new Set(['off', ...(levels ?? commonThinkingLevels), current].filter(Boolean))];
  const thinkingLabel = level => level === 'off' ? '关闭' : level === '' ? '默认' : level;
  const formatMoney = balance => {
    if (!balance || !Number.isFinite(balance.amount)) return '';
    try { return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: balance.currency || 'USD', maximumFractionDigits: 2 }).format(balance.amount); }
    catch { return `${balance.amount.toFixed(2)} ${balance.currency || ''}`; }
  };
  const resetTime = value => {
    const ms = Date.parse(value); if (!Number.isFinite(ms)) return '';
    const minutes = Math.ceil((ms - Date.now()) / 60000);
    if (minutes <= 0) return '等待更新';
    if (minutes < 60) return `${minutes} 分钟后重置`;
    if (minutes < 1440) return `${Math.ceil(minutes / 60)} 小时后重置`;
    return `${Math.ceil(minutes / 1440)} 天后重置`;
  };
  const balances = usage => [...(usage?.balances || []), ...(usage?.balance ? [usage.balance] : [])];
  const percents = usage => (usage?.windows || []).filter(item => typeof item.remainingPercent === 'number' && Number.isFinite(item.remainingPercent));

  function notifyRender(forceSettings = false) {
    bindings?.render?.(forceSettings);
  }

  function sortEngineList(items) {
    const rankOf = id => {
      const idx = ENGINE_ORDER.indexOf(id);
      return idx >= 0 ? idx : ENGINE_ORDER.length;
    };
    return [...(items || [])].sort((a, b) => {
      if (Boolean(a.available) !== Boolean(b.available)) return a.available ? -1 : 1;
      if (Boolean(a.installed) !== Boolean(b.installed)) return a.installed ? -1 : 1;
      const ra = rankOf(a.id), rb = rankOf(b.id);
      if (ra !== rb) return ra - rb;
      return String(a.id).localeCompare(String(b.id));
    });
  }

  function usageBody(usage, esc, compact = false) {
    if (usage?.status === 'not_connected') return `<small class="model-usage-note">${esc(usage.note || '未启用')}</small>`;
    if (usage?.status === 'unconfigured') return '<small class="model-usage-note">待配置</small>';
    if (usage?.status === 'connecting') return '<small class="model-usage-note">正在接入…</small>';
    if (!usage || usage.status === 'loading') return '<small class="model-usage-note">正在读取额度…</small>';
    if (usage.status === 'shared') return `<small class="model-usage-note">${esc(usage.note)}</small>`;
    const windows = percents(usage), money = balances(usage);
    const shown = compact ? windows.slice(0, 2) : windows;
    const credits = typeof usage?.credits === 'number' && Number.isFinite(usage.credits) ? usage.credits : null;
    const status = usage.status === 'error' ? (usage.stale ? '上次读取 · 暂未更新' : '暂时无法读取') : usage.unsupported ? '已连接 · 未提供额度接口' : !windows.length && !money.length && credits === null && !usage.unlimited ? '暂无额度数据' : '';
    return `${money.length ? `<div class="model-balances">${money.map(value => `<strong>${esc(formatMoney(value))}<small>余额</small></strong>`).join('')}</div>` : ''}
      ${shown.map(item => `<div class="model-quota-window"><div><span>${esc(item.name)}</span><strong>${Math.round(item.remainingPercent)}% <small>剩余</small></strong></div><span class="model-quota-track ${item.remainingPercent < 10 ? 'low' : ''}" role="meter" aria-label="${esc(item.name)}剩余额度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(item.remainingPercent)}"><i style="width:${Math.max(0, Math.min(100, item.remainingPercent))}%"></i></span>${!compact && item.resetsAt ? `<small>${esc(resetTime(item.resetsAt))} · ${esc(new Date(item.resetsAt).toLocaleString('zh-CN'))}</small>` : ''}</div>`).join('')}
      ${credits !== null && !compact ? `<span class="model-usage-note">附加点数 ${new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 }).format(credits)}</span>` : ''}
      ${usage?.unlimited ? '<span class="model-usage-note">额外额度不设限</span>' : ''}
      ${status ? `<small class="model-usage-note ${usage?.status === 'error' ? 'quota-warning' : ''}">${esc(status)}</small>` : ''}
      ${!compact && usage?.error ? `<p class="models-inline-error">${esc(usage.error)}</p>` : ''}
      ${!compact && usage?.checkedAt ? `<small class="model-usage-note">更新于 ${esc(new Date(usage.checkedAt).toLocaleString('zh-CN'))}</small>` : ''}`;
  }

  const duration = window => Number.isFinite(window.durationMinutes) ? window.durationMinutes
    : /每周|周额|week/i.test(window.name || '') ? 10080 : /(?:5\s*小时|5\s*hour)/i.test(window.name || '') ? 300 : null;

  function tankIconDescriptor(tank) {
    const brandLower = String(tank?.brand || tank?.shortLabel || '').toLowerCase();
    const firstEng = tank?.engineIds?.[0] || '';
    const hasEngineOnly = Boolean(firstEng && !(tank?.connectionIds?.length));
    if (brandLower === 'go' || brandLower.includes('opencode')) return { provider: 'opencode-go', kind: 'api' };
    if (brandLower === 'agy' || firstEng === 'agy') return { role: 'executor', id: 'agy', kind: 'agy' };
    if (brandLower.includes('codex') || firstEng === 'codex') return { role: hasEngineOnly ? 'executor' : 'model', id: firstEng || 'codex', kind: 'codex', provider: 'openai-codex' };
    if (brandLower.includes('grok') || firstEng === 'grok-build') return { role: hasEngineOnly ? 'executor' : 'model', id: firstEng || 'grok', kind: 'grok', provider: 'xai' };
    if (brandLower.includes('claude') || firstEng === 'claude-code') return { role: hasEngineOnly ? 'executor' : 'model', id: firstEng || 'claude-code', kind: 'claude', provider: 'anthropic' };
    if (brandLower.includes('deepseek')) return { provider: 'deepseek', kind: 'api' };
    if (brandLower.includes('openrouter')) return { provider: 'openrouter', kind: 'api' };
    return { role: hasEngineOnly ? 'executor' : 'model', id: firstEng || tank?.id || '', provider: brandLower, kind: brandLower };
  }

  function formatCooldownShort(cooldown) {
    const remMs = cooldown?.until
      ? Math.max(0, Date.parse(cooldown.until) - Date.now())
      : Math.max(0, Number(cooldown?.remaining_ms || 0));
    const mins = Math.max(1, Math.ceil(remMs / 60000));
    if (mins < 60) return `${mins}m`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `${h}h${m}m` : `${h}h`;
  }

  function windowShortTag(window) {
    const mins = duration(window);
    if (mins === 300) return '5h';
    if (mins === 10080) return '周';
    if (mins === 1440) return '日';
    if (mins === 43200) return '月';
    return '余';
  }

  function tankMetrics(tank) {
    const usage = tank.usage;
    const windows = percents(usage);
    const isCooldown = tank.status === 'cooling_down' || tank.kind === 'cooldown';
    const isBalance = !isCooldown && tank.kind === 'balance';
    const isLoading = !isCooldown && tank.status === 'loading' && !windows.length && !tank.balanceLabel;
    const isErrorNoData = !isCooldown && tank.status === 'error' && !windows.length && !tank.balanceLabel;
    const primaryPoolWindows = windows.filter(window => window.limitId === 'primary' || window.limitId === 'codex');
    const primaryWindows = primaryPoolWindows.length ? primaryPoolWindows : windows;
    const weekly = primaryWindows.find(window => duration(window) === 10080) || null;
    const fiveHours = primaryWindows.find(window => duration(window) === 300) || null;
    const single = !weekly && !fiveHours ? (primaryWindows[0] || null) : null;
    const hasLow = Boolean(
      isCooldown
      || tank.alert
      || (fiveHours && fiveHours.remainingPercent <= 15)
      || (weekly && weekly.remainingPercent <= 15)
      || (single && single.remainingPercent <= 15)
      || (!fiveHours && !weekly && !single && typeof tank.primaryPercent === 'number' && tank.primaryPercent <= 15)
    );
    return { isCooldown, isBalance, isLoading, isErrorNoData, weekly, fiveHours, single, hasLow };
  }

  function renderCardMeters(tank, esc) {
    const m = tankMetrics(tank);
    if (m.isCooldown) {
      return `<div class="quota-card-big is-cool">冷却 ${esc(formatCooldownShort(tank.cooldown))}</div><span class="quota-meter-track is-cool"><i style="width:100%"></i></span>`;
    }
    if (m.isLoading) {
      return `<div class="quota-card-state"><i class="quota-mini-spinner" aria-hidden="true"></i><span>读取中…</span></div>`;
    }
    if (m.isBalance) {
      return `<div class="quota-card-big is-money">${esc(tank.balanceLabel || '余额')}</div><div class="quota-card-sub">API 余额</div>`;
    }
    if (m.isErrorNoData) {
      return `<div class="quota-card-state is-muted">暂不可用</div>`;
    }
    if (m.fiveHours && m.weekly) {
      const h5 = Math.max(0, Math.min(100, m.fiveHours.remainingPercent));
      const wk = Math.max(0, Math.min(100, m.weekly.remainingPercent));
      const h5Low = h5 <= 15;
      const wkLow = wk <= 15;
      return `<div class="quota-meter-rows">
        <div class="quota-meter-row"><span class="quota-meter-k">5h</span><span class="quota-meter-track ${h5Low ? 'is-low' : ''}"><i style="width:${h5}%"></i></span><span class="quota-meter-v ${h5Low ? 'is-low' : ''}">${Math.round(h5)}%</span></div>
        <div class="quota-meter-row"><span class="quota-meter-k">周</span><span class="quota-meter-track is-wk ${wkLow ? 'is-low' : ''}"><i style="width:${wk}%"></i></span><span class="quota-meter-v ${wkLow ? 'is-low' : ''}">${Math.round(wk)}%</span></div>
      </div>`;
    }
    const only = m.fiveHours || m.weekly || m.single;
    if (only) {
      const pct = Math.max(0, Math.min(100, only.remainingPercent));
      const low = pct <= 15;
      return `<div class="quota-card-big ${low ? 'is-low' : ''}">${Math.round(pct)}%<small>${esc(windowShortTag(only))}</small></div><span class="quota-meter-track ${low ? 'is-low' : ''}"><i style="width:${pct}%"></i></span>`;
    }
    if (typeof tank.primaryPercent === 'number') {
      const pct = Math.max(0, Math.min(100, tank.primaryPercent));
      const low = pct <= 15;
      return `<div class="quota-card-big ${low ? 'is-low' : ''}">${Math.round(pct)}%</div><span class="quota-meter-track ${low ? 'is-low' : ''}"><i style="width:${pct}%"></i></span>`;
    }
    return `<div class="quota-card-state is-muted">已连接</div>`;
  }

  function tankDescription(tank, roleLabel) {
    const m = tankMetrics(tank);
    const label = tank.shortLabel || tank.brand || tank.name || '账号';
    const useSummary = Array.isArray(tank.uses) && tank.uses.length ? tank.uses.map(u => u.label).join(' / ') : '';
    const details = [roleLabel ? `${label}（${roleLabel}）` : label, tank.name !== label ? tank.name : '', useSummary];
    if (m.isCooldown) details.push(`冷却中 · 剩 ${formatCooldownShort(tank.cooldown)}`);
    if (m.fiveHours) details.push(`5 小时剩余 ${Math.round(m.fiveHours.remainingPercent)}%`);
    if (m.weekly) details.push(`每周剩余 ${Math.round(m.weekly.remainingPercent)}%`);
    else if (m.single) details.push(`${m.single.name}剩余 ${Math.round(m.single.remainingPercent)}%`);
    else if (tank.balanceLabel) details.push(`余额 ${tank.balanceLabel}`);
    else if (m.isErrorNoData) details.push('暂时无法读取额度');
    return [...new Set(details.filter(Boolean))].join('\n');
  }

  function quotaCard(tank, roleLabel, esc, isPopoverOpen) {
    const m = tankMetrics(tank);
    const label = tank.shortLabel || tank.brand || tank.name || '账号';
    const brandSvg = globalThis.SummonModelIcons.svg(tankIconDescriptor(tank), 13);
    const classes = [
      'quota-card',
      m.isCooldown ? 'is-cool' : '',
      !m.isCooldown && m.hasLow ? 'is-low' : '',
      m.isBalance ? 'is-balance' : '',
      tank.stale ? 'is-stale' : '',
      isPopoverOpen ? 'is-open' : '',
    ].filter(Boolean).join(' ');

    return `<button type="button" class="${classes}" data-action="models-quota" data-id="${esc(tank.id)}" aria-label="${esc(tankDescription(tank, roleLabel))}" aria-busy="${Boolean(m.isLoading)}" aria-expanded="${Boolean(isPopoverOpen)}" aria-controls="model-quota-popover">
      <div class="quota-card-top"><span class="quota-card-brand">${brandSvg}<span>${esc(label)}</span></span>${roleLabel ? `<span class="quota-card-role">${esc(roleLabel)}</span>` : ''}</div>
      ${renderCardMeters(tank, esc)}
    </button>`;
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
    const hiddenCool = hiddenTanks.some(t => t.status === 'cooling_down' || t.kind === 'cooldown');
    const hiddenAlert = hiddenTanks.some(t => t.alert);
    const moreBadge = hiddenTanks.length > 0
      ? `<span class="quota-more-badge ${hiddenCool ? 'is-cool' : hiddenAlert ? 'is-low' : ''}" aria-hidden="true">+${hiddenTanks.length}</span>`
      : '';

    const selected = view.quotaId ? (tankById.get(view.quotaId) || allTanks[0]) : null;
    const selectedUses = selected?.uses?.length ? selected.uses.map(u => u.label).join(' · ') : '已接入账号';
    const cooldownNote = selected?.cooldown
      ? `<p class="models-inline-error">配额冷却中 · 剩余约 ${esc(formatCooldownShort(selected.cooldown))}${selected.cooldown.reason ? `（${esc(selected.cooldown.reason)}）` : ''}</p>`
      : '';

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
            m.isCooldown ? 'is-cool' : '',
            !m.isCooldown && m.hasLow ? 'is-low' : '',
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
        ${cooldownNote}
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

  const defaults = kind => ({
    kind,
    name: kind === 'api' ? '' : kinds[kind],
    model: kind === 'codex' ? 'gpt-6.1-terra' : kind === 'grok' ? 'grok-4.7' : '',
    provider: kind === 'api' ? 'openai-compatible' : kind === 'grok' ? 'xai' : 'openai-codex',
    api: kind === 'api' ? 'openai-completions' : kind === 'grok' ? 'openai-responses' : 'openai-codex-responses',
    baseUrl: '',
    thinkingLevel: null,
    apiKey: '',
    allowNoKey: false,
  });

  function connectionsOfKind(data, kind) {
    return (data?.connections || []).filter(item => item.kind === kind);
  }

  function pickDefaultChatTab(data) {
    const active = (data?.connections || []).find(item => item.id === data?.activeId);
    if (active?.kind) return active.kind;
    if (data?.connections?.[0]?.kind) return data.connections[0].kind;
    const sources = data?.localSubscriptions?.sources || [];
    if (sources.some(s => s.kind === 'codex' && s.available)) return 'codex';
    if (sources.some(s => s.kind === 'grok' && s.available)) return 'grok';
    return 'api';
  }

  function selectTabEditor(data, kind) {
    const list = connectionsOfKind(data, kind);
    const chosen = list.find(item => item.id === data.activeId) || list[0] || null;
    if (chosen) return { ...chosen, apiKey: '' };
    return kind === 'api' ? defaults('api') : null;
  }

  function reconcileEditor(data) {
    if (!view.chatTab || !['codex', 'grok', 'api'].includes(view.chatTab)) {
      view.chatTab = pickDefaultChatTab(data);
    }
    if (view.editor?.id) {
      const updated = (data?.connections || []).find(item => item.id === view.editor.id);
      if (updated) {
        view.chatTab = updated.kind;
        view.editor = { ...updated, apiKey: '' };
        return;
      }
    }
    if (view.editor && !view.editor.id && view.editor.kind === view.chatTab) return;
    view.editor = selectTabEditor(data, view.chatTab);
  }

  function modelsForConnection(data, connId) {
    const conn = (data?.connections || []).find(c => c.id === connId);
    if (!conn) return [];
    const live = view.connModelsCache[connId] || conn.availableModels || [];
    const catalog = conn.kind === 'codex'
      ? (data.codexModels || [])
      : (data.presets?.find(p => p.id === conn.provider)?.models || []);
    const byId = new Map();
    for (const m of catalog) byId.set(m.id, { ...m });
    for (const m of live) {
      const prev = byId.get(m.id);
      byId.set(m.id, {
        id: m.id,
        name: m.name || prev?.name || m.id,
        thinkingLevels: m.thinkingLevels?.length ? m.thinkingLevels : prev?.thinkingLevels,
        vision: m.vision || prev?.vision,
      });
    }
    if (conn.model && !byId.has(conn.model)) {
      byId.set(conn.model, { id: conn.model, name: conn.model, thinkingLevels: conn.thinkingLevels, vision: conn.vision?.status });
    } else if (conn.model && conn.vision?.status && byId.has(conn.model) && !byId.get(conn.model).vision) {
      byId.get(conn.model).vision = conn.vision.status;
    }
    return [...byId.values()];
  }

  function thinkingLevelsForModel(data, connId, modelId) {
    const list = modelsForConnection(data, connId);
    const matched = list.find(m => m.id === modelId);
    const conn = (data?.connections || []).find(c => c.id === connId);
    const raw = matched?.thinkingLevels || (modelId === conn?.model ? conn?.thinkingLevels : null);
    return Array.isArray(raw) && raw.length ? raw : null;
  }

  function thinkingForRole(data, connId, modelId, current) {
    const levels = thinkingLevelsForModel(data, connId, modelId) || ['off', ...commonThinkingLevels];
    return [...new Set([...levels, current].filter(v => v !== undefined && v !== null && v !== ''))];
  }

  function resolveSemanticThinkingPreview(data, connId, modelId, roleKey, workStyle) {
    const levels = thinkingLevelsForModel(data, connId, modelId);
    if (!levels || !levels.length) {
      const savedSlot = data?.roleRouting?.[roleKey];
      if (savedSlot?.connection_id === connId && savedSlot?.model === modelId && (data?.workStyle || 'balanced') === workStyle && data?.resolvedRoleThinking?.[roleKey]) {
        return data.resolvedRoleThinking[roleKey];
      }
      return '';
    }
    const tier = roleKey === 'fast_read' || roleKey === 'task_observer'
      ? 'lowest'
      : roleKey === 'pi_session'
        ? (workStyle === 'economy' ? 'balanced' : 'work_standard')
        : (workStyle === 'economy' ? 'light' : workStyle === 'deep' ? 'deep_chat' : 'balanced');
    const priorities = {
      lowest: ['off', 'low', 'minimal', 'medium', 'high'],
      light: ['low', 'minimal', 'medium', 'high'],
      balanced: ['medium', 'high', 'low'],
      work_standard: ['high', 'medium', 'low'],
      deep_chat: ['high', 'xhigh', 'medium'],
    };
    const lowestOrder = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
    const highestNonMax = ['xhigh', 'high', 'medium', 'low', 'minimal'];
    for (const candidate of (priorities[tier] || priorities.balanced)) {
      if (levels.includes(candidate)) return candidate;
    }
    const lowest = lowestOrder.find(lv => levels.includes(lv)) || levels[0];
    const nonOff = levels.filter(lv => lv !== 'off');
    if (tier === 'lowest' || tier === 'light') return lowest;
    if (tier === 'balanced') return lowestOrder.find(lv => lv !== 'off' && levels.includes(lv)) || lowest;
    if (tier === 'work_standard') {
      const nonMax = nonOff.filter(lv => lv !== 'max');
      if (nonMax.length) return highestNonMax.find(lv => nonMax.includes(lv)) || nonMax[0];
      if (nonOff.length === 1 && nonOff[0] === 'max') return 'max';
      return lowest;
    }
    if (tier === 'deep_chat') return highestNonMax.find(lv => levels.includes(lv)) || nonOff[0] || lowest;
    return lowest;
  }

  function syncRoutingDraft(data) {
    const configured = (data?.connections || []).filter(c => c.configured === true);
    const defaultConn = configured.find(c => c.id === data?.activeId) || configured[0] || null;
    const workStyle = ['balanced', 'economy', 'deep'].includes(data?.workStyle) ? data.workStyle : 'balanced';
    const roles = {};
    for (const { key, optionalFollowFast, managedThinking } of roleMeta) {
      const saved = data?.roleRouting?.[key];
      if (optionalFollowFast && (!saved || !saved.connection_id)) {
        roles[key] = { connection_id: '', model: '', thinking_level: '' };
        continue;
      }
      const conn = configured.find(c => c.id === saved?.connection_id) || defaultConn;
      if (conn) {
        const modelId = saved?.connection_id === conn.id && saved?.model ? saved.model : conn.model;
        const thinking = !managedThinking && saved?.connection_id === conn.id && saved?.thinking_level
          ? saved.thinking_level
          : '';
        roles[key] = { connection_id: conn.id, model: modelId, thinking_level: thinking };
      } else {
        roles[key] = { connection_id: '', model: '', thinking_level: '' };
      }
    }
    const engines = {};
    for (const eng of (data?.enabledEngines || [])) {
      const savedTiers = eng.tiers || {};
      engines[eng.id] = {};
      for (const { key } of tierMeta) {
        const t = savedTiers[key];
        engines[eng.id][key] = {
          model: t?.model || '',
          effort: t?.effort || '',
          when: t?.when || '',
        };
      }
    }
    view.routingDraft = {
      workStyle,
      roles,
      engines,
      autoGrantPurposeConnections: data?.autoGrantPurposeConnections !== false,
    };
  }

  function modelChoices(data, editor) {
    if (editor?.kind === 'codex') {
      return [...new Map([...(data.codexModels || []), ...view.choices].map(item => [item.id, item])).values()];
    }
    const preset = data.presets.find(item => item.id === editor?.provider);
    const savedConn = editor?.id ? data.connections.find(c => c.id === editor.id) : null;
    return [...new Map([...(preset?.models || []), ...(savedConn?.availableModels || []), ...view.choices].map(item => [item.id, item])).values()];
  }

  function editorThinkingChoices(choices, editor, selected) {
    const levels = choices.find(item => item.id === editor?.model)?.thinkingLevels
      ?? (editor?.model === selected?.model ? selected?.thinkingLevels : undefined);
    return thinkingChoices(levels, editor?.thinkingLevel);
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
          const cooldownHtml = tank.cooldown
            ? `<p class="models-inline-error">配额冷却中 · 剩 ${esc(formatCooldownShort(tank.cooldown))}</p>`
            : '';
          return `<section class="models-engine-card">
            <div class="models-engine-title"><span class="model-source-dot ${tank.engineIds?.length && !tank.connectionIds?.length ? 'executor' : ''}"></span><h2>${esc(tank.shortLabel)}</h2><span>${esc(usesText)}</span></div>
            <strong>${esc(tank.name || tank.shortLabel)}</strong>
            ${tank.identity ? `<small class="model-usage-note">${esc(tank.identity)}</small>` : ''}
            ${cooldownHtml}
            ${usageBody(tank.usage, esc)}
          </section>`;
        }).join('')
      : `<section class="models-engine-card"><div class="models-engine-title"><span class="model-source-dot"></span><h2>聊天模型</h2><span>${esc(kinds[active?.kind] || '')}</span></div><strong>${esc(active?.name || '未连接')}</strong>${active?.configured === false ? '<small class="model-usage-note">待连接</small>' : '<small class="model-usage-note">已连接 · 当前账号无独立额度接口</small>'}</section>`;

    // 2. Model Routing (Work Style + Chat roles + Advanced thinking override + Enabled Work Engines tiers)
    const activeWorkStyle = view.routingDraft.workStyle || 'balanced';
    const activeWorkStyleMeta = workStyleMeta.find(item => item.key === activeWorkStyle) || workStyleMeta[0];
    const workStylePicker = configuredConns.length ? `<div class="models-workstyle-bar">
      <div class="models-workstyle-pills" role="radiogroup" aria-label="工作风格">${workStyleMeta.map(item => `<button type="button" class="models-workstyle-pill ${activeWorkStyle === item.key ? 'is-active' : ''}" data-action="models-work-style" data-style="${item.key}" aria-pressed="${activeWorkStyle === item.key ? 'true' : 'false'}"><span>${esc(item.title)}</span>${item.badge ? `<em>${esc(item.badge)}</em>` : ''}</button>`).join('')}</div>
      <small class="models-workstyle-desc">${esc(activeWorkStyleMeta.desc)}</small>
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
    const hasManualThinkingOverride = overrideRoles.some(({ key }) => Boolean(view.routingDraft.roles[key]?.thinking_level));
    const advancedThinkingHtml = configuredConns.length ? `<details class="models-advanced-thinking" ${hasManualThinkingOverride ? 'open' : ''}>
      <summary>高级思考深度覆写（可选）${hasManualThinkingOverride ? ' · 已启用手动覆写' : ''}</summary>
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
        <small class="models-empty-note">快读与任务监督固定由系统托管最低思考档；切换模型或工作风格会自动恢复「跟随工作风格」。</small>
      </div>
    </details>` : '';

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
      view.data = await bindings.api('/api/model-settings/routing', 'POST', {
        workStyle: view.routingDraft.workStyle || 'balanced',
        roleRouting,
        engineRouting,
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

  function renderWorkEnginesSection(data, esc, icon) {
    const engines = sortEngineList(view.engines || []);
    const rows = engines.length ? engines.map(eng => {
      const isToggling = view.togglingEngineId === eng.id;
      const badges = [];
      if (eng.protocol === 'acp') badges.push('<span class="models-badge is-acp">ACP</span>');
      if (eng.cooldown?.until && Date.parse(eng.cooldown.until) > Date.now()) {
        badges.push(`<span class="models-badge is-warn">冷却剩 ${esc(formatCooldownShort(eng.cooldown))}</span>`);
      } else if (eng.available) {
        const staminaBadge = eng.stamina?.text && eng.stamina.text !== 'ready'
          ? eng.stamina.text.replace(/^ready\s*·\s*/, '')
          : '已就绪';
        badges.push(`<span class="models-badge is-ok">${esc(staminaBadge)}</span>`);
      } else if (!eng.enabled) {
        badges.push('<span class="models-badge">已停用</span>');
      } else if (eng.runtime_error) {
        badges.push('<span class="models-badge is-warn">需重新认证</span>');
      } else {
        badges.push('<span class="models-badge">未检测到 CLI</span>');
      }
      const metaParts = [];
      if (eng.summary) metaParts.push(eng.summary);
      if (eng.command) {
        const cliDisplay = eng.protocol === 'acp' && eng.args?.length ? `${eng.command} ${eng.args.join(' ')}` : eng.command;
        metaParts.push(`CLI: ${cliDisplay}${eng.installed ? '（已安装）' : '（未检测到）'}`);
      }
      if (eng.env_slots?.length) metaParts.push(`可选凭据: ${eng.env_slots.join(', ')}`);
      const envAttr = eng.env_slots?.length ? `data-env-names="${esc(eng.env_slots.join(','))}"` : '';
      return `<div class="models-engine-item ${!eng.enabled ? 'is-disabled' : ''}">
        <span class="models-provider-monogram executor">${globalThis.SummonModelIcons.svg({ role: 'executor', id: eng.id, kind: eng.id }, 20)}</span>
        <div class="models-engine-copy">
          <div class="models-engine-name-row">
            <strong>${esc(eng.name)}</strong>
            <span class="models-badge-group">${badges.join('')}</span>
          </div>
          <small>${esc(metaParts.join(' · '))}</small>
          ${eng.runtime_error ? `<p class="models-engine-fault">${esc(eng.runtime_error)}</p>` : ''}
        </div>
        <div class="models-engine-actions">
          <button type="button" class="${eng.enabled ? 'secondary-button' : 'primary-button'} small-button" data-action="models-engine-toggle" data-id="${esc(eng.id)}" data-enabled="${eng.enabled ? '0' : '1'}" ${isToggling || view.busy ? 'disabled' : ''}>${isToggling ? '处理中…' : eng.enabled ? '停用' : '启用'}</button>
          ${eng.env_slots?.length ? `<button type="button" class="secondary-button small-button" data-action="open-secret-input" data-secret-tab="env" ${envAttr}>配置凭据</button>` : ''}
          <button type="button" class="secondary-button small-button" data-action="check-work-engine" data-id="${esc(eng.id)}">自检</button>
          <button type="button" class="secondary-button small-button" data-action="open-engine-files" data-id="${esc(eng.id)}">文件</button>
          ${eng.custom ? `<button type="button" class="text-button models-remove" data-action="models-engine-remove" data-id="${esc(eng.id)}" ${isToggling || view.busy ? 'disabled' : ''}>移除</button>` : ''}
        </div>
      </div>`;
    }).join('') : '<p class="models-empty-note">暂未检测到本机工具定义</p>';

    const discovered = Array.isArray(view.discoveredTools) ? view.discoveredTools : [];
    const knownEntries = Object.entries(view.knownTools || {}).filter(([, v]) => typeof v === 'string' && !v.startsWith('missing'));
    const discoveredStrip = (discovered.length || knownEntries.length) ? `<div class="models-discovered-strip">
      ${discovered.length ? `<div class="models-discovered-row"><small>本机轻感知入口（待按需确认）：</small><div class="models-badge-group">${discovered.slice(0, 12).map(t => `<span class="models-badge" title="${esc(t.path || t.note || '')}">${esc(t.name)}</span>`).join('')}</div></div>` : ''}
      ${knownEntries.length ? `<div class="models-discovered-row"><small>已记住本机 CLI：</small><div class="models-badge-group">${knownEntries.slice(0, 16).map(([k, v]) => `<span class="models-badge is-ok" title="${esc(v)}">${esc(k)}</span>`).join('')}</div></div>` : ''}
    </div>` : '';

    const exp = view.hostExperience || { content: '', updated_at: null, loaded: false };
    const expMeta = exp.loaded
      ? (exp.updated_at ? `最近更新：${new Date(exp.updated_at).toLocaleString('zh-CN')}` : '尚未记录（对话中随口表达习惯或踩坑后会自动沉淀，也可在此直接编辑）')
      : '正在读取…';
    const experienceBlock = `<div class="models-experience-card">
      <div class="models-section-heading">
        <div>
          <h3>跨项目全局活经验（host-experience.md）</h3>
          <p class="models-section-desc">记录跨项目的工具取向、资源原则与宿主机通用避坑——Bot 与所有工作工具共同直读（单项目基线与避坑请在对应群详情的「项目活规矩」查看与编辑）。随时可手改，后台反思不会覆盖你的最新手改。</p>
        </div>
      </div>
      <form id="host-experience-form" class="settings-host-profile-form">
        <textarea name="content" rows="5" maxlength="6000" placeholder="例如：&#10;## 用户取向与资源原则&#10;- [work-engine-policy] Codex 优先承担写代码与深排障；AGY 省着用，侧重多模态与前端视觉&#10;&#10;## 工具实操与避坑经验&#10;- [powershell-syntax] Windows PowerShell 5.1 用分号不认 &&" ${!exp.loaded || view.savingExperience ? 'disabled' : ''}>${esc(view.hostExperienceDraft !== undefined && view.hostExperienceDraft !== null ? view.hostExperienceDraft : (exp.content || ''))}</textarea>
        <div class="settings-host-profile-foot">
          <span class="settings-host-profile-meta">${esc(expMeta)}</span>
          <button type="submit" class="primary-button small-button" ${!exp.loaded || view.savingExperience ? 'disabled' : ''}>${view.savingExperience ? '保存中…' : '保存全局经验'}</button>
        </div>
      </form>
    </div>`;

    const acp = view.acpEditor;
    const acpPanel = acp ? `<div class="models-chat-panel models-acp-panel">
      <div class="models-preset-bar">
        <span>快速模板：</span>
        ${ACP_PRESETS.map(p => `<button type="button" class="models-preset-chip ${acp._preset === p.id ? 'is-active' : ''}" data-action="models-acp-preset" data-preset="${esc(p.id)}">${esc(p.id === 'custom' ? '自定义' : p.name.replace(/\s*\(ACP\)$/, ''))}</button>`).join('')}
      </div>
      <form id="acp-engine-form" class="models-compact-form">
        <div class="models-form-grid">
          <label class="models-field"><span>显示名称</span><input name="name" value="${esc(acp.name)}" required placeholder="例如 Gemini CLI (ACP)"></label>
          <label class="models-field"><span>工具 ID（可选，自动生成）</span><input name="id" value="${esc(acp.id)}" placeholder="例如 gemini"></label>
        </div>
        <div class="models-form-grid">
          <label class="models-field"><span>可执行命令</span><input name="command" value="${esc(acp.command)}" required placeholder="例如 gemini / goose / 绝对路径"></label>
          <label class="models-field"><span>ACP 启动参数（空格分隔）</span><input name="args" value="${esc(acp.args)}" placeholder="例如 acp 或 --acp"></label>
        </div>
        <div class="models-form-grid">
          <label class="models-field"><span>可选凭据环境变量（逗号分隔）</span><input name="env_slots" value="${esc(acp.env_slots)}" placeholder="例如 GEMINI_API_KEY"></label>
          <label class="models-field"><span>简介（可选）</span><input name="summary" value="${esc(acp.summary)}" placeholder="支持 ACP 标准协议的编码 Agent"></label>
        </div>
        <div class="models-form-actions">
          <button type="submit" class="primary-button small-button" ${view.busy ? 'disabled' : ''}>${view.busy ? '保存中…' : '保存 ACP 工具'}</button>
          <button type="button" class="text-button" data-action="models-acp-close" ${view.busy ? 'disabled' : ''}>取消</button>
        </div>
      </form>
    </div>` : '';

    return `<section class="models-section-card is-engines">
      <div class="models-section-head">
        <div class="models-section-head-main">
          <div class="models-section-title-row">
            <span class="model-source-dot executor"></span>
            <h2>本机工具与活习惯</h2>
            <span class="models-scope-pill executor">全工具平权 · 实时体力 · 人话偏好</span>
          </div>
          <p class="models-section-desc">所有已启用的本机工具平等协作（不设固定主引擎），Summon 根据实时余量、能力与下方活习惯自然选工具与续接会话。</p>
        </div>
        <div class="models-section-head-actions">
          <button type="button" class="secondary-button small-button" data-action="${acp ? 'models-acp-close' : 'models-acp-open'}" ${view.busy ? 'disabled' : ''}>${icon('plus', 13)} 添加 ACP 工具</button>
          <button type="button" class="secondary-button small-button" data-action="models-refresh-engines" ${view.busy || view.refreshingEngines ? 'disabled' : ''}>${icon('refresh', 13)} ${view.refreshingEngines ? '检测中…' : '重新检测'}</button>
        </div>
      </div>
      ${acpPanel}
      <div class="models-engine-list">${rows}</div>
      ${discoveredStrip}
      ${experienceBlock}
    </section>`;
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
    if (view.busy) return;
    try {
      view.error = '';
      if (!view.data) await load(provided.api, provided.render, provided.toast, provided.refresh);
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

  return {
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
})();
