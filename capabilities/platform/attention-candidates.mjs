import { isDreamTension } from './attention-signals.mjs';

export function collectIdleCandidates(scheduler, nowMs) {
  const openQuestions = scheduler.cognitionStore.listOpenQuestions({ status: ['open', 'waiting'] });
  const cognitiveTensions = (scheduler.platform.field?.listTensions?.({
    actor: { kind: 'user', id: 'user' },
    platform: scheduler.platform,
    tension_type: 'cognitive',
    nowMs,
  }) || []).filter(t => {
    if (isDreamTension(t)) return false;
    const hasNewEv = (t.evidence_version || 1) > (t.processed_evidence_version || 0);
    const hasReactivation = Array.isArray(t.pending_reactivation_signals) && t.pending_reactivation_signals.length > 0;
    const nextMs = t.next_check_at ? Date.parse(t.next_check_at) : 0;
    const due = Number.isFinite(nextMs) && nextMs > 0 && nextMs <= nowMs;
    return hasNewEv || hasReactivation || due;
  });

  const candidates = [
    ...openQuestions.map(q => ({
      id: q.id,
      kind: 'open_question',
      source_sig: `oq:${q.id}:v${q.evidence_version || 1}`,
      room_id: q.room_id,
      evidence_version: q.evidence_version || 1,
      processed_evidence_version: q.evidence_version_processed || 0,
      next_check_at: q.next_check_at,
      pending_reactivation_signals: q.pending_reactivation_signals || [],
      rework_count: q.rework_count || 0,
      explicit_correction: Boolean(q.explicit_correction),
      is_actionable_blocked: false,
      new_tag_links: (q.capability_tags || []).length,
      has_new_evidence_combo: (q.related_case_ids || []).length >= 2,
      record: q,
    })),
    ...cognitiveTensions.map(t => ({
      id: t.id,
      kind: 'cognitive_tension',
      source_sig: `af:${t.id}:v${t.evidence_version || 1}`,
      room_id: t.room_id,
      evidence_version: t.evidence_version || 1,
      processed_evidence_version: t.processed_evidence_version || 0,
      next_check_at: t.next_check_at || t.check_state?.next_check_at,
      pending_reactivation_signals: t.pending_reactivation_signals || [],
      rework_count: Number(t.meta?.rework_count) || 0,
      explicit_correction: Boolean(t.meta?.explicit_correction),
      is_actionable_blocked: Boolean(t.task_id),
      blocked_hours: t.last_progress_at ? (nowMs - Date.parse(t.last_progress_at)) / 3_600_000 : 0,
      new_tag_links: Array.isArray(t.meta?.capability_tags) ? t.meta.capability_tags.length : 0,
      has_new_evidence_combo: (t.evidence_refs || []).length >= 2,
      record: t,
    })),
  ];
  return candidates;
}

export function dispatchIdleBatch({ scheduler, batch, nowMs, l4ShadowMode }) {
  let dispatched = 0;
  for (const cand of batch) {
    if (!scheduler.checkDailyAutonomousBudget(nowMs).allowed) break;
    if (scheduler.platform.runtime?.reflection?.enqueue) {
      const res = scheduler.platform.runtime.reflection.enqueue({
        problemId: cand.id,
        kind: cand.kind,
        roomId: cand.room_id || null,
        record: cand.record,
        structuralScore: cand.structural_score,
        structuralFacts: cand.structural_facts,
        shadow: l4ShadowMode,
      });
      if (res?.queued || res === true) {
        dispatched++;
      }
    }
  }
  return dispatched;
}
