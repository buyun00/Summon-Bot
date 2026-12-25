import { randomUUID } from 'node:crypto';
import { tensionRecords } from './attention-values.mjs';

const SUBSTANTIVE_TASK_MIN_MS = 3 * 60_000;
const CONSOLIDATE_SILENCE_BUFFER_MS = 2 * 60_000;
const PROMOTE_SILENCE_BUFFER_MS = 3 * 60_000;
const DREAM_META_STORE = 'room-dream-meta';
export const PROMOTION_QUEUE_ID = 'global:promotion-queue';

function normalizePromotionCandidate(raw, { roomId = null, nowIso = new Date().toISOString() } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const summary = String(raw.summary || '').replace(/\s+/g, ' ').trim();
  const topic = String(raw.topic || '').trim().slice(0, 80);
  if (!summary && !topic) return null;
  const id = typeof raw.id === 'string' && raw.id.trim()
    ? raw.id.trim()
    : `cand_${randomUUID().slice(0, 12)}`;
  return {
    id,
    topic,
    category: ['host_experience', 'knowledge', 'policy_idea'].includes(raw.category) ? raw.category : 'host_experience',
    summary: summary || topic,
    rationale: String(raw.rationale || '').replace(/\s+/g, ' ').trim(),
    capability_tags: Array.isArray(raw.capability_tags)
      ? raw.capability_tags.map(t => String(t).trim()).filter(Boolean)
      : [],
    source_room_id: roomId || raw.source_room_id || null,
    observed_at: raw.observed_at || nowIso,
  };
}

// Atomically snapshot & claim all currently pending global promotion candidates (migrating any legacy tension.meta items).
export function claimPromotionCandidateBatch(store, tension = null) {
  if (!store) return { candidates: [], claimedIds: [] };
  return store.transaction(() => {
    const nowIso = new Date().toISOString();
    const queueRec = store.get(DREAM_META_STORE, PROMOTION_QUEUE_ID);
    const items = Array.isArray(queueRec?.items) ? [...queueRec.items] : [];
    const seenIds = new Set(items.map(i => i?.id).filter(Boolean));
    let dirty = false;

    const liveTension = tension?.id ? store.get(tensionRecords, tension.id) : null;
    const legacy = Array.isArray(liveTension?.meta?.promotion_candidates)
      ? liveTension.meta.promotion_candidates
      : (Array.isArray(tension?.meta?.promotion_candidates) ? tension.meta.promotion_candidates : []);
    if (legacy.length) {
      for (const raw of legacy) {
        const norm = normalizePromotionCandidate(raw, { nowIso });
        if (!norm || seenIds.has(norm.id)) continue;
        seenIds.add(norm.id);
        items.push(norm);
        dirty = true;
      }
      if (liveTension) {
        const { promotion_candidates: _migrated, ...restMeta } = liveTension.meta || {};
        store.save(tensionRecords, {
          id: liveTension.id,
          meta: restMeta,
          updated_at: nowIso,
        });
      }
    }

    if (dirty) {
      store.save(DREAM_META_STORE, {
        id: PROMOTION_QUEUE_ID,
        items,
        updated_at: nowIso,
      });
    }
    return {
      candidates: items,
      claimedIds: items.map(c => c.id),
    };
  });
}

// Atomically subtract ONLY the claimed candidate IDs after promote finishes — newly arrived candidates
// appended concurrently by sibling rooms' consolidate jobs stay intact, and zero 409 conflicts occur!
export function consumePromotionCandidateBatch(store, field, tensionId, claimedIds = [], resolution = '', actor = { kind: 'platform', id: 'platform' }) {
  if (!store) return { remainingCount: 0, resolved: true };
  const claimedSet = new Set(Array.isArray(claimedIds) ? claimedIds : []);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  let remainingCount = 0;
  let resolved = false;
  let resolvedInStore = false;

  const runTx = fn => (typeof store.transaction === 'function' ? store.transaction(fn) : fn());
  runTx(() => {
    const queueRec = store.get(DREAM_META_STORE, PROMOTION_QUEUE_ID);
    const prevItems = Array.isArray(queueRec?.items) ? queueRec.items : [];
    const remaining = prevItems.filter(c => c && !claimedSet.has(c.id));
    remainingCount = remaining.length;
    store.save(DREAM_META_STORE, {
      id: PROMOTION_QUEUE_ID,
      items: remaining,
      updated_at: nowIso,
    });

    const liveTension = tensionId ? store.get(tensionRecords, tensionId) : null;
    if (!liveTension) {
      resolved = remainingCount === 0;
      return;
    }
    if (remainingCount === 0) {
      if (liveTension.status !== 'resolved') {
        store.save(tensionRecords, {
          id: liveTension.id,
          status: 'resolved',
          resolution: String(resolution || '').slice(0, 400) || null,
          resolved_by: actor,
          resolved_at: nowIso,
          needs_external_check: false,
          revision: (liveTension.revision || 1) + 1,
          updated_at: nowIso,
        });
      }
      resolved = true;
      resolvedInStore = true;
    } else {
      const nextCheckAt = new Date(nowMs + PROMOTE_SILENCE_BUFFER_MS).toISOString();
      const prevCheck = liveTension.check_state || {};
      store.save(tensionRecords, {
        id: liveTension.id,
        next_check_at: nextCheckAt,
        check_state: { ...prevCheck, next_check_at: nextCheckAt },
        summary: `跨群知识晋升候选队列仍有 ${remainingCount} 条新候选待审定。`,
        meta: { ...(liveTension.meta || {}), queue_length: remainingCount },
        revision: (liveTension.revision || 1) + 1,
        updated_at: nowIso,
      });
      resolved = false;
    }
  });

  if (resolved && !resolvedInStore && tensionId && field?.resolveTension) {
    try { field.resolveTension(tensionId, undefined, actor, resolution); } catch {}
  } else if (resolved && field?.emit) {
    try { field.emit('field', { action: 'resolve', id: tensionId }); } catch {}
  }
  return { remainingCount, resolved };
}

export function postDreamTension(nerves, { mode, roomId = null, summary, reason = null, evidenceRefs = [], energy = 0.7, delayMs = 0, meta = {}, forceInFlight = false, preserveExistingSchedule = false }) {
  if (nerves.closed || !nerves.platform.field) return null;
  if (!['digest', 'consolidate', 'promote'].includes(mode)) return null;
  const nowMs = Date.now();
  const roomShort = roomId ? String(roomId).slice(0, 8) : 'global';
  const subject = mode === 'promote' ? 'dream:promote:global' : `dream:${mode}:${roomShort}`;
  const targetRoomId = mode === 'promote' ? null : roomId;

  const existing = nerves.platform.field.listTensions({
    actor: { kind: 'user', id: 'user' },
    platform: nerves.platform,
    domain: 'team.reflect',
    tension_type: 'cognitive',
  }).find(t => t.subject === subject && (t.room_id || null) === (targetRoomId || null));

  const shouldSetNextCheck = delayMs > 0 && !(preserveExistingSchedule && existing);
  const nextCheckAt = shouldSetNextCheck ? new Date(nowMs + delayMs).toISOString() : undefined;
  return nerves.platform.field.postTension({
    domain: 'team.reflect',
    tension_type: 'cognitive',
    subject,
    summary: summary || reason || `后台记忆整理张力（${mode}）`,
    // Keep ALL dream tensions domain_private (readable by platform/user/Summon lead only, never broadcast to sibling domain bots)
    visibility: 'domain_private',
    room_id: targetRoomId,
    evidence_refs: evidenceRefs,
    energy,
    expires_in_hours: mode === 'promote' ? 168 : 72,
    ...(nextCheckAt !== undefined ? { next_check_at: nextCheckAt } : {}),
    meta: {
      dream_mode: mode,
      ...(roomId ? { source_room_id: roomId } : {}),
      ...(forceInFlight ? { force_in_flight: true } : {}),
      ...meta,
    },
    now_ms: nowMs,
  }, { kind: 'platform', id: 'platform' });
}

export function noteRoomMemorySoftWatermark(nerves, roomId, { chars = 0, entryCount = 0, mtimeMs = 0, fromScan = false } = {}) {
  if (nerves.closed || !roomId || !nerves.platform.field) return null;
  const nowMs = Date.now();
  const roomShort = String(roomId).slice(0, 8);
  const subject = `dream:consolidate:${roomShort}`;
  const existing = nerves.platform.field.listTensions({
    actor: { kind: 'user', id: 'user' },
    platform: nerves.platform,
    domain: 'team.reflect',
    tension_type: 'cognitive',
  }).find(t => t.subject === subject && (t.room_id || null) === roomId);

  // Prevent periodic scans from repeatedly pushing next_check_at forward on unchanged files!
  if (existing) {
    if (fromScan) return existing;
    if (mtimeMs > 0 && Number(existing.meta?.memory_mtime_ms || 0) === mtimeMs) return existing;
  }

  const roomName = nerves.platform.store.get('rooms', roomId)?.name || roomShort;
  const evTag = mtimeMs > 0 ? Math.floor(mtimeMs) : Math.floor(nowMs / (10 * 60_000));
  return nerves.postDreamTension({
    mode: 'consolidate',
    roomId,
    summary: `群「${roomName}」项目活规矩板已达软整理水位（${chars} 字 / ${entryCount} 条），待群静默后执行无损整板整理与详略下沉。`,
    evidenceRefs: [{ kind: 'external_event', id: `mem_soft:${roomShort}:${evTag}`, at: new Date(nowMs).toISOString() }],
    energy: 0.68,
    delayMs: CONSOLIDATE_SILENCE_BUFFER_MS,
    preserveExistingSchedule: fromScan,
    meta: {
      trigger_reason: 'memory_soft_watermark',
      memory_chars: chars,
      memory_entries: entryCount,
      ...(mtimeMs > 0 ? { memory_mtime_ms: mtimeMs } : {}),
    },
  });
}

export function notePromotionCandidates(nerves, candidates = [], { roomId = null, reason = 'consolidate_candidates', evidenceRefs = [] } = {}) {
  if (nerves.closed || !nerves.platform.field) return null;
  const nowIso = new Date().toISOString();
  const cleanIncoming = (Array.isArray(candidates) ? candidates : [])
    .map(c => normalizePromotionCandidate(c, { roomId, nowIso }))
    .filter(Boolean);
  if (!cleanIncoming.length && !evidenceRefs.length) return null;

  // Atomically append immutable-ID candidates to shared global queue (zero 60-char dedup, zero 24-item truncation, zero 409 clobber).
  let totalQueued = 0;
  nerves.platform.store.transaction(() => {
    const queueRec = nerves.platform.store.get(DREAM_META_STORE, PROMOTION_QUEUE_ID);
    const items = Array.isArray(queueRec?.items) ? [...queueRec.items] : [];
    const seenIds = new Set(items.map(i => i?.id).filter(Boolean));
    for (const next of cleanIncoming) {
      if (seenIds.has(next.id)) continue;
      seenIds.add(next.id);
      items.push(next);
    }
    totalQueued = items.length;
    nerves.platform.store.save(DREAM_META_STORE, {
      id: PROMOTION_QUEUE_ID,
      items,
      updated_at: nowIso,
    });
  });

  const refs = evidenceRefs.length
    ? evidenceRefs
    : [{ kind: 'external_event', id: `promote_cand:${String(roomId || 'global').slice(0, 8)}:${Date.now().toString(36)}`, at: nowIso }];

  return nerves.postDreamTension({
    mode: 'promote',
    roomId: null,
    summary: `跨群知识晋升候选队列已累计 ${totalQueued} 条（触发来源：${reason}），待系统静默且配额充裕时按批次 ID 原子审定晋升。`,
    evidenceRefs: refs,
    energy: 0.72,
    delayMs: PROMOTE_SILENCE_BUFFER_MS,
    meta: {
      trigger_reason: reason,
      queue_length: totalQueued,
    },
  });
}

export function noteTaskDelivered(nerves, task) {
  if (nerves.closed || !task?.id || !task.room_id || !nerves.platform.field) return;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  // Register completed key task in versioned delivery ledger so focus_return digest knows whether the user has seen it!
  trackDeliveredTask(nerves, task);

  const workCase = nerves.platform.cognitionStore?.getWorkCase?.(task.id) || null;
  const createdMs = Date.parse(task.created_at || workCase?.created_at || 0) || nowMs;
  const elapsedMs = Math.max(0, nowMs - createdMs);
  const hasHeavySession = Boolean(
    (workCase?.turns || []).some(t => t?.engine && t.engine !== 'exec')
    || (workCase?.session_ids || []).length > 0
    || (task.sessions || []).length > 0,
  );
  const stepCount = Array.isArray(task.steps) ? task.steps.length : 0;
  const repairCount = Number(workCase?.repair_count) || 0;
  const hasExplicitCorrection = Boolean(
    (workCase?.user_feedback || []).some(f => f?.polarity === 'correction' || f?.polarity === 'negative'),
  );
  const isSubstantive = hasHeavySession || elapsedMs >= SUBSTANTIVE_TASK_MIN_MS || stepCount >= 2 || repairCount >= 1 || hasExplicitCorrection;

  if (isSubstantive) {
    const roomName = nerves.platform.store.get('rooms', task.room_id)?.name || String(task.room_id).slice(0, 8);
    nerves.postDreamTension({
      mode: 'consolidate',
      roomId: task.room_id,
      summary: `群「${roomName}」实质任务「${String(task.title || task.id).slice(0, 60)}」已结案，待群静默 2 分钟后执行结案深梦整板整理与经验提炼。`,
      evidenceRefs: [{ kind: 'tool_result', id: `task:${task.id}`, at: nowIso }],
      energy: 0.78,
      delayMs: CONSOLIDATE_SILENCE_BUFFER_MS,
      meta: {
        trigger_reason: 'task_completed',
        task_id: task.id,
        task_title: String(task.title || '').slice(0, 80),
        repair_count: repairCount,
        explicit_correction: hasExplicitCorrection,
      },
    });
  }

  if (hasExplicitCorrection || repairCount >= 3) {
    const candidate = {
      topic: `task-${String(task.id).slice(0, 8)}`,
      category: 'host_experience',
      summary: `任务「${String(task.title || task.id)}」出现${hasExplicitCorrection ? '用户显式纠偏' : `高返修(${repairCount}次)`}，请核查其中是否沉淀出跨项目通用避坑或原则。`,
      rationale: `work_case:${workCase?.id || task.id} repair_count=${repairCount} explicit_correction=${hasExplicitCorrection}`,
      capability_tags: Array.isArray(workCase?.capability_tags) ? workCase.capability_tags : [],
      source_room_id: task.room_id,
    };
    nerves.notePromotionCandidates([candidate], {
      roomId: task.room_id,
      reason: hasExplicitCorrection ? 'explicit_correction' : 'high_rework',
      evidenceRefs: [{ kind: 'tool_result', id: `task:${task.id}:promote`, at: nowIso }],
    });
  }
  // Always record task delivery (including clean single successes!) for L4 open-ended discovery & reactivation
  try {
    const sig = {
      signal_type: 'task_delivered',
      source_id: `task:${task.id}`,
      source_type: 'work_case',
      room_id: task.room_id,
      version: `g${task.goal_revision || 1}`,
      summary: `任务「${String(task.title || task.id)}」已交付（返修 ${repairCount} 次${hasExplicitCorrection ? '，含用户纠偏' : ''}）`,
      capability_tags: Array.isArray(workCase?.capability_tags) ? workCase.capability_tags : [],
      meta: {
        task_id: task.id,
        repair_count: repairCount,
        has_explicit_correction: hasExplicitCorrection,
        terminal_status: task.status || 'completed',
      },
      observed_at: nowIso,
    };
    nerves.platform.cognitionStore?.noteDiscoverySignal?.(sig);
    if (sig.capability_tags.length) {
      nerves.platform.attentionScheduler?.propagateSignalToDormantItems?.(sig, nowMs);
    }
  } catch {}
}

function trackDeliveredTask(nerves, task) {
  try {
    // Never fabricate 'delivered'/'displayed' from an arbitrary progress Bot message on task completion!
    // Real delivery proofs are registered strictly by explicit send delivery binding or artifact receipts.
    // A return digest is also a delivery. Only a successful delivery for this
    // goal revision can suppress the completion record for a reopened task.
    const goalRevision = task.goal_revision || 1;
    const alreadySent = (nerves.platform.store?.list?.('delivery-results') || []).some(r =>
      r?.room_id === task.room_id && r.task_id === task.id && r.goal_revision === goalRevision &&
      (r.delivered_at || r.displayed_at || r.confirmed_at));
    if (alreadySent) return;
    // Artifacts use `task_artifact:<id>:<deliverableKey>`, so `task:<id>` (revision = goalRevision)
    // is dedicated solely to task-level completion receipts and never collides with artifacts!
    nerves.platform.cognitionStore?.registerDeliveryResult?.({
      user_id: 'user',
      result_id: `task:${task.id}`,
      result_revision: goalRevision,
      room_id: task.room_id,
      task_id: task.id,
      goal_revision: goalRevision,
      title: String(task.title || '').slice(0, 120),
      status: 'generated',
    });
  } catch {}
}
