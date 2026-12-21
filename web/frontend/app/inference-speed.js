import { api, render, renderTopbar, scheduleRefresh, toast } from './commands.js';
import { esc, formatTime, icon } from './dom.js';
import { isArchivedRoom, roomById, roomPath, state, ui } from './state.js';

export function roomSpeedState(room) {
  if (!room?.id) return null;
  const cachedPanel = ui.speedPanelData?.[room.id];
  if (cachedPanel && typeof cachedPanel === 'object') return cachedPanel;
  return room.inference_speed || null;
}

export function isRoomAccelerated(room) {
  const s = roomSpeedState(room);
  return Boolean(s?.active && (s.count || s.items?.length));
}

export function roomSendSpeedState(room) {
  const speed = roomSpeedState(room);
  if (!speed?.active) return { active: false, paused: false, speed: null, label: '', hasAdvice: false };
  const items = Array.isArray(speed.items) ? speed.items : [];
  const chatItem = items.find(it => it.scope_kind === 'room_chat') || null;
  const primary = chatItem || items[0] || null;
  const eligibleItems = items.filter(it => !it.eligibility || it.eligibility === 'eligible');
  const effective = (chatItem && (!chatItem.eligibility || chatItem.eligibility === 'eligible'))
    ? chatItem
    : (eligibleItems[0] || null);
  return {
    active: Boolean(effective),
    paused: !effective && Boolean(speed.paused),
    speed: effective?.speed || primary?.speed || speed.primary_speed || null,
    label: effective?.label || speed.badge_label || primary?.label || 'Fast',
    hasAdvice: Boolean(speed.has_advice),
  };
}

export function syncComposerSendSpeed(button, room) {
  if (!button) return;
  const info = roomSendSpeedState(room);
  const isActive = Boolean(info.active);
  const isUltra = isActive && info.speed === 'ultrafast';
  button.classList.toggle('is-speed-active', isActive);
  button.classList.toggle('is-speed-ultra', isUltra);
  const desiredIcon = isActive ? 'sendFast' : 'send';
  const desiredLabel = isActive ? (info.label || (isUltra ? 'Ultra' : 'Fast')) : '';
  if (button.dataset.speedLabel !== desiredLabel) button.dataset.speedLabel = desiredLabel;
  if (button.dataset.sendIcon !== desiredIcon) {
    button.dataset.sendIcon = desiredIcon;
    const iconSlot = button.querySelector('.composer-send-icon');
    if (iconSlot) iconSlot.innerHTML = icon(desiredIcon, 22);
  }
}

export function renderComposerSpeedButton(room) {
  if (!room?.id || isArchivedRoom(room)) return '';
  const pendingSync = ui.speedPendingSync?.[room.id] || null;
  const info = roomSendSpeedState(room);
  const open = ui.menu === 'composer-speed' && ui.roomId === room.id;
  const classes = [
    'icon-button',
    'composer-speed-btn',
    'menu-anchor',
    info.active ? 'is-active' : '',
    info.active && info.speed === 'ultrafast' ? 'is-ultra' : '',
    info.paused || pendingSync ? 'is-paused' : '',
    info.hasAdvice ? 'has-advice' : '',
    open ? 'is-open' : '',
  ].filter(Boolean).join(' ');
  const title = pendingSync
    ? '加速模式（关闭待同步）'
    : info.active
      ? `加速模式：${info.label}（点击切换或关闭）`
      : info.paused
        ? '加速模式已暂停（点击查看）'
        : '加速模式（点击开启加速）';
  return `<button class="${classes}" type="button" data-action="toggle-speed-popover" data-source="composer" data-room-id="${esc(room.id)}" aria-expanded="${open}" aria-haspopup="dialog" title="${esc(title)}" aria-label="${esc(title)}">${icon('bolt', 18)}${info.hasAdvice ? '<i class="composer-speed-dot" aria-hidden="true"></i>' : ''}</button>`;
}

export function renderComposerSpeedPopover(room) {
  if (!room?.id || isArchivedRoom(room)) return '';
  if (ui.menu !== 'composer-speed' || ui.roomId !== room.id) return '';
  const speed = roomSpeedState(room);
  const pendingSync = ui.speedPendingSync?.[room.id] || null;
  return renderSpeedPopover(room, speed, pendingSync, { placement: 'composer' });
}

export function countAcceleratedRooms(entries) {
  const seen = new Set();
  for (const entry of entries || []) {
    const room = entry?.room || entry;
    if (!room?.id) continue;
    if (isRoomAccelerated(room)) seen.add(room.id);
  }
  return seen.size;
}

export function renderSidebarSpeedBolt(room) {
  if (!isRoomAccelerated(room)) return '';
  const speed = roomSpeedState(room);
  const label = speed?.badge_label || '加速已开启';
  const extra = speed?.paused ? '（加速暂停）' : speed?.downgraded ? '（上次按标准速度处理）' : '';
  return `<span class="speed-sidebar-bolt${speed?.paused ? ' is-paused' : ''}" title="加速模式：${esc(label)}${esc(extra)}" aria-label="已开启加速 ${esc(label)}">${icon('bolt', 13)}</span>`;
}

export function renderCollapsedSpeedCount(entries, compact = false) {
  const count = countAcceleratedRooms(entries);
  if (!count) return '';
  return `<span class="speed-collapsed-badge${compact ? ' is-compact' : ''}" title="${count} 个群已开启加速" aria-label="${count} 个群已开启加速">${icon('bolt', 11)}<span>${count}${compact ? '' : ' 群'}</span></span>`;
}

function formatResetShort(iso) {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const now = new Date();
  const target = new Date(ms);
  const diffMs = ms - now.getTime();
  if (diffMs <= 0) return '即将重置';
  const sameDay = now.getFullYear() === target.getFullYear()
    && now.getMonth() === target.getMonth()
    && now.getDate() === target.getDate();
  if (sameDay) return `${formatTime(iso)} 重置`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (tomorrow.getFullYear() === target.getFullYear()
      && tomorrow.getMonth() === target.getMonth()
      && tomorrow.getDate() === target.getDate()) {
    return `明天 ${formatTime(iso)} 重置`;
  }
  const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  if (diffMs < 6 * 86400_000) return `${weekdays[target.getDay()]}重置`;
  return `${target.getMonth() + 1}/${target.getDate()} 重置`;
}

function formatExpiryShort(iso) {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const now = new Date();
  const target = new Date(ms);
  const diffMs = ms - now.getTime();
  if (diffMs <= 0) return '已到期';
  const sameDay = now.getFullYear() === target.getFullYear()
    && now.getMonth() === target.getMonth()
    && now.getDate() === target.getDate();
  if (sameDay) return `今天 ${formatTime(iso)} 到期`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (tomorrow.getFullYear() === target.getFullYear()
      && tomorrow.getMonth() === target.getMonth()
      && tomorrow.getDate() === target.getDate()) {
    return '明天到期';
  }
  return `${target.getMonth() + 1}/${target.getDate()} 到期`;
}

function lastResultView(item) {
  if (item.eligibility && item.eligibility !== 'eligible') {
    return {
      cls: 'is-warn',
      iconName: 'warnOutline',
      text: item.eligibility_reason || '加速暂停',
    };
  }
  const lr = item.last_result;
  if (!lr) {
    return { cls: 'is-muted', iconName: '', text: '等待首次请求' };
  }
  if (lr.status === 'matched') {
    return { cls: 'is-ok', iconName: 'check', text: item.label || lr.reported_speed || 'Fast' };
  }
  if (lr.status === 'downgraded_standard') {
    return {
      cls: 'is-warn',
      iconName: 'warnOutline',
      text: lr.reason || `上次按标准速度处理，下次仍将请求 ${item.label || 'Fast'}`,
    };
  }
  if (lr.status === 'error') {
    return { cls: 'is-warn', iconName: 'warnOutline', text: lr.reason || '上次加速请求失败' };
  }
  if (lr.status === 'reported_other' && lr.reported_wire_value) {
    return { cls: 'is-muted', iconName: '', text: `回报 ${lr.reported_wire_value}` };
  }
  return {
    cls: 'is-muted',
    iconName: '',
    text: lr.reason || '实际档位未回报',
  };
}

function renderQuotaRows(quotas) {
  if (!Array.isArray(quotas) || !quotas.length) return '';
  return quotas.map(q => {
    const staleTag = q.stale ? '<span class="speed-stale-tag">待刷新</span>' : '';
    const windowRows = (q.windows || []).map(w => {
      const remText = w.remaining_percent != null ? `剩余 ${Math.round(w.remaining_percent)}%` : '余量未知';
      const resetText = formatResetShort(w.resets_at);
      const val = [remText, resetText].filter(Boolean).join(' · ');
      return `<div class="speed-kv-row">
        <span class="speed-kv-label">${esc(w.label || w.name || '额度')}</span>
        <span class="speed-kv-value">${esc(val)}${staleTag}</span>
      </div>`;
    }).join('');
    const balanceRow = !windowRows && q.balance_label
      ? `<div class="speed-kv-row"><span class="speed-kv-label">账户余额</span><span class="speed-kv-value">${esc(q.balance_label)}${staleTag}</span></div>`
      : '';
    let resetCardRow = '';
    const rc = q.reset_credits;
    const isCodexTank = q.kind === 'codex' || String(q.tank_id || '').startsWith('codex:');
    if (rc) {
      if (rc.status === 'known') {
        const count = Number.isFinite(Number(rc.availableCount)) ? Number(rc.availableCount) : (rc.credits?.length ?? 0);
        const soonestExp = (rc.credits || [])
          .map(c => c.expiresAt)
          .filter(Boolean)
          .sort((a, b) => String(a).localeCompare(String(b)))[0] || null;
        const expText = soonestExp ? formatExpiryShort(soonestExp) : '';
        const val = count > 0
          ? `${count} 张${expText ? ` · ${expText}` : ''}`
          : '0 张';
        resetCardRow = `<div class="speed-kv-row">
          <span class="speed-kv-label">重置卡</span>
          <span class="speed-kv-value">${esc(val)}</span>
        </div>`;
      } else if (isCodexTank) {
        resetCardRow = `<div class="speed-kv-row">
          <span class="speed-kv-label">重置卡</span>
          <span class="speed-kv-value is-muted">未知</span>
        </div>`;
      }
    }
    return `${windowRows}${balanceRow}${resetCardRow}`;
  }).join('');
}

function renderAdviceSection(roomId, adviceList, items) {
  if (!Array.isArray(adviceList) || !adviceList.length) return '';
  return adviceList.map(adv => {
    const targetItem = (items || []).find(it => it.id === adv.setting_id) || items?.[0] || null;
    const isViewResets = adv.recommended_action === 'view_resets';
    const offLabel = targetItem?.source === 'engine_config'
      ? '本群改回标准'
      : targetItem?.speed === 'ultrafast'
        ? '关闭超高速'
        : targetItem?.scope_kind === 'task_engine'
          ? '关闭该任务加速'
          : '关闭本群加速';
    const actionsHtml = isViewResets
      ? `<button type="button" class="speed-btn-secondary" data-action="speed-advice-action" data-room-id="${esc(roomId)}" data-advice-id="${esc(adv.id)}" data-advice-action="dismiss" data-revision="${esc(adv.settings_revision ?? '')}" ${ui.speedBusy ? 'disabled' : ''}>知道了</button>
         <button type="button" class="speed-btn-warm" data-action="refresh-speed-panel" data-room-id="${esc(roomId)}" ${ui.speedPanelLoading ? 'disabled' : ''}>刷新重置卡</button>`
      : `<button type="button" class="speed-btn-secondary" data-action="speed-advice-action" data-room-id="${esc(roomId)}" data-advice-id="${esc(adv.id)}" data-advice-action="keep_on" data-revision="${esc(adv.settings_revision ?? '')}" ${ui.speedBusy ? 'disabled' : ''}>保持开启</button>
         <button type="button" class="speed-btn-warm" data-action="speed-advice-action" data-room-id="${esc(roomId)}" data-advice-id="${esc(adv.id)}" data-advice-action="turn_off" data-revision="${esc(adv.settings_revision ?? '')}" ${ui.speedBusy ? 'disabled' : ''}>${esc(offLabel)}</button>`;
    return `<div class="speed-advice-box">
      <div class="speed-advice-head">
        <span class="speed-advice-title">${icon('bolt', 13)}<span>${esc(adv.headline || '加速建议')}</span></span>
        <span class="speed-advice-private">仅你可见</span>
      </div>
      <p class="speed-advice-copy">${esc(adv.message || '')}</p>
      <div class="speed-advice-actions">${actionsHtml}</div>
    </div>`;
  }).join('');
}

function buildPillAriaLabel(room, speed, pendingSync) {
  if (!speed?.active) return '加速模式';
  const primary = speed.items?.[0];
  const scopePart = speed.count > 1
    ? `${speed.count} 项加速`
    : (primary?.scope_label || '本群主对话');
  const statusPart = pendingSync
    ? '关闭待同步'
    : speed.paused
      ? '加速暂停'
      : `${speed.badge_label || primary?.label || 'Fast'} 已开启`;
  const advicePart = speed.has_advice ? '，有一条额度建议' : '';
  const downPart = speed.downgraded ? '，上次按标准速度处理' : '';
  return `${scopePart}，${statusPart}${advicePart}${downPart}，查看或关闭加速`;
}

export function renderRoomSpeedHeaderControl(room) {
  if (!room?.id || isArchivedRoom(room)) return '';
  const speed = roomSpeedState(room);
  const pendingSync = ui.speedPendingSync?.[room.id] || null;
  if (!speed?.active && !pendingSync) return '';

  const open = ui.menu === 'speed' && ui.roomId === room.id;
  const label = pendingSync ? '待同步' : (speed?.badge_label || 'Fast');
  const showAdviceText = Boolean(speed?.has_advice && !pendingSync);
  const showDowngradeWarn = Boolean(speed?.downgraded && !speed?.paused && !pendingSync);
  const pillClasses = [
    'speed-header-pill',
    open ? 'is-open' : '',
    speed?.paused ? 'is-paused' : '',
    pendingSync ? 'is-pending-sync' : '',
    speed?.has_advice ? 'has-advice' : '',
  ].filter(Boolean).join(' ');

  const ariaLabel = buildPillAriaLabel(room, speed, pendingSync);
  const popoverHtml = open ? renderSpeedPopover(room, speed, pendingSync, { placement: 'header' }) : '';

  return `<div class="speed-header-anchor menu-anchor" data-no-drag>
    <button type="button" class="${pillClasses}" data-action="toggle-speed-popover" data-source="header" data-room-id="${esc(room.id)}" aria-expanded="${open}" aria-haspopup="dialog" aria-label="${esc(ariaLabel)}" title="${esc(ariaLabel)}">
      <span class="speed-pill-bolt" aria-hidden="true">${icon('bolt', 13)}</span>
      <span class="speed-pill-text">${esc(label)}</span>
      ${showAdviceText ? '<span class="speed-advice-text"> · 建议</span><i class="speed-advice-dot" aria-hidden="true"></i>' : ''}
      ${showDowngradeWarn ? `<span class="speed-pill-warn" title="上次按标准速度处理" aria-hidden="true">${icon('warnOutline', 13)}</span>` : ''}
      <span class="speed-pill-caret" aria-hidden="true">${icon('chevronDown', 12)}</span>
    </button>
    ${popoverHtml}
  </div>`;
}

function renderTierSwitcher(room, chatItem, panelData) {
  const hasCapsField = Boolean(panelData && Object.hasOwn(panelData, 'chat_capabilities'));
  const chatCaps = panelData?.chat_capabilities || null;
  const chatPaused = Boolean(chatItem && chatItem.eligibility && chatItem.eligibility !== 'eligible');
  const activeTier = chatItem && !chatPaused ? chatItem.speed : 'standard';
  const fastTier = chatCaps?.tiers?.fast || { status: hasCapsField && !chatCaps ? 'unsupported' : 'unknown', label: 'Fast' };
  const ultraTier = chatCaps?.tiers?.ultrafast || null;
  const showUltra = activeTier === 'ultrafast'
    || chatItem?.speed === 'ultrafast'
    || Boolean(ultraTier && ultraTier.status !== 'unsupported');

  const noModel = hasCapsField && !chatCaps;
  const fastUnsupported = noModel || fastTier.status === 'unsupported';
  const ultraUnsupported = noModel || !ultraTier || ultraTier.status === 'unsupported';

  const options = [
    {
      speed: 'standard',
      label: '标准',
      selected: activeTier === 'standard' && !chatPaused,
      disabled: ui.speedBusy,
      extraClass: '',
      title: '按标准速度运行本群主对话',
    },
    {
      speed: 'fast',
      label: fastTier.label || 'Fast',
      selected: activeTier === 'fast',
      disabled: ui.speedBusy || fastUnsupported,
      extraClass: 'is-fast',
      title: fastUnsupported ? (fastTier.reason || '当前模型不支持 Fast 加速') : `开启 ${fastTier.label || 'Fast'} 加速`,
    },
    ...(showUltra ? [{
      speed: 'ultrafast',
      label: ultraTier?.label || 'Ultra',
      selected: activeTier === 'ultrafast',
      disabled: ui.speedBusy || ultraUnsupported,
      extraClass: 'is-ultra',
      title: ultraUnsupported ? (ultraTier?.reason || '当前模型不支持 Ultra 超高速') : '开启 Ultra 超高速',
    }] : []),
  ];

  const modelName = chatCaps?.model_id || chatItem?.model_id || '';
  const connName = chatCaps?.connection_name || '';
  const paidTag = chatCaps?.billing?.requires_explicit_cost_auth
    ? '<span class="speed-source-tag">另行计费</span>'
    : '';
  const modelLine = noModel
    ? '<div class="speed-single-meta"><span>当前群尚未配置主对话模型连接</span></div>'
    : (modelName
      ? `<div class="speed-single-meta"><span>本群主对话 · ${esc(modelName)}${connName ? ` (${esc(connName)})` : ''}</span>${paidTag}</div>`
      : '');
  const unsupportedNote = !noModel && fastUnsupported && fastTier.reason
    ? `<div class="speed-reason-note">${esc(fastTier.reason)}</div>`
    : '';

  return `${modelLine}
    <div class="speed-tier-switch" role="radiogroup" aria-label="本群主对话加速档位">
      ${options.map(opt => `<button type="button" role="radio" aria-checked="${opt.selected}" class="speed-tier-opt ${opt.extraClass}${opt.selected ? ' is-selected' : ''}" data-action="set-room-speed" data-room-id="${esc(room.id)}" data-speed="${esc(opt.speed)}" title="${esc(opt.title)}" ${opt.disabled ? 'disabled' : ''}>${opt.speed !== 'standard' ? icon('bolt', 12) : ''}<span>${esc(opt.label)}</span></button>`).join('')}
    </div>
    ${unsupportedNote}`;
}

function renderSpeedPopover(room, speed, pendingSync, { placement = 'header' } = {}) {
  const items = Array.isArray(speed?.items) ? speed.items : [];
  const chatItem = items.find(it => it.scope_kind === 'room_chat') || null;
  const otherItems = items.filter(it => it.scope_kind !== 'room_chat');
  const primary = items[0] || null;
  const multi = items.length > 1;
  const panelData = ui.speedPanelData?.[room.id] || speed;
  const quotas = Array.isArray(panelData?.quotas) ? panelData.quotas : [];
  const adviceList = Array.isArray(panelData?.advice) ? panelData.advice : (speed?.advice || []);

  const switcherHtml = renderTierSwitcher(room, chatItem, panelData);

  let detailHtml = '';
  if (chatItem && !otherItems.length) {
    const lr = lastResultView(chatItem);
    detailHtml = `<div class="speed-divider"></div>
      <div class="speed-kv-row">
        <span class="speed-kv-label">最近一次请求</span>
        <span class="speed-kv-value speed-result-val ${lr.cls}">${lr.iconName ? icon(lr.iconName, 14) : ''}<span>${esc(lr.text)}</span></span>
      </div>`;
  } else if (items.length > 1) {
    detailHtml = `<div class="speed-divider"></div>
      <div class="speed-multi-list">${items.map(item => {
        const lr = lastResultView(item);
        const sourceTag = item.source === 'engine_config' ? '<span class="speed-source-tag">来自引擎设置</span>' : '';
        return `<div class="speed-multi-item">
          <div class="speed-multi-copy">
            <div class="speed-multi-head">
              <strong>${esc(item.scope_label || '本群加速')}</strong>
              <span class="speed-tier-chip">${icon('bolt', 11)}<span>${esc(item.label || item.speed)}</span></span>
              ${sourceTag}
            </div>
            <div class="speed-multi-sub">${esc(item.model_id || '默认模型')} · <span class="speed-status-inline ${lr.cls}">${esc(lr.text)}</span></div>
          </div>
          <button type="button" class="speed-item-off-btn" data-action="clear-room-speed" data-room-id="${esc(room.id)}" data-setting-id="${esc(item.id)}" data-revision="${esc(item.revision ?? '')}" ${ui.speedBusy ? 'disabled' : ''}>关闭</button>
        </div>`;
      }).join('')}</div>`;
  } else if (otherItems.length === 1) {
    const engItem = otherItems[0];
    const lr = lastResultView(engItem);
    const sourceTag = engItem.source === 'engine_config' ? '<span class="speed-source-tag">来自引擎设置</span>' : '';
    detailHtml = `<div class="speed-divider"></div>
      <div class="speed-single-meta">
        <span>${esc(engItem.scope_label || '任务加速')}${engItem.model_id ? ` · ${esc(engItem.model_id)}` : ''}</span>
        <span class="speed-tier-chip">${icon('bolt', 11)}<span>${esc(engItem.label || engItem.speed)}</span></span>
        ${sourceTag}
      </div>
      <div class="speed-kv-row">
        <span class="speed-kv-label">最近一次请求</span>
        <span class="speed-kv-value speed-result-val ${lr.cls}">${lr.iconName ? icon(lr.iconName, 14) : ''}<span>${esc(lr.text)}</span></span>
      </div>`;
  }

  const chatBillingNotice = panelData?.chat_capabilities?.billing?.panel_notice || null;
  const billingNotice = primary?.billing_notice
    || chatBillingNotice
    || (items.some(it => it.billing_short_label === '另行计费')
      ? '加速请求可能另行计费。'
      : '加速请求可能消耗更多订阅额度。');

  const offCtaLabel = multi
    ? '关闭本群全部加速'
    : primary?.source === 'engine_config'
      ? '本群改回标准速度'
      : primary?.speed === 'ultrafast'
        ? '关闭超高速'
        : primary?.scope_kind === 'task_engine'
          ? '关闭该任务加速'
          : '关闭本群加速';

  const pendingSyncBanner = pendingSync
    ? `<div class="speed-sync-error" role="alert">
        <span>未送达宿主机：${esc(pendingSync.error || '网络连接失败')}</span>
        <button type="button" class="speed-retry-btn" data-action="retry-speed-clear" data-room-id="${esc(room.id)}" ${ui.speedBusy ? 'disabled' : ''}>重试</button>
      </div>`
    : '';

  const popoverCls = placement === 'composer' ? 'speed-popover is-composer-popover' : 'speed-popover';
  return `<div class="speed-sheet-backdrop" data-action="close-speed-popover" aria-hidden="true"></div>
    <div class="${popoverCls}" role="dialog" aria-label="加速模式" data-no-drag>
      <div class="speed-sheet-handle" aria-hidden="true"></div>
      <div class="speed-popover-head">
        <strong>加速模式</strong>
        <div class="speed-popover-head-actions">
          <button type="button" class="speed-icon-btn ${ui.speedPanelLoading ? 'is-spinning' : ''}" data-action="refresh-speed-panel" data-room-id="${esc(room.id)}" title="刷新额度与状态" aria-label="刷新额度与状态" ${ui.speedPanelLoading ? 'disabled' : ''}>${icon('refresh', 14)}</button>
          <button type="button" class="speed-icon-btn" data-action="close-speed-popover" title="关闭" aria-label="关闭">${icon('close', 15)}</button>
        </div>
      </div>
      ${switcherHtml}
      ${detailHtml}
      ${quotas.length ? `<div class="speed-quota-rows">${renderQuotaRows(quotas)}</div>` : (ui.speedPanelLoading ? '<div class="speed-loading-row">正在读取实时额度…</div>' : '')}
      ${renderAdviceSection(room.id, adviceList, items)}
      ${pendingSyncBanner}
      <div class="speed-billing-bar">${esc(billingNotice)}</div>
      ${items.length ? `<button type="button" class="speed-off-cta" data-action="clear-room-speed" data-room-id="${esc(room.id)}" ${multi ? 'data-clear-all="1"' : `data-setting-id="${esc(primary.id)}" data-revision="${esc(primary.revision ?? '')}"`} ${ui.speedBusy ? 'disabled' : ''}>${ui.speedBusy ? '正在关闭…' : esc(offCtaLabel)}</button>` : ''}
    </div>`;
}

export function renderSpeedAdviceBubble(message, roomId) {
  const card = message.card || {};
  const status = card.status || 'open';
  const isActed = status !== 'open';
  const bodyText = card.summary || message.content || '';
  const offLabel = card.speed_label || (card.speed_tier === 'ultrafast' ? '关闭超高速' : '关闭本群加速');
  const isViewResets = card.speed_action_kind === 'view_resets';

  const footerHtml = isActed
    ? `<div class="speed-card-settled">${icon('check', 13)}<span>${esc(card.status_label || (status === 'turned_off' ? '已关闭加速' : status === 'kept_on' ? '已保持开启' : '建议已收起'))}</span></div>`
    : `<div class="speed-card-actions">
        <button type="button" class="speed-btn-secondary" data-action="hub-card-action" data-id="${esc(message.id)}" data-card-action="speed_keep_on">保持开启</button>
        ${isViewResets
          ? `<button type="button" class="speed-btn-warm" data-action="open-speed-popover" data-room-id="${esc(roomId || card.source_room_id || '')}">查看重置卡</button>`
          : `<button type="button" class="speed-btn-warm" data-action="hub-card-action" data-id="${esc(message.id)}" data-card-action="speed_turn_off">${esc(offLabel)}</button>`}
      </div>`;

  return `<article data-message-id="${esc(message.id)}" data-motion-key="message:${esc(message.clientId || message.id)}" class="chat-message incoming in-group speed-advice-entry">
    <div class="speed-advice-card ${isActed ? 'is-settled' : ''}" role="region" aria-label="${esc(card.title || '加速建议')}">
      <div class="speed-advice-card-head">
        <span class="speed-advice-card-title">${icon('bolt', 14)}<span>${esc(card.title || '加速建议')}</span></span>
        <span class="speed-advice-card-badge">${esc(card.badge || '仅你可见')}</span>
      </div>
      <div class="speed-advice-card-body">${esc(bodyText)}</div>
      ${footerHtml}
    </div>
  </article>`;
}

export function renderDrawerSpeedBadge(speed, label = null) {
  if (!speed || speed === 'standard') return '';
  const text = label || (speed === 'ultrafast' ? 'Ultra' : 'Fast');
  return `<span class="speed-drawer-badge" title="已为此任务开启 ${esc(text)} 加速">${icon('bolt', 11)}<span>${esc(text)}</span></span>`;
}

export function syncRoomSpeedSummary(roomId, summary) {
  if (!roomId || !summary) return;
  if (!ui.speedPanelData) ui.speedPanelData = {};
  ui.speedPanelData[roomId] = summary;
  for (const list of [state.rooms, state.shelvedRooms, state.archivedRooms]) {
    if (!Array.isArray(list)) continue;
    const idx = list.findIndex(r => r?.id === roomId);
    if (idx >= 0) {
      list[idx] = { ...list[idx], inference_speed: summary };
    }
  }
  if (!summary.active && ui.speedPendingSync?.[roomId]) {
    delete ui.speedPendingSync[roomId];
  }
}

export async function loadRoomSpeedPanel(roomId, { refresh = false, silent = false } = {}) {
  if (!roomId) return null;
  ui.speedPanelLoading = true;
  if (!silent) render();
  try {
    const query = refresh ? '?refresh=1' : '';
    const data = await api(`${roomPath(roomId)}/speed${query}`);
    if (data && typeof data === 'object') {
      syncRoomSpeedSummary(roomId, data);
    }
    return data;
  } catch (error) {
    if (!silent) toast(error?.message || '读取加速状态失败', true);
    return null;
  } finally {
    ui.speedPanelLoading = false;
    render();
    renderTopbar();
  }
}

async function performSetSpeed(roomId, speed) {
  if (!roomId || !speed || ui.speedBusy) return;
  ui.speedBusy = true;
  render();
  try {
    const res = await api(`${roomPath(roomId)}/speed/set`, 'POST', {
      scope: 'room_chat',
      speed,
      cost_authorized: true,
    });
    if (res?.room_speed) {
      syncRoomSpeedSummary(roomId, res.room_speed);
    }
    if (res?.ok === false) {
      toast(res.reason || '当前模型不支持此加速档位', true);
      void loadRoomSpeedPanel(roomId, { silent: true });
      return;
    }
    if (ui.speedPendingSync?.[roomId]) delete ui.speedPendingSync[roomId];
    const activeLabel = res?.setting?.label || (speed === 'ultrafast' ? 'Ultra' : 'Fast');
    toast(`已为本群开启 ${activeLabel} 加速`);
    render();
    renderTopbar();
    scheduleRefresh(200);
  } catch (error) {
    toast(`开启加速失败：${error?.message || '请稍后重试'}`, true);
  } finally {
    ui.speedBusy = false;
    render();
  }
}

async function performClearSpeed(roomId, payload, { keepOpen = false } = {}) {
  if (!roomId || ui.speedBusy) return;
  ui.speedBusy = true;
  render();
  try {
    const res = await api(`${roomPath(roomId)}/speed/clear`, 'POST', payload);
    if (ui.speedPendingSync?.[roomId]) delete ui.speedPendingSync[roomId];
    if (res?.room_speed) {
      syncRoomSpeedSummary(roomId, res.room_speed);
    }
    if (!res?.room_speed?.active) {
      if (ui.menu === 'speed' || (!keepOpen && ui.menu === 'composer-speed')) ui.menu = null;
    }
    toast(res?.notice || (res?.in_flight ? '后续加速已关闭，进行中的请求仍可能按原档计费。' : '已切回标准速度'));
    render();
    renderTopbar();
    scheduleRefresh(200);
  } catch (error) {
    if (!ui.speedPendingSync) ui.speedPendingSync = {};
    ui.speedPendingSync[roomId] = {
      payload,
      error: error?.message || '请求未送达宿主机',
      failedAt: Date.now(),
    };
    toast(`关闭加速未送达：${error?.message || '请稍后重试'}`, true);
    render();
    renderTopbar();
  } finally {
    ui.speedBusy = false;
    render();
  }
}

export const speedActions = {
  async 'toggle-speed-popover'({ element }) {
    const roomId = element?.dataset?.roomId || ui.roomId;
    if (!roomId) return;
    const menuName = element?.dataset?.source === 'composer' ? 'composer-speed' : 'speed';
    if (ui.menu === menuName && ui.roomId === roomId) {
      ui.menu = null;
      return render();
    }
    ui.menu = menuName;
    render();
    void loadRoomSpeedPanel(roomId, { silent: true });
  },
  async 'open-speed-popover'({ element }) {
    const roomId = element?.dataset?.roomId || ui.roomId;
    if (!roomId) return;
    const targetRoom = roomById(roomId);
    ui.menu = isRoomAccelerated(targetRoom) ? 'speed' : 'composer-speed';
    render();
    void loadRoomSpeedPanel(roomId, { silent: true });
  },
  'close-speed-popover'() {
    if (ui.menu === 'speed' || ui.menu === 'composer-speed') ui.menu = null;
    return render();
  },
  async 'set-room-speed'({ element }) {
    const roomId = element?.dataset?.roomId || ui.roomId;
    const speed = element?.dataset?.speed;
    if (!roomId || !speed || ui.speedBusy) return;
    const currentRoom = roomById(roomId);
    const speedSnap = roomSpeedState(currentRoom);
    const chatItem = (speedSnap?.items || []).find(it => it.scope_kind === 'room_chat') || null;
    const chatPaused = Boolean(chatItem && chatItem.eligibility && chatItem.eligibility !== 'eligible');
    if (speed === 'standard') {
      if (!chatItem) return;
      await performClearSpeed(roomId, {
        scope: 'room_chat',
        setting_id: chatItem.id,
        ...(chatItem.revision ? { expected_revision: chatItem.revision } : {}),
      }, { keepOpen: ui.menu === 'composer-speed' });
      return;
    }
    if (chatItem && !chatPaused && chatItem.speed === speed) return;
    await performSetSpeed(roomId, speed);
  },
  async 'refresh-speed-panel'({ element }) {
    const roomId = element?.dataset?.roomId || ui.roomId;
    if (!roomId) return;
    await loadRoomSpeedPanel(roomId, { refresh: true });
  },
  async 'clear-room-speed'({ element }) {
    const roomId = element?.dataset?.roomId || ui.roomId;
    if (!roomId) return;
    const clearAll = element?.dataset?.clearAll === '1';
    const settingId = element?.dataset?.settingId || null;
    const rawRev = element?.dataset?.revision;
    const revNum = rawRev !== undefined && rawRev !== '' && Number.isFinite(Number(rawRev)) ? Number(rawRev) : null;
    let payload;
    if (clearAll) {
      const currentRoom = roomById(roomId);
      const speedSnap = roomSpeedState(currentRoom);
      const revEntries = (speedSnap?.items || [])
        .filter(it => it?.id && Number.isFinite(Number(it.revision)))
        .map(it => [it.id, Number(it.revision)]);
      payload = {
        clear_all: true,
        ...(revEntries.length ? { expected_revisions: Object.fromEntries(revEntries) } : {}),
      };
    } else {
      payload = {
        ...(settingId ? { setting_id: settingId } : {}),
        ...(revNum != null && revNum > 0 ? { expected_revision: revNum } : {}),
      };
    }
    await performClearSpeed(roomId, payload);
  },
  async 'retry-speed-clear'({ element }) {
    const roomId = element?.dataset?.roomId || ui.roomId;
    const pending = roomId ? ui.speedPendingSync?.[roomId] : null;
    if (!roomId || !pending?.payload) return;
    await performClearSpeed(roomId, pending.payload);
  },
  async 'speed-advice-action'({ element }) {
    const roomId = element?.dataset?.roomId || ui.roomId;
    const adviceId = element?.dataset?.adviceId;
    const action = element?.dataset?.adviceAction;
    if (!roomId || !adviceId || !action || ui.speedBusy) return;
    const rawRev = element?.dataset?.revision;
    const revNum = rawRev !== undefined && rawRev !== '' && Number.isFinite(Number(rawRev)) ? Number(rawRev) : null;
    ui.speedBusy = true;
    render();
    try {
      const res = await api(`${roomPath(roomId)}/speed/advice/${encodeURIComponent(adviceId)}/action`, 'POST', {
        action,
        ...(revNum != null ? { expected_revision: revNum } : {}),
      });
      if (res?.room_speed) syncRoomSpeedSummary(roomId, res.room_speed);
      if (action === 'turn_off') {
        if (!res?.room_speed?.active && ui.menu === 'speed') ui.menu = null;
        toast(res?.notice || (res?.in_flight ? '后续加速已关闭，进行中的请求仍可能按原档计费。' : '已关闭加速'));
      } else if (action === 'keep_on') {
        toast('已保持开启');
      }
      render();
      renderTopbar();
      scheduleRefresh(200);
    } catch (error) {
      toast(error?.message || '操作失败', true);
    } finally {
      ui.speedBusy = false;
      render();
    }
  },
};
