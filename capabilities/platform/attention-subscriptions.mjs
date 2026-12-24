import { normalizeTagSet, isDreamTension } from './attention-signals.mjs';

export function propagateSignalToDormantItems(scheduler, signal = {}, nowMs = Date.now()) {
  if (!signal || typeof signal !== 'object') return { reactivated_questions: 0, reactivated_tensions: 0 };
  const nowIso = signal.observed_at || new Date(nowMs).toISOString();
  const signalRoomId = signal.room_id || null;
  const signalSourceId = String(signal.source_id || '').trim();
  const signalSourceType = String(signal.source_type || '').trim();
  const signalTags = normalizeTagSet([
    ...(Array.isArray(signal.capability_tags) ? signal.capability_tags : []),
    signalSourceId,
    signalSourceType,
    signal.item_id,
  ]);
  if (!signalTags.size && !signalSourceId) return { reactivated_questions: 0, reactivated_tensions: 0 };

  const signalEntry = {
    source_id: signalSourceId || signalSourceType || 'signal',
    source_type: signalSourceType || signal.signal_type || 'external_event',
    version: signal.version != null ? String(signal.version) : nowIso,
    verification_stage: signal.verification_stage || null,
    summary: String(signal.summary || '').trim(),
    observed_at: nowIso,
  };

  const matchesStructured = (sources, tags, extraMetaTags = []) => {
    const targetSources = normalizeTagSet(sources);
    if (signalSourceId && targetSources.has(signalSourceId.toLowerCase())) return true;
    if (signalSourceType && targetSources.has(signalSourceType.toLowerCase())) return true;
    if (signal.item_id && targetSources.has(String(signal.item_id).toLowerCase())) return true;
    const targetTags = normalizeTagSet([...(Array.isArray(tags) ? tags : []), ...extraMetaTags]);
    for (const t of targetTags) {
      if (signalTags.has(t)) return true;
    }
    return false;
  };

  const reactivatedQuestions = reactivateQuestions({ scheduler, signalRoomId, matchesStructured, signalEntry, nowIso });

  let reactivatedTensions = 0;
  try {
    const allTensions = scheduler.platform.field?.listTensions?.({
      actor: { kind: 'user', id: 'user' },
      platform: scheduler.platform,
      includeClosed: true,
      nowMs,
    }) || [];
    for (const t of allTensions) {
      if (!t || ['dismissed', 'resolved'].includes(t.status)) continue;
      if (isDreamTension(t) || t.meta?.attention_surface === true) continue;
      if (signalRoomId && t.room_id && t.room_id !== signalRoomId) continue;
      const extraTags = [
        t.meta?.engine_id,
        t.meta?.subscription_source_id,
        t.meta?.source_type,
      ].filter(Boolean);
      const matched = matchesStructured(
        t.reactivation_sources || [],
        t.meta?.capability_tags || [],
        extraTags,
      );
      if (!matched) continue;
      const updated = scheduler.platform.field?.attachReactivationSignal?.(t.id, signalEntry, { nowMs });
      if (updated) reactivatedTensions++;
    }
  } catch {}

  return { reactivated_questions: reactivatedQuestions, reactivated_tensions: reactivatedTensions };
}

export function pollDueSubscriptions(scheduler, nowMs = Date.now(), { forceSourceTypes = null, baselineOnly = false } = {}) {
  const due = scheduler.cognitionStore.listDueSubscriptions(nowMs, { forceSourceTypes });
  if (!due.length) return { checked: 0, changed: 0 };
  let changedTotal = 0;
  let checkedCount = 0;

  for (const sub of due) {
    if (baselineOnly && sub.baseline_established) continue;
    checkedCount++;
    try {
      if (sub.source_type === 'model_catalog') {
        const catalog = scheduler.platform.models?.catalog?.();
        const profileConns = scheduler.platform.capabilityProfile?.refreshConnections?.({ write: false })?.connections || {};
        const items = (catalog?.connections || []).map(c => {
          const prof = profileConns[c.id];
          const configured = scheduler.platform.models?.isConfigured?.(c) !== false;
          const hasVerifiedTool = Boolean(prof?.native_tools && Object.values(prof.native_tools).some(v => v?.status === 'supported'));
          const stage = !configured
            ? 'unconfigured'
            : (c.enabled === false ? 'disabled' : (hasVerifiedTool ? 'locally_verified' : 'host_connected'));
          return {
            id: c.id,
            version: `${c.model || ''}:${c.api || ''}:${c.enabled !== false ? '1' : '0'}:${stage}`,
            verification_stage: stage,
            name: c.name || c.id,
            model: c.model || null,
          };
        });
        const res = scheduler.cognitionStore.applySubscriptionPoll(sub.id, items, { nowMs });
        if (res.changed.length) {
          changedTotal += res.changed.length;
          scheduler._handleSubscriptionChanges(sub, res.changed, nowMs);
        }
      } else if (sub.source_type === 'account_availability') {
        const engines = scheduler.platform.engines?.list?.({ fresh: false }) || [];
        const engineProfiles = scheduler.platform.capabilityProfile?.read?.()?.engines || {};
        const items = engines.map(e => {
          const prof = engineProfiles[e.id] || null;
          const verified = Boolean(e.available && (prof?.verified_at || prof?.checked_at || (prof?.skills?.length > 0)));
          const stage = verified
            ? 'locally_verified'
            : (e.available ? 'host_connected' : (e.installed ? 'installed_unverified' : 'unavailable'));
          return {
            id: e.id,
            version: `${e.available ? 'ready' : 'unavailable'}:${stage}:${e.runtime_error || ''}`,
            verification_stage: stage,
            name: e.name || e.id,
            available: Boolean(e.available),
          };
        });
        const res = scheduler.cognitionStore.applySubscriptionPoll(sub.id, items, { nowMs });
        if (res.changed.length) {
          changedTotal += res.changed.length;
          scheduler._handleSubscriptionChanges(sub, res.changed, nowMs);
        }
      }
    } catch (error) {
      scheduler.cognitionStore.recordSubscriptionFailure(sub.id, error?.message || 'poll_error', { nowMs });
    }
  }
  return { checked: checkedCount, changed: changedTotal };
}

export function _handleSubscriptionChanges(scheduler, sub, changes, nowMs) {
  const nowIso = new Date(nowMs).toISOString();
  const originRoomId = sub.source_room_id ?? sub.room_id ?? null;
  const isGlobalNotify = sub.notify_scope === 'shared_signal' || sub.notify_scope === 'global' || !sub.room_id;
  const notifyTargetRoomId = isGlobalNotify ? null : (sub.room_id || null);
  for (const ch of changes) {
    const stage = ch.verification_stage || 'host_connected';
    const tags = [...new Set([
      sub.source_type,
      sub.source_id,
      ch.id,
      ...(Array.isArray(sub.watch_tags) ? sub.watch_tags : []),
      ...(ch.item?.model ? [ch.item.model] : []),
    ].filter(Boolean))];
    const summary = `订阅源 ${sub.source_id} 观测到 ${ch.id} 变化（${ch.change_kind || 'updated'}，阶段：${stage}）：${ch.prev_version || 'none'} -> ${ch.version}`;
    scheduler.cognitionStore.upsertClaim({
      claim_type: 'fact',
      subject: `${sub.source_type}:${ch.id}`,
      scope: originRoomId ? { kind: 'room', id: originRoomId } : { kind: 'global', id: null },
      proposition: summary,
      visibility: 'shared_signal',
      source_room_id: originRoomId,
      allowed_reuse: true,
      positive_evidence: [{ source_kind: 'external_event', source_id: `sub:${sub.id}:${ch.id}:${ch.version}`, observed_at: nowIso }],
      capability_tags: tags,
    });
    scheduler.platform.field?.postTension?.({
      domain: 'external.watch',
      tension_type: 'cognitive',
      subject: `sub:${sub.source_id}:${ch.id}`,
      summary: `外部订阅 ${sub.source_id} 检测到 ${ch.id} 变化（${ch.version}，核实阶段：${stage}），待模型核对是否与现有未解问题、历史案例或新机会相关。`,
      visibility: notifyTargetRoomId ? 'domain_private' : 'shared_signal',
      room_id: notifyTargetRoomId,
      evidence_refs: [{ kind: 'external_event', id: `sub:${sub.id}:${ch.id}:${ch.version}`, at: nowIso }],
      energy: 0.68,
      now_ms: nowMs,
      meta: {
        subscription_source_id: sub.source_id,
        source_type: sub.source_type,
        source_room_id: originRoomId,
        notify_scope: sub.notify_scope || (notifyTargetRoomId ? 'room' : 'global'),
        item_id: ch.id,
        verification_stage: stage,
        change_kind: ch.change_kind || 'updated',
        capability_tags: tags,
      },
    }, { kind: 'platform', id: 'platform' });
    scheduler.cognitionStore.noteDiscoverySignal?.({
      signal_type: 'subscription_change',
      source_id: sub.source_id,
      source_type: sub.source_type,
      item_id: ch.id,
      room_id: originRoomId,
      notify_room_id: notifyTargetRoomId,
      version: ch.version,
      verification_stage: stage,
      summary,
      capability_tags: tags,
      observed_at: nowIso,
    });
    scheduler.propagateSignalToDormantItems({
      signal_type: 'subscription_change',
      source_id: sub.source_id,
      source_type: sub.source_type,
      item_id: ch.id,
      room_id: notifyTargetRoomId,
      source_room_id: originRoomId,
      version: ch.version,
      verification_stage: stage,
      summary,
      capability_tags: tags,
      observed_at: nowIso,
    }, nowMs);
  }
}

function reactivateQuestions({ scheduler, signalRoomId, matchesStructured, signalEntry, nowIso }) {
  let reactivatedQuestions = 0;
  try {
    const questions = scheduler.cognitionStore.listOpenQuestions({ status: ['open', 'waiting'] });
    for (const q of questions) {
      if (signalRoomId && q.room_id && q.room_id !== signalRoomId) continue;
      if (!matchesStructured(q.reactivation_sources || [], q.capability_tags || [])) continue;
      const prev = Array.isArray(q.pending_reactivation_signals) ? q.pending_reactivation_signals : [];
      const sigKey = `${signalEntry.source_id}:${signalEntry.version}`;
      if (prev.some(s => `${s.source_id}:${s.version}` === sigKey)) continue;
      scheduler.cognitionStore.upsertOpenQuestion({
        id: q.id,
        decision_impact: q.decision_impact,
        pending_reactivation_signals: [...prev, signalEntry],
        next_check_at: nowIso,
        bump_evidence: true,
      });
      reactivatedQuestions++;
    }
  } catch {}
  return reactivatedQuestions;
}
