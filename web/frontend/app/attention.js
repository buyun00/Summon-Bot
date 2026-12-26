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
function renderFieldStats(stats, cogSummary, budgetLedger, l4Shadow) {
  const today = budgetLedger?.today || {};
  const totalTokens = (Number(today.measured_tokens) || 0) + (Number(today.estimated_tokens) || 0);
  const totalCost = (Number(today.measured_cost_usd) || 0) + (Number(today.estimated_cost_usd) || 0);
  const reservedCost = Number(budgetLedger?.reserved_cost_usd) || 0;
  const activeRes = Number(budgetLedger?.active_autonomous_reservations) || 0;
  return `<section class="field-stats-card" aria-label="后台运行统计">
    <div class="field-stats-row">
      <span class="field-stat-chip">近 1 小时轻瞄：<strong>${Number(stats.glances_last_hour) || 0}</strong> 次</span>
      <span class="field-stat-chip">后台私有处理：<strong>${Number(stats.private_mains_last_hour) || 0}</strong> 次</span>
      <span class="field-stat-chip ${stats.tripped ? 'is-tripped' : ''}">熔断保护：<strong>${stats.tripped ? '冷却中' : '正常'}</strong></span>
      <span class="field-stat-chip">外部事件：<strong>${Number(cogSummary.external_event_tensions) || 0}</strong></span>
      <span class="field-stat-chip">任务跟进：<strong>${Number(cogSummary.followup_tensions) || 0}</strong></span>
      <span class="field-stat-chip">自主发现：<strong>${Number(cogSummary.autonomous_discoveries) || 0}</strong></span>
      <span class="field-stat-chip">影子决策：<strong>${Number(cogSummary.shadow_decisions) || 0}</strong></span>
      <span class="field-stat-chip">待办动作：<strong>${Number(cogSummary.pending_actions) || 0}</strong></span>
      <span class="field-stat-chip">活跃实验：<strong>${Number(cogSummary.active_experiments) || 0}</strong></span>
    </div>
    <div class="field-stats-row" style="margin-top:6px">
      <span class="field-stat-chip">今日自主调用：<strong>${Number(today.calls) || 0}</strong> 次</span>
      <span class="field-stat-chip">今日消耗：<strong>${totalTokens.toLocaleString()}</strong> tok${totalCost > 0 ? ` · $${totalCost.toFixed(4)}` : ''}</span>
      <span class="field-stat-chip">在途预留：<strong>${activeRes}</strong> 项${reservedCost > 0 ? ` · $${reservedCost.toFixed(4)}` : ''}</span>
      <span class="field-stat-chip">经验案例：<strong>${Number(cogSummary.work_cases) || 0}</strong> · 待澄清：<strong>${Number(cogSummary.open_questions) || 0}</strong> · 已校正：<strong>${Number(cogSummary.calibrated_decisions) || 0}</strong></span>
    </div>
    <div class="field-stats-row" style="margin-top:8px;justify-content:space-between;align-items:center">
      <span class="subtle" style="font-size:12px">L4 影子评估模式：${l4Shadow ? '已开启（严格只读，仅记录模型发现与实际开销，不消费正式待办、不修改项目、不发言）' : '已关闭（正式按发现价值与有效授权推进）'}</span>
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
        const checkNote = (item.next_check_at || item.check_state?.next_check_at)
          ? `下次复查 ${formatTime(item.next_check_at || item.check_state.next_check_at, true)}`
          : '';
        const waitInfo = item.wait_reason
          ? `等待条件：${item.wait_reason}${Array.isArray(item.reactivation_conditions) && item.reactivation_conditions.length ? `（${item.reactivation_conditions.join('；')}）` : ''}`
          : '';
        const pendingSigCount = Array.isArray(item.pending_reactivation_signals) ? item.pending_reactivation_signals.length : 0;
        return `<article class="field-card">
          <div class="field-card-top">
            <div class="field-card-badges">
              <span class="field-domain-pill ${meta.cls}">${esc(meta.label)}</span>
              ${typeTag ? `<span class="field-subject-tag">${esc(typeTag)}</span>` : ''}
              ${item.subject ? `<span class="field-subject-tag">${esc(item.subject)}</span>` : ''}
              ${pendingSigCount ? `<span class="field-subject-tag">待复核新条件 ${pendingSigCount}</span>` : ''}
            </div>
            <button type="button" class="secondary-button small-button" data-action="dismiss-field-tension" data-id="${esc(item.id)}" data-revision="${esc(item.revision ?? 1)}">不再盯</button>
          </div>
          <div class="field-card-summary">${esc(item.summary || '')}</div>
          ${waitInfo ? `<div class="subtle" style="font-size:12px;margin-top:4px">${esc(waitInfo)}</div>` : ''}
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
  const mandateStatusLabel = status => ({ draft: '待确认', active: '生效中', paused: '已暂停', revoked: '已撤销', expired: '已过期', superseded: '已替代' }[status] || status || '未知');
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
        const summaryText = item.summary || item.goal_summary || item.scope_summary || '';
        const expiryIso = item.valid_until || item.expires_at || null;
        const maxCost = Number(item.resources?.max_cost_usd ?? 0);
        const freqParts = [
          item.frequency_limit && item.frequency_limit.max_per_period
            ? `每 ${item.frequency_limit.period_hours || 168}h 最多 ${item.frequency_limit.max_per_period} 次`
            : '不限频',
          item.duration_limit_minutes ? `单次≤${item.duration_limit_minutes}m` : '不限时',
        ];
        const freqText = freqParts.join(' · ');
        const costText = maxCost > 0
          ? `预算上限 $${maxCost.toFixed(2)}（已用 $${Number(ledger.total_cost_usd || 0).toFixed(4)}）`
          : '禁止额外付费';
        const allowedText = Array.isArray(item.allowed_actions) && item.allowed_actions.length
          ? `允许：${item.allowed_actions.join('、')}`
          : '';
        const forbiddenText = Array.isArray(item.forbidden_actions) && item.forbidden_actions.length
          ? `禁止：${item.forbidden_actions.join('、')}`
          : '';
        const termsLine = [
          allowedText,
          forbiddenText,
          item.scope?.experiment_only !== false ? '仅限隔离实验目录' : '允许授权工作区',
          item.delivery_target ? `交付至：${item.delivery_target}` : '',
        ].filter(Boolean).join(' · ');
        return `<article class="field-card">
          <div class="field-card-top">
            <div class="field-card-title">${esc(item.title || item.id)}</div>
            <span class="field-domain-pill">${esc(statusText)} · v${esc(item.version ?? 1)}</span>
          </div>
          ${summaryText ? `<div class="field-card-summary">${esc(summaryText)}</div>` : ''}
          ${termsLine ? `<div class="subtle" style="font-size:12px;margin-top:4px">${esc(termsLine)}</div>` : ''}
          ${item.revocation_rule ? `<div class="subtle" style="font-size:12px;margin-top:2px">撤销：${esc(item.revocation_rule)}</div>` : ''}
          <div class="field-card-meta">
            ${room ? `<button type="button" class="text-button" data-action="jump-field-room" data-room="${esc(room.id)}">群：${esc(room.name)}</button>` : '<span>跨群委托</span>'}
            <span>已执行 ${Number(ledger.total_runs) || 0} 次 · ${Number(ledger.total_minutes) || 0} 分钟</span>
            ${freqText ? `<span>${esc(freqText)}</span>` : ''}
            <span>${esc(costText)}</span>
            ${expiryIso ? `<span>到期 ${esc(formatTime(expiryIso, true))}</span>` : '<span>长期有效</span>'}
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

function renderFollowUpActions(actions) {
  if (!actions.length) return '';
  const kindLabel = k => ({
    investigate: '继续调查',
    handoff_main: '移交主对话',
    autonomous_experiment: '受托实验',
    reflect_escalate: '待深度反思',
  }[k] || k || '动作');
  const statusLabel = s => ({
    pending: '待执行',
    claimed: '已认领',
    running: '执行中',
    waiting_receipt: '等待回执',
    failed_retryable: '待重试',
  }[s] || s || '');
  return `<section class="field-section">
    <div class="field-section-head">
      <h3>可恢复后续动作 · Follow-Up Actions（${actions.length}）</h3>
      <span class="subtle" style="font-size:12px">已持久化的调查、移交与实验待办</span>
    </div>
    <div class="field-list">
      ${actions.map(a => `<article class="field-card">
        <div class="field-card-top">
          <div class="field-card-badges">
            <span class="field-domain-pill is-reflect">${esc(kindLabel(a.action_kind))}</span>
            <span class="field-subject-tag">${esc(statusLabel(a.status))}</span>
            ${a.mandate_id ? `<span class="field-subject-tag">委托 ${esc(a.mandate_id)}</span>` : ''}
          </div>
          <button type="button" class="secondary-button small-button" data-action="cancel-field-action" data-id="${esc(a.id)}">取消</button>
        </div>
        <div class="field-card-summary">${esc(a.summary || a.payload?.summary || a.payload?.objective || a.payload?.question_to_verify || a.target_id || a.id)}</div>
        <div class="field-card-meta">
          ${a.decision_id ? `<span>决策 ${esc(String(a.decision_id).slice(0, 12))}</span>` : ''}
          ${a.retry_reason ? `<span>状态说明：${esc(a.retry_reason)}</span>` : ''}
          ${a.next_run_at ? `<span>下次尝试 ${esc(formatTime(a.next_run_at, true))}</span>` : ''}
        </div>
      </article>`).join('')}
    </div>
  </section>`;
}

function renderExperiments(experiments) {
  if (!experiments.length) return '';
  return `<section class="field-section">
    <div class="field-section-head">
      <h3>L5 受托实验 · Experiments（${experiments.length}）</h3>
      <span class="subtle" style="font-size:12px">在隔离工作区执行并带独立评价记录</span>
    </div>
    <div class="field-list">
      ${experiments.map(exp => `<article class="field-card">
        <div class="field-card-top">
          <div class="field-card-title">${esc(exp.title || exp.experiment_id)}</div>
          <span class="field-domain-pill">${esc(exp.status)}${exp.evaluation_verdict ? ` · ${esc(exp.evaluation_verdict)}` : ''}</span>
        </div>
        ${exp.objective ? `<div class="field-card-summary">${esc(exp.objective)}</div>` : ''}
        ${exp.observed_result ? `<div class="subtle" style="font-size:12px;margin-top:4px">实测结果：${esc(exp.observed_result)}</div>` : ''}
        <div class="field-card-meta">
          <span>引擎：${esc(exp.engine_id || '')}</span>
          <span>委托：${esc(exp.mandate_id || '')}</span>
          ${exp.elapsed_minutes != null ? `<span>耗时 ${esc(exp.elapsed_minutes)} 分钟</span>` : ''}
          ${exp.teardown_reason ? `<span>结束原因：${esc(exp.teardown_reason)}</span>` : ''}
        </div>
      </article>`).join('')}
    </div>
  </section>`;
}

function renderSubscriptions(subscriptions) {
  if (!subscriptions.length) return '';
  return `<section class="field-section">
    <div class="field-section-head">
      <h3>外部来源订阅 · Subscriptions（${subscriptions.length}）</h3>
      <span class="subtle" style="font-size:12px">零 Token 差量监测，变动时自动唤醒关联问题</span>
    </div>
    <div class="field-list">
      ${subscriptions.map(sub => `<article class="field-card">
        <div class="field-card-top">
          <div class="field-card-title">${esc(sub.source_id)}</div>
          <span class="field-domain-pill ${sub.enabled === false ? '' : 'is-capability'}">${sub.enabled === false ? '已停用' : esc(sub.source_type)}</span>
        </div>
        ${sub.description ? `<div class="field-card-summary">${esc(sub.description)}</div>` : ''}
        <div class="field-card-meta">
          <span>追踪对象 ${Object.keys(sub.item_versions || {}).length} 项</span>
          <span>周期 ${Number(sub.interval_minutes) || 60} 分钟</span>
          ${sub.last_success_at ? `<span>上次成功 ${esc(formatTime(sub.last_success_at, true))}</span>` : '<span>待建立基线</span>'}
          ${sub.last_error ? `<span>错误：${esc(sub.last_error)}</span>` : ''}
        </div>
      </article>`).join('')}
    </div>
  </section>`;
}

function renderRecentDecisions(decisions) {
  if (!decisions.length) return '';
  return `<section class="field-section">
    <div class="field-section-head">
      <h3>近期认知决策与校正（${decisions.length}）</h3>
      <span class="subtle" style="font-size:12px">保留原始依据、停止原因、预测与后续独立证据</span>
    </div>
    <div class="field-list">
      ${decisions.slice(0, 12).map(d => {
        const outcomes = Array.isArray(d.outcomes) ? d.outcomes : [];
        const facts = Array.isArray(d.behavioral_facts) ? d.behavioral_facts : [];
        const chosen = Array.isArray(d.chosen_actions) && d.chosen_actions.length
          ? d.chosen_actions.map(a => a.kind || a).join('、')
          : (d.decision_type || 'reflection');
        return `<article class="field-card">
          <div class="field-card-top">
            <div class="field-card-badges">
              <span class="field-domain-pill ${d.shadow ? 'is-reflect' : ''}">${d.shadow ? '影子' : '正式'} · ${esc(d.decision_type || 'reflection')}</span>
              <span class="field-subject-tag">${esc(chosen)}</span>
              ${outcomes.length ? `<span class="field-subject-tag">校正 ${outcomes.length}</span>` : ''}
              ${facts.length ? `<span class="field-subject-tag">行为记录 ${facts.length}</span>` : ''}
            </div>
            ${d.created_at ? `<span class="subtle" style="font-size:11px">${esc(formatTime(d.created_at, true))}</span>` : ''}
          </div>
          <div class="field-card-summary">${esc(d.rationale || d.abandon_reason || d.ai_introduced_choice || '')}</div>
          ${(d.prediction?.expected_observable || d.prediction?.expected_observation) ? `<div class="subtle" style="font-size:12px;margin-top:4px">原预测：${esc(d.prediction.expected_observable || d.prediction.expected_observation)}</div>` : ''}
        </article>`;
      }).join('')}
    </div>
  </section>`;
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
  const followUpActions = Array.isArray(ov?.follow_up_actions) ? ov.follow_up_actions : [];
  const experiments = Array.isArray(ov?.active_experiments) ? ov.active_experiments : [];
  const subscriptions = Array.isArray(ov?.subscriptions) ? ov.subscriptions : [];
  const recentDecisions = Array.isArray(ov?.recent_decisions) ? ov.recent_decisions : [];
  const pulse = Array.isArray(ov?.recent_pulse) ? ov.recent_pulse : [];
  const stats = ov?.wake_stats || { glances_last_hour: 0, private_mains_last_hour: 0, tripped: false };
  const cogSummary = ov?.cognition_summary || {};
  const budgetLedger = ov?.budget_ledger || null;
  const proactive = ov?.proactive_settings || state.proactiveSettings || {};
  const l4Shadow = Boolean(proactive.l4_shadow_enabled);
  return renderFieldStats(stats, cogSummary, budgetLedger, l4Shadow)
    + renderExperiments(experiments)
    + renderFollowUpActions(followUpActions)
    + renderMandates(mandates)
    + renderTensions(tensions)
    + renderFieldIdeas(ideas)
    + renderSubscriptions(subscriptions)
    + renderRecentDecisions(recentDecisions)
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
