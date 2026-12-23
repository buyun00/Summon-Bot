const SUBSTANTIVE_TASK_MIN_MS = 3 * 60_000;
const CONSOLIDATE_SILENCE_BUFFER_MS = 2 * 60_000;
const PROMOTE_SILENCE_BUFFER_MS = 3 * 60_000;

export function postDreamTension(nerves, { mode, roomId = null, summary, evidenceRefs = [], energy = 0.7, delayMs = 0, meta = {}, preserveExistingSchedule = false }) {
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
    summary: summary || `后台记忆整理张力（${mode}）`,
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
  const cleanIncoming = (Array.isArray(candidates) ? candidates : [])
    .filter(c => c && typeof c === 'object' && (c.summary || c.topic))
    .map(c => ({
      topic: String(c.topic || '').trim().slice(0, 60),
      category: ['host_experience', 'knowledge', 'policy_idea'].includes(c.category) ? c.category : 'host_experience',
      summary: String(c.summary || '').replace(/\s+/g, ' ').trim().slice(0, 320),
      rationale: String(c.rationale || '').replace(/\s+/g, ' ').trim().slice(0, 240),
      capability_tags: Array.isArray(c.capability_tags) ? c.capability_tags.map(t => String(t).trim()).filter(Boolean).slice(0, 8) : [],
      source_room_id: roomId || c.source_room_id || null,
      observed_at: new Date().toISOString(),
    }))
    .filter(c => c.summary);
  if (!cleanIncoming.length && !evidenceRefs.length) return null;

  const existing = nerves.platform.field.listTensions({
    actor: { kind: 'user', id: 'user' },
    platform: nerves.platform,
    domain: 'team.reflect',
    tension_type: 'cognitive',
  }).find(t => t.subject === 'dream:promote:global');

  const mergedMap = new Map();
  for (const prev of (Array.isArray(existing?.meta?.promotion_candidates) ? existing.meta.promotion_candidates : [])) {
    const k = `${prev.topic || ''}|${String(prev.summary || '').slice(0, 60).toLowerCase()}`;
    if (k !== '|') mergedMap.set(k, prev);
  }
  for (const next of cleanIncoming) {
    const k = `${next.topic || ''}|${next.summary.slice(0, 60).toLowerCase()}`;
    mergedMap.set(k, next);
  }
  const mergedCandidates = [...mergedMap.values()].slice(-24);
  const nowIso = new Date().toISOString();
  const refs = evidenceRefs.length
    ? evidenceRefs
    : [{ kind: 'external_event', id: `promote_cand:${String(roomId || 'global').slice(0, 8)}:${Date.now().toString(36)}`, at: nowIso }];

  return nerves.postDreamTension({
    mode: 'promote',
    roomId: null,
    summary: `跨群知识晋升候选已累计 ${mergedCandidates.length} 条（触发来源：${reason}），待系统静默且配额充裕时对照全局经验与知识库晋升/修订。`,
    evidenceRefs: refs,
    energy: 0.72,
    delayMs: PROMOTE_SILENCE_BUFFER_MS,
    meta: {
      trigger_reason: reason,
      promotion_candidates: mergedCandidates,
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
    let deliveryMsgId = null;
    try {
      const row = nerves.platform.store?.db?.prepare?.(
        `SELECT id FROM records WHERE kind='messages'
          AND json_extract(data,'$.roomId')=?
          AND json_extract(data,'$.taskId')=?
          AND json_extract(data,'$.senderId') NOT IN ('user','system')
          AND COALESCE(TRIM(json_extract(data,'$.content')), '') != ''
         ORDER BY created_at DESC, rowid DESC LIMIT 1`,
      )?.get(task.room_id, task.id);
      if (row?.id) deliveryMsgId = row.id;
    } catch {}
    const viewingSource = nerves.isUserActivelyViewingRoom(task.room_id);
    const effectiveStatus = deliveryMsgId
      ? (viewingSource ? 'displayed' : 'delivered')
      : 'generated';
    nerves.platform.cognitionStore?.registerDeliveryResult?.({
      user_id: 'user',
      result_id: `task:${task.id}`,
      result_revision: task.goal_revision || 1,
      room_id: task.room_id,
      task_id: task.id,
      goal_revision: task.goal_revision || 1,
      title: String(task.title || '').slice(0, 120),
      channel: 'source_room',
      message_id: deliveryMsgId,
      status: effectiveStatus,
    });
  } catch {}
}
