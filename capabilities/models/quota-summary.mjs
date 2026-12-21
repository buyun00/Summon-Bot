import { resolve } from 'node:path';
import { isOpenCodeGoConnection, localCodexAuthPath, localGrokAuthPath } from '../../bot/src/agent/connections.mjs';

export const clampPercent = value => Math.min(100, Math.max(0, value));

function shortBrandLabel(entry) {
  if (!entry) return 'API';
  if (isOpenCodeGoConnection(entry, entry.baseUrl)) return 'Go';
  if (entry.provider === 'opencode') return 'OpenCode';
  if (entry.kind === 'codex') return 'Codex';
  if (entry.kind === 'grok') return 'Grok';
  if (entry.provider === 'deepseek') return 'DeepSeek';
  if (entry.provider === 'openrouter') return 'OpenRouter';
  if (entry.provider === 'anthropic') return 'Claude';
  if (entry.provider === 'openai') return 'OpenAI';
  if (entry.provider === 'xai') return 'xAI';
  return String(entry.name || entry.provider || 'API').trim().slice(0, 12);
}

function formatBalanceLabel(usage) {
  if (!usage) return null;
  const fmt = item => {
    if (!item || !Number.isFinite(Number(item.amount))) return null;
    const val = Number(item.amount);
    const cur = String(item.currency || 'USD').toUpperCase();
    const sym = cur === 'USD' ? '$' : (cur === 'CNY' || cur === 'RMB' ? '¥' : cur === 'EUR' ? '€' : `${cur} `);
    const text = Math.abs(val) >= 100 ? val.toFixed(0) : (Math.abs(val) >= 10 ? val.toFixed(1) : val.toFixed(2));
    return `${sym}${text}`;
  };
  if (Array.isArray(usage.balances) && usage.balances.length) {
    const preferred = usage.balances.find(b => Number(b.amount) > 0) || usage.balances[0];
    return fmt(preferred);
  }
  if (usage.balance) return fmt(usage.balance);
  if (Number.isFinite(Number(usage.credits))) return fmt({ amount: usage.credits, currency: 'USD' });
  return null;
}

function normalizePath(p) {
  try { const r = resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; }
  catch { return String(p || '').toLowerCase(); }
}

function mergeTank(tanksByKey, dedupKey, candidate) {
  const existing = tanksByKey.get(dedupKey);
  if (!existing) {
    tanksByKey.set(dedupKey, {
      dedupKey,
      shortLabel: candidate.shortLabel,
      name: candidate.name,
      identity: candidate.identity || null,
      uses: [...candidate.uses],
      connectionIds: [...candidate.connectionIds],
      engineIds: [...candidate.engineIds],
      activeNow: Boolean(candidate.activeNow),
      usage: candidate.usage || null,
      usageId: candidate.usageId || null,
    });
    return;
  }
  for (const u of candidate.uses) {
    if (!existing.uses.some(x => x.kind === u.kind && x.id === u.id)) existing.uses.push(u);
  }
  for (const cid of candidate.connectionIds) {
    if (!existing.connectionIds.includes(cid)) existing.connectionIds.push(cid);
  }
  for (const eid of candidate.engineIds) {
    if (!existing.engineIds.includes(eid)) existing.engineIds.push(eid);
  }
  if (candidate.activeNow) existing.activeNow = true;
  if (!existing.identity && candidate.identity) existing.identity = candidate.identity;
  const rankUsage = u => !u ? 0 : u.status === 'ready' ? 3 : u.status === 'loading' ? 2 : u.checkedAt ? 1 : 0;
  const curRank = rankUsage(existing.usage);
  const nextRank = rankUsage(candidate.usage);
  const prevResetCredits = existing.usage?.resetCredits?.status === 'known' ? existing.usage.resetCredits : null;
  const candResetCredits = candidate.usage?.resetCredits?.status === 'known' ? candidate.usage.resetCredits : null;
  if (nextRank > curRank || (nextRank === curRank && (Date.parse(candidate.usage?.checkedAt || 0) || 0) > (Date.parse(existing.usage?.checkedAt || 0) || 0))) {
    existing.usage = (!candResetCredits && prevResetCredits && candidate.usage)
      ? { ...candidate.usage, resetCredits: prevResetCredits }
      : candidate.usage;
    existing.usageId = candidate.usageId || existing.usageId;
  } else if (candResetCredits && !prevResetCredits && existing.usage) {
    existing.usage = { ...existing.usage, resetCredits: candResetCredits };
  }
}

function tankView(t, labelCounts) {
  const usage = t.usage;
  const windows = Array.isArray(usage?.windows) ? usage.windows : [];
  const hasWindows = windows.length > 0;
  const balanceLabel = formatBalanceLabel(usage);
  const primaryPercent = hasWindows
    ? Math.round(Math.min(...windows.map(w => clampPercent(Number(w.remainingPercent ?? 0)))))
    : null;
  const status = usage?.status || (t.usageId ? 'loading' : 'ready');
  const stale = Boolean(usage?.stale || (usage?.status === 'error' && usage?.checkedAt));
  const kind = hasWindows ? 'window' : (balanceLabel ? 'balance' : (status === 'loading' ? 'loading' : 'error'));
  const alert = Boolean((primaryPercent !== null && primaryPercent <= 15) || usage?.status === 'error');
  let displayLabel = t.shortLabel;
  if ((labelCounts.get(t.shortLabel) || 0) > 1) {
    const tag = t.identity
      ? String(t.identity).split('@')[0].slice(0, 8)
      : (t.name && t.name !== t.shortLabel ? t.name.slice(0, 8) : '');
    if (tag) displayLabel = `${t.shortLabel}·${tag}`;
  }
  return {
    id: t.dedupKey,
    shortLabel: displayLabel,
    brand: t.shortLabel,
    name: t.name,
    identity: t.identity,
    kind,
    status,
    stale,
    alert,
    activeNow: t.activeNow,
    primaryPercent,
    balanceLabel,
    resetCredits: usage?.resetCredits || null,
    checkedAt: usage?.checkedAt || null,
    error: usage?.error || null,
    uses: t.uses,
    connectionIds: t.connectionIds,
    engineIds: t.engineIds,
    usage: usage || null,
  };
}

function priorityOf(tank) {
  if (tank.primaryPercent !== null && tank.primaryPercent <= 15) return 0;
  if (tank.activeNow) return 1;
  if (tank.status === 'error') return 2;
  return 3;
}

function compareTanks(a, b) {
  const pa = priorityOf(a);
  const pb = priorityOf(b);
  if (pa !== pb) return pa - pb;
  if (a.primaryPercent !== null && b.primaryPercent !== null && a.primaryPercent !== b.primaryPercent) {
    return a.primaryPercent - b.primaryPercent;
  }
  return a.shortLabel.localeCompare(b.shortLabel) || a.id.localeCompare(b.id);
}

export function buildQuotaTanks(catalog, enginesList, { activeEngineIds, canTrackConnection, usageFor, engineUsageTarget }) {
  const roleConnIds = new Set();
  if (catalog.activeId) roleConnIds.add(catalog.activeId);
  for (const slot of Object.values(catalog.roleRouting || {})) {
    if (slot?.connection_id) roleConnIds.add(slot.connection_id);
  }

  const tanksByKey = new Map();

  // 1. Quota-capable configured model connections
  for (const entry of (catalog.connections || [])) {
    if (!canTrackConnection(entry)) continue;
    const usage = usageFor(entry.id);
    if (usage?.status === 'unsupported') continue;
    const identity = usage?.identity || entry.identity || null;
    let dedupKey = `conn:${entry.id}`;
    if (entry.kind === 'codex') {
      if (usage?.accountId) dedupKey = `codex:acct:${usage.accountId}`;
      else if (entry.authMode === 'codex-local') dedupKey = `codex:local:${normalizePath(entry.authFile || localCodexAuthPath())}`;
    } else if (entry.kind === 'grok') {
      if (identity) dedupKey = `grok:id:${String(identity).toLowerCase()}`;
      else if (entry.authMode === 'grok-local') dedupKey = `grok:local:${normalizePath(entry.authFile || localGrokAuthPath())}`;
    }
    const isActiveChat = entry.id === catalog.activeId || roleConnIds.has(entry.id);
    mergeTank(tanksByKey, dedupKey, {
      shortLabel: shortBrandLabel(entry),
      name: entry.name || shortBrandLabel(entry),
      identity,
      uses: [{ kind: 'chat', id: entry.id, label: entry.id === catalog.activeId ? '聊天主脑' : (isActiveChat ? '聊天路由' : '模型连接'), active: isActiveChat }],
      connectionIds: [entry.id],
      engineIds: [],
      activeNow: isActiveChat,
      usage,
      usageId: entry.id,
    });
  }

  // 2. Enabled quota-capable work engines
  for (const eng of enginesList) {
    const target = engineUsageTarget(eng);
    if (!target) continue;
    const usage = usageFor(target.id);
    if (usage?.status === 'unsupported') continue;
    const identity = usage?.identity || null;
    let dedupKey = `engine:${eng.id}`;
    if (target?.id === 'executor:codex') {
      if (usage?.accountId) dedupKey = `codex:acct:${usage.accountId}`;
      else dedupKey = `codex:local:${normalizePath(localCodexAuthPath())}`;
    } else if (target?.id === 'executor:grok') {
      if (identity) dedupKey = `grok:id:${String(identity).toLowerCase()}`;
      else dedupKey = `grok:local:${normalizePath(localGrokAuthPath())}`;
    } else if (usage?.matchedConnectionId) {
      dedupKey = `conn:${usage.matchedConnectionId}`;
    } else if (identity) {
      dedupKey = `${eng.id}:id:${String(identity).toLowerCase()}`;
    }
    const isRunning = activeEngineIds.has(eng.id);
    mergeTank(tanksByKey, dedupKey, {
      shortLabel: eng.short_label || target?.shortLabel || eng.name || eng.id,
      name: eng.name || eng.id,
      identity,
      uses: [{ kind: 'engine', id: eng.id, label: eng.short_label || eng.name || eng.id, active: isRunning }],
      connectionIds: [],
      engineIds: [eng.id],
      activeNow: isRunning,
      usage,
      usageId: target?.id || null,
    });
  }

  // Disambiguate duplicate brand labels across distinct accounts (e.g. company vs personal Codex)
  const labelCounts = new Map();
  for (const t of tanksByKey.values()) {
    labelCounts.set(t.shortLabel, (labelCounts.get(t.shortLabel) || 0) + 1);
  }
  return Array.from(tanksByKey.values(), t => tankView(t, labelCounts)).sort(compareTanks);
}

export function formatEngineStamina(tank) {
  if (!tank) return { state: 'ready', text: 'ready' };
  const windows = Array.isArray(tank.usage?.windows) ? tank.usage.windows : [];
  if (windows.length) {
    const fmtReset = iso => {
      if (!iso) return '';
      const diffMs = Date.parse(iso) - Date.now();
      if (!Number.isFinite(diffMs) || diffMs <= 0) return '';
      const mins = Math.ceil(diffMs / 60_000);
      if (mins < 60) return `${mins}m后重置`;
      const h = Math.round(mins / 60);
      return h < 48 ? `${h}h后重置` : `${Math.round(h / 24)}d后重置`;
    };
    const parts = windows.slice(0, 2).map(w => {
      const pct = Math.round(clampPercent(Number(w.remainingPercent ?? 0)));
      const tag = w.durationMinutes === 300 ? '5h余' : w.durationMinutes === 10080 ? '周余' : w.durationMinutes === 43200 ? '月余' : '余';
      const reset = pct <= 20 ? fmtReset(w.resetsAt) : '';
      return reset ? `${tag} ${pct}%（${reset}）` : `${tag} ${pct}%`;
    });
    const staleMark = tank.stale ? ' · 缓存' : '';
    return { state: 'ready', text: `ready · ${parts.join(' / ')}${staleMark}`, primaryPercent: tank.primaryPercent };
  }
  if (tank.balanceLabel) {
    return { state: 'ready', text: `ready · 余额 ${tank.balanceLabel}${tank.stale ? ' · 缓存' : ''}` };
  }
  if (tank.status === 'error') {
    return { state: 'ready', text: 'ready · 额度查询暂不可用' };
  }
  return { state: 'ready', text: 'ready' };
}

export function selectPrimaryEngineId(engines, tanks, recentStats, activeEngineIds) {
  const tankEngineIds = new Set(tanks.flatMap(t => t.engineIds || []));
  const preferredOrder = ['agy', 'codex', 'opencode', 'claude-code', 'grok-build'];
  const rankOf = id => {
    const i = preferredOrder.indexOf(id);
    return i >= 0 ? i : preferredOrder.length;
  };
  const candidates = engines.filter(e => tankEngineIds.has(e.id));
  const pool = candidates.length ? candidates : engines;
  const sorted = [...pool].sort((a, b) => {
    const ca = recentStats.get(a.id)?.count || 0;
    const cb = recentStats.get(b.id)?.count || 0;
    if (ca !== cb) return cb - ca;
    const aa = activeEngineIds.has(a.id) ? 1 : 0;
    const ab = activeEngineIds.has(b.id) ? 1 : 0;
    if (aa !== ab) return ab - aa;
    const la = recentStats.get(a.id)?.lastAt || '';
    const lb = recentStats.get(b.id)?.lastAt || '';
    if (la !== lb) return lb.localeCompare(la);
    const ra = rankOf(a.id), rb = rankOf(b.id);
    if (ra !== rb) return ra - rb;
    return String(a.id).localeCompare(String(b.id));
  });
  return sorted[0]?.id || null;
}

export function selectSidebarSlots(tanks, catalog, primaryEngineId, recentStats) {
  if (!tanks.length) return [];
  const engineUsageOf = tank => (tank.engineIds || []).reduce((sum, id) => sum + (recentStats.get(id)?.count || 0), 0);
  const mostUsedEngineTank = candidates => candidates.filter(t => (t.engineIds || []).length > 0)
    .sort((a, b) => engineUsageOf(b) - engineUsageOf(a))[0];
  const chatTank = (catalog?.activeId ? tanks.find(t => (t.connectionIds || []).includes(catalog.activeId)) : null)
    || tanks.find(t => (t.uses || []).some(u => u.kind === 'chat' && u.active))
    || null;
  const engineTank = (primaryEngineId ? tanks.find(t => (t.engineIds || []).includes(primaryEngineId)) : null)
    || mostUsedEngineTank(tanks)
    || null;

  const slots = [];
  const usedIds = new Set();
  const pushSlot = (tank, roleLabel) => {
    if (!tank || usedIds.has(tank.id) || slots.length >= 2) return;
    usedIds.add(tank.id);
    slots.push({ tankId: tank.id, roleLabel });
  };

  if (chatTank && engineTank && chatTank.id === engineTank.id) {
    pushSlot(chatTank, '聊天·引擎');
  } else {
    if (chatTank) pushSlot(chatTank, '聊天');
    if (engineTank) pushSlot(engineTank, '主引擎');
  }

  if (slots.length < 2) {
    const remaining = tanks.filter(t => !usedIds.has(t.id));
    const pickNext = remaining.find(t => t.primaryPercent !== null && t.primaryPercent <= 15)
      || mostUsedEngineTank(remaining)
      || remaining[0];
    if (pickNext) {
      const label = pickNext.primaryPercent !== null && pickNext.primaryPercent <= 15
        ? '偏低'
        : (pickNext.engineIds?.length ? '引擎' : (pickNext.kind === 'balance' ? '余额' : '路由'));
      pushSlot(pickNext, label);
    }
  }

  // Annotate featured role badges for the popover
  for (const tank of tanks) {
    const isChat = Boolean(chatTank && tank.id === chatTank.id);
    const isEng = Boolean(engineTank && tank.id === engineTank.id);
    tank.sidebarRole = isChat && isEng ? '聊天·引擎' : isChat ? '聊天' : isEng ? '主引擎' : null;
  }
  return slots;
}
