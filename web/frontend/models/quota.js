import { ENGINE_ORDER, balances, formatMoney, percents, resetTime } from './state.js';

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
  const isBalance = tank.kind === 'balance';
  const isLoading = tank.status === 'loading' && !windows.length && !tank.balanceLabel;
  const isErrorNoData = tank.status === 'error' && !windows.length && !tank.balanceLabel;
  const primaryPoolWindows = windows.filter(window => window.limitId === 'primary' || window.limitId === 'codex');
  const primaryWindows = primaryPoolWindows.length ? primaryPoolWindows : windows;
  const weekly = primaryWindows.find(window => duration(window) === 10080) || null;
  const fiveHours = primaryWindows.find(window => duration(window) === 300) || null;
  const single = !weekly && !fiveHours ? (primaryWindows[0] || null) : null;
  const hasLow = Boolean(
    tank.alert
    || (fiveHours && fiveHours.remainingPercent <= 15)
    || (weekly && weekly.remainingPercent <= 15)
    || (single && single.remainingPercent <= 15)
    || (!fiveHours && !weekly && !single && typeof tank.primaryPercent === 'number' && tank.primaryPercent <= 15)
  );
  return { isBalance, isLoading, isErrorNoData, weekly, fiveHours, single, hasLow };
}

function renderCardMeters(tank, esc) {
  const m = tankMetrics(tank);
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
    m.hasLow ? 'is-low' : '',
    m.isBalance ? 'is-balance' : '',
    tank.stale ? 'is-stale' : '',
    isPopoverOpen ? 'is-open' : '',
  ].filter(Boolean).join(' ');

  return `<button type="button" class="${classes}" data-action="models-quota" data-id="${esc(tank.id)}" aria-label="${esc(tankDescription(tank, roleLabel))}" aria-busy="${Boolean(m.isLoading)}" aria-expanded="${Boolean(isPopoverOpen)}" aria-controls="model-quota-popover">
      <div class="quota-card-top"><span class="quota-card-brand">${brandSvg}<span>${esc(label)}</span></span>${roleLabel ? `<span class="quota-card-role">${esc(roleLabel)}</span>` : ''}</div>
      ${renderCardMeters(tank, esc)}
    </button>`;
}

export {
  quotaCard, renderCardMeters, sortEngineList, tankIconDescriptor, tankMetrics, usageBody,
};
