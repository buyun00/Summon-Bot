import { api, refreshOpenSettingsBody, render, renderTopbar, toast } from './commands.js';
import { $, esc, formatTime, icon } from './dom.js';
import { nameOf } from './identity.js';
import { showModal } from './modals.js';
import { isSummonHubRoom, roomById, state, ui } from './state.js';

const FIELD_DOMAIN_META = {
  'external.watch': { label: '外部追踪', cls: 'is-external' },
  capability: { label: '能力与引擎', cls: 'is-capability' },
  'team.reflect': { label: '团队复盘', cls: 'is-reflect' },
  'personal.rhythm': { label: '个人节奏', cls: 'is-personal' },
  'host.onboarding': { label: '初始配置', cls: 'is-onboarding' },
  'room.work': { label: '群内协作', cls: '' },
};
function formatRemainingExpiry(iso) {
  if (!iso) return '';
  const ms = Date.parse(iso) - Date.now();
  if (!Number.isFinite(ms)) return '';
  if (ms <= 0) return '即将到期';
  const hrs = Math.round(ms / 3_600_000);
  if (hrs >= 24) return `约 ${Math.round(hrs / 24)} 天后消散`;
  if (hrs >= 1) return `约 ${hrs} 小时后消散`;
  return `约 ${Math.max(1, Math.round(ms / 60_000))} 分钟后消散`;
}
function renderFieldStats(stats, cogSummary, l4Shadow) {
  return `<section class="field-stats-card" aria-label="后台运行统计">
    <div class="field-stats-row">
      <span class="field-stat-chip">近 1 小时轻瞄：<strong>${Number(stats.glances_last_hour) || 0}</strong> 次</span>
      <span class="field-stat-chip">后台私有处理：<strong>${Number(stats.private_mains_last_hour) || 0}</strong> 次</span>
      <span class="field-stat-chip ${stats.tripped ? 'is-tripped' : ''}">熔断保护：<strong>${stats.tripped ? '冷却中' : '正常'}</strong></span>
      <span class="field-stat-chip">经验案例：<strong>${Number(cogSummary.work_cases) || 0}</strong></span>
      <span class="field-stat-chip">待澄清：<strong>${Number(cogSummary.open_questions) || 0}</strong></span>
      <span class="field-stat-chip">影子决策：<strong>${Number(cogSummary.shadow_decisions) || 0}</strong></span>
    </div>
    <div class="field-stats-row" style="margin-top:8px;justify-content:space-between;align-items:center">
      <span class="subtle" style="font-size:12px">L4 影子评估模式：${l4Shadow ? '已开启（仅记录预判，不触发自主反思）' : '已关闭（正常按效用触发）'}</span>
      <button type="button" class="secondary-button small-button" data-action="toggle-l4-shadow" data-enabled="${l4Shadow ? '0' : '1'}">${l4Shadow ? '切回正式触发' : '开启影子评估'}</button>
    </div>
  </section>`;
}

function renderTensions(tensions) {
  const tensionTypeLabel = type => ({ cognitive: '认知', action: '动作', interaction: '交互' }[type] || '');
  return `<section class="field-section">
    <div class="field-section-head">
      <h3>后台注意场 · Tensions（${tensions.length}）</h3>
      <span class="subtle" style="font-size:12px">Bot 内部协作线索，到期自动消散</span>
    </div>
    <div class="field-list">
      ${tensions.length ? tensions.map(item => {
        const meta = FIELD_DOMAIN_META[item.domain] || { label: item.domain || '事项', cls: '' };
        const typeTag = tensionTypeLabel(item.tension_type);
        const room = item.room_id ? roomById(item.room_id) : null;
        const ownerName = item.delivery_owner ? nameOf(item.delivery_owner) : (item.owner_hint ? `待认领 · 建议 ${nameOf(item.owner_hint)}` : '待对口伙伴认领');
        const stepCount = Array.isArray(item.contributions) ? item.contributions.length : 0;
        const expiryText = formatRemainingExpiry(item.expires_at);
        const checkNote = item.needs_external_check && item.check_state?.next_check_at
          ? `下次外部核查 ${formatTime(item.check_state.next_check_at, true)}`
          : '';
        return `<article class="field-card">
          <div class="field-card-top">
            <div class="field-card-badges">
              <span class="field-domain-pill ${meta.cls}">${esc(meta.label)}</span>
              ${typeTag ? `<span class="field-subject-tag">${esc(typeTag)}</span>` : ''}
              ${item.subject ? `<span class="field-subject-tag">${esc(item.subject)}</span>` : ''}
            </div>
            <button type="button" class="secondary-button small-button" data-action="dismiss-field-tension" data-id="${esc(item.id)}" data-revision="${esc(item.revision ?? 1)}">不再盯</button>
          </div>
          <div class="field-card-summary">${esc(item.summary || '')}</div>
          <div class="field-card-meta">
            <span>主责：${esc(ownerName)}</span>
            ${stepCount ? `<span>已协同 ${stepCount} 步</span>` : ''}
            ${room ? `<button type="button" class="text-button" data-action="jump-field-room" data-room="${esc(room.id)}">群：${esc(room.name)}</button>` : ''}
            ${checkNote ? `<span>${esc(checkNote)}</span>` : ''}
            ${expiryText ? `<span>${esc(expiryText)}</span>` : ''}
          </div>
        </article>`;
      }).join('') : '<div class="field-empty">当前没有活跃的后台注意场线索。</div>'}
    </div>
  </section>`;
}

function renderMandates(mandates) {
  const mandateStatusLabel = status => ({ draft: '待确认', active: '生效中', paused: '已暂停', revoked: '已撤销', expired: '已过期' }[status] || status || '未知');
  return `<section class="field-section">
    <div class="field-section-head">
      <h3>常驻自主授权 · Mandates（${mandates.length}）</h3>
      <span class="subtle" style="font-size:12px">带边界、预算与隔离约束的自主执行授权</span>
    </div>
    <div class="field-list">
      ${mandates.length ? mandates.map(item => {
        const room = item.room_id ? roomById(item.room_id) : null;
        const ledger = item.usage_ledger || {};
        const statusText = mandateStatusLabel(item.status);
        const canConfirm = item.status === 'draft';
        const canPause = item.status === 'active';
        const canResume = item.status === 'paused';
        const canRevoke = item.status === 'draft' || item.status === 'active' || item.status === 'paused';
        return `<article class="field-card">
          <div class="field-card-top">
            <div class="field-card-title">${esc(item.title || item.id)}</div>
            <span class="field-domain-pill">${esc(statusText)} · v${esc(item.version ?? 1)}</span>
          </div>
          ${item.goal_summary || item.scope_summary ? `<div class="field-card-summary">${esc(item.goal_summary || item.scope_summary)}</div>` : ''}
          <div class="field-card-meta">
            ${room ? `<button type="button" class="text-button" data-action="jump-field-room" data-room="${esc(room.id)}">群：${esc(room.name)}</button>` : '<span>跨群委托</span>'}
            <span>已执行 ${Number(ledger.total_runs) || 0} 次 · ${Number(ledger.total_minutes) || 0} 分钟</span>
            ${item.expires_at ? `<span>到期 ${esc(formatTime(item.expires_at, true))}</span>` : ''}
          </div>
          <div class="field-card-actions">
            ${canConfirm ? `<button type="button" class="primary-button small-button" data-action="mandate-action" data-id="${esc(item.id)}" data-version="${esc(item.version ?? 1)}" data-mandate-action="confirm">确认授权</button>` : ''}
            ${canPause ? `<button type="button" class="secondary-button small-button" data-action="mandate-action" data-id="${esc(item.id)}" data-version="${esc(item.version ?? 1)}" data-mandate-action="pause">暂停</button>` : ''}
            ${canResume ? `<button type="button" class="primary-button small-button" data-action="mandate-action" data-id="${esc(item.id)}" data-version="${esc(item.version ?? 1)}" data-mandate-action="resume">恢复</button>` : ''}
            ${canRevoke ? `<button type="button" class="text-button" data-action="mandate-action" data-id="${esc(item.id)}" data-version="${esc(item.version ?? 1)}" data-mandate-action="revoke">撤销</button>` : ''}
          </div>
        </article>`;
      }).join('') : '<div class="field-empty">暂无常驻自主授权，所有自主执行均需明确授权并受边界约束。</div>'}
    </div>
  </section>`;
}

function renderFieldIdeas(ideas) {
  return ideas.length ? `<section class="field-section">
    <div class="field-section-head">
      <h3>未决建议记录（${ideas.length}）</h3>
      <span class="subtle" style="font-size:12px">新建议会直接以卡片形式进入 Summon 主群</span>
    </div>
    <div class="field-list">
      ${ideas.map(item => {
        const room = item.room_id ? roomById(item.room_id) : null;
        const srcBot = item.source_bot_id ? nameOf(item.source_bot_id) : '平台';
        return `<article class="field-card">
          <div class="field-card-top">
            <div class="field-card-title">${esc(item.title || '协作建议')}</div>
            <span class="field-domain-pill is-reflect">${esc(srcBot)}</span>
          </div>
          <div class="field-card-summary">${esc(item.summary || '')}</div>
          <div class="field-card-meta">
            ${room ? `<button type="button" class="text-button" data-action="jump-field-room" data-room="${esc(room.id)}">关联群：${esc(room.name)}</button>` : '<span>跨群建议</span>'}
            ${item.updated_at ? `<span>${esc(formatTime(item.updated_at, true))}</span>` : ''}
          </div>
          <div class="field-card-actions">
            <button type="button" class="text-button" data-action="field-idea-action" data-id="${esc(item.id)}" data-idea-action="dismiss">忽略</button>
            <button type="button" class="secondary-button small-button" data-action="field-idea-action" data-id="${esc(item.id)}" data-idea-action="snooze">稍后 (24h)</button>
            <button type="button" class="primary-button small-button" data-action="field-idea-action" data-id="${esc(item.id)}" data-idea-action="adopt">采纳</button>
          </div>
        </article>`;
      }).join('')}
    </div>
  </section>` : '';
}

function renderPulse(pulse) {
  return pulse.length ? `<section class="field-section">
    <div class="field-section-head">
      <h3>脱敏跨群状态信号</h3>
      <span class="subtle" style="font-size:12px">24h 自动清除</span>
    </div>
    <div class="field-pulse-tags">${pulse.map(p => `<span class="field-pulse-chip" title="${esc(p.tag)}">${esc(p.summary || p.tag)}</span>`).join('')}</div>
  </section>` : '';
}

function renderFieldPanelBody() {
  const ov = state.fieldOverview;
  if (!ov && ui.fieldModalLoading) {
    return '<div class="field-empty">正在读取后台运行诊断…</div>';
  }
  const tensions = Array.isArray(ov?.tensions) ? ov.tensions : [];
  const ideas = Array.isArray(ov?.ideas) ? ov.ideas : [];
  const mandates = Array.isArray(ov?.mandates) ? ov.mandates : (Array.isArray(state.mandates) ? state.mandates : []);
  const pulse = Array.isArray(ov?.recent_pulse) ? ov.recent_pulse : [];
  const stats = ov?.wake_stats || { glances_last_hour: 0, private_mains_last_hour: 0, tripped: false };
  const cogSummary = ov?.cognition_summary || {};
  const proactive = ov?.proactive_settings || state.proactiveSettings || {};
  const l4Shadow = Boolean(proactive.l4_shadow_enabled);
  return renderFieldStats(stats, cogSummary, l4Shadow)
    + renderTensions(tensions)
    + renderMandates(mandates)
    + renderFieldIdeas(ideas)
    + renderPulse(pulse);
}
function renderFieldPanelShell() {
  return `<div class="field-modal-header">
    <div class="field-modal-title">
      <h2><span>后台运行诊断</span></h2>
      <small>内部注意场、自主轻瞄统计与未决建议记录（日常建议已并入 Summon 主群）</small>
    </div>
    <div class="field-modal-head-actions">
      <button type="button" class="icon-button" data-action="refresh-field-panel" title="刷新" aria-label="刷新">${icon('refresh', 17)}</button>
      <button type="button" class="icon-button" data-action="close-modal" aria-label="关闭">${icon('close', 19)}</button>
    </div>
  </div>
  <div class="field-modal-body">${renderFieldPanelBody()}</div>`;
}
function refreshOpenFieldPanel() {
  const modal = $('#modal');
  if (!modal?.open || !modal.classList.contains('field-modal')) return;
  const body = $('.field-modal-body', modal);
  if (!body) return;
  const oldTop = body.scrollTop;
  body.innerHTML = renderFieldPanelBody();
  body.scrollTop = oldTop;
}
export async function loadFieldOverview({ silent = false } = {}) {
  if (!ui.protocolReady) return;
  ui.fieldModalLoading = true;
  if (!silent) refreshOpenFieldPanel();
  try {
    const overview = await api('/api/field/overview');
    state.fieldOverview = overview;
    if (overview?.proactive_settings) state.proactiveSettings = overview.proactive_settings;
    state.fieldSummary = {
      active_tensions: Array.isArray(overview?.tensions) ? overview.tensions.length : 0,
      open_ideas: Array.isArray(overview?.ideas) ? overview.ideas.length : 0,
    };
  } catch (error) {
    if (!silent) toast(error.message || '读取运行诊断失败', true);
  } finally {
    ui.fieldModalLoading = false;
    refreshOpenFieldPanel();
  }
}

export function openFieldPanel() {
  const modal = $('#modal');
  ui.menu = null;
  ui.returnToSettingsTab = modal?.open && modal.classList.contains('settings-modal') ? ui.settingsTab : null;
  renderTopbar();
  modal.classList.remove('create-bot-modal', 'settings-modal');
  modal.classList.add('field-modal');
  $('#modal-content').innerHTML = renderFieldPanelShell();
  if (!modal.open) showModal(modal);
  void loadFieldOverview();
}
export async function saveProactiveSettingsPatch(patch) {
  try {
    const saved = await api('/api/proactive-settings', 'PUT', patch);
    state.proactiveSettings = saved;
    if (state.fieldOverview) state.fieldOverview.proactive_settings = saved;
    if (ui.summonDetail) ui.summonDetail.proactive_settings = saved;
    refreshOpenFieldPanel();
    refreshOpenSettingsBody();
    if (ui.detailOpen && isSummonHubRoom(ui.roomId)) render();
    toast('勿扰与主动设置已更新');
  } catch (error) {
    toast(error.message || '更新设置失败', true);
    refreshOpenFieldPanel();
    refreshOpenSettingsBody();
  }
}
