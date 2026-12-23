import { keyOf, reject } from './contract.mjs';
import { gateVerificationCacheRecords } from './cognition-store.mjs';
import { taskRecords } from './task-records.mjs';

function promptError(room, msg, task) {
  const pr = msg.promptResponse;
  if (pr.skipped === true) {
    return { approved: false, code: 'release_prompt_skipped', reason: 'Skipped prompt card cannot release a stage gate' };
  }
  const repliedId = msg.replyTo || pr.promptMessageId || pr.messageId || null;
  const repliedMsg = repliedId ? room?.getMessage?.(repliedId) : null;
  if (repliedMsg?.prompt?.kind === 'secret') {
    return { approved: false, code: 'release_wrong_prompt', reason: 'Secret credential card cannot release a stage gate' };
  }
  const promptTaskId = pr.taskId || pr.task_id || repliedMsg?.taskId || repliedMsg?.prompt?.task_id || null;
  if (promptTaskId && promptTaskId !== task.id) {
    return { approved: false, code: 'release_wrong_prompt', reason: 'Prompt response targets a different task' };
  }
  if (!promptTaskId && !repliedMsg?.prompt) {
    return { approved: false, code: 'release_unverified_prompt', reason: 'Prompt response is not bound to this stage gate' };
  }
}

function targetCheck(room, lockedTasks, msg, task) {
  if (msg.taskId && msg.taskId !== task.id) {
    return { error: { approved: false, code: 'release_wrong_target', reason: 'Message is bound to a different task' } };
  }
  const replied = msg.replyTo ? room?.getMessage?.(msg.replyTo) : null;
  const repliedTaskId = replied?.taskId || replied?.prompt?.task_id || null;
  if (repliedTaskId && repliedTaskId !== task.id) {
    return { error: { approved: false, code: 'release_wrong_target', reason: 'Replied message belongs to a different task' } };
  }
  const uniquelyAnchored = Boolean(
    lockedTasks.length <= 1
    || msg.taskId === task.id
    || repliedTaskId === task.id,
  );
  return {
    error: null,
    multiLockCandidates: uniquelyAnchored ? null : lockedTasks.map(t => ({
      id: t.id,
      title: t.title,
      stage_label: t.gate?.label || t.gate?.reason || '',
      locked_at: t.gate?.locked_at || null,
    })),
  };
}

function promptAnswer(pr, text) {
const answerParts = [];
if (Array.isArray(pr.answers)) {
  for (const a of pr.answers) {
    if (typeof a === 'string') answerParts.push(a);
    else if (a && typeof a === 'object') {
      if (a.label) answerParts.push(String(a.label));
      if (a.value) answerParts.push(String(a.value));
      if (a.text) answerParts.push(String(a.text));
      if (Array.isArray(a.selected)) answerParts.push(...a.selected.map(String));
    }
  }
}
for (const k of ['choice', 'option', 'label', 'value', 'text', 'action']) {
  if (typeof pr[k] === 'string' && pr[k].trim()) answerParts.push(pr[k].trim());
}
if (text) answerParts.push(text);
  return answerParts.join(' ').trim();
}

function judgeMessage(msg, text, semanticDecision, cacheKey, lockedTasks = null) {
  const pr = msg.promptResponse;
  if (!lockedTasks && (pr?.approved === true || pr?.action === 'approve')) return 'approve';
  if (pr?.approved === false || ['reject', 'cancel', 'deny', 'decline'].includes(pr?.action)) return 'reject';
  const answer = pr ? promptAnswer(pr, text) : text;
  if (!answer) return 'reject';
  if (semanticDecision === 'approve' || semanticDecision === 'reject') return semanticDecision;
  if (semanticDecision === 'unavailable') {
    return {
      approved: false,
      unavailable: true,
      code: 'release_verification_unavailable',
      reason: 'Semantic gate verification is currently unavailable; stage gate remains locked and may be retried later',
    };
  }
  return {
    approved: false,
    needs_disambiguation: true,
    code: 'release_needs_disambiguation',
    cache_key: cacheKey,
    message: pr ? { ...msg, content: answer } : msg,
    ...(lockedTasks ? { locked_tasks: lockedTasks } : {}),
    reason: lockedTasks
      ? 'Multiple locked stage gates exist; semantic verification is required to confirm this specific target'
      : (pr
        ? 'Prompt response wording requires semantic verification before unlocking the gate'
        : 'User message requires semantic verification before unlocking the gate'),
  };
}

// Cache only the verdict. Unlocking and consuming evidence belong to the caller's transaction.
export function evaluateRelease(platform, tasksInRoom, { roomId, task, releaseMessageId, semanticDecision }) {
  if (!roomId || !task?.gate?.locked) return { approved: false, code: 'gate_not_locked', reason: 'Gate is not locked' };
  const cleanMsgId = typeof releaseMessageId === 'string' ? releaseMessageId.trim() : '';
  if (!cleanMsgId) return { approved: false, code: 'release_message_required', reason: 'A user confirmation or release_message_id is required to unlock this stage gate' };

  const msg = platform.room?.getMessage?.(cleanMsgId);
  if (!msg || msg.roomId !== roomId) {
    return { approved: false, code: 'release_message_not_found', reason: 'Release message not found in this Room' };
  }
  if (msg.senderId !== 'user') {
    return { approved: false, code: 'release_unauthorized_sender', reason: 'Only the user can release a stage gate' };
  }
  if (msg.delegatedBy) {
    return { approved: false, code: 'release_delegated_not_allowed', reason: 'Delegated proxy messages cannot release a locked stage gate; direct user confirmation is required' };
  }
  const lockMs = Date.parse(task.gate.locked_at || 0) || 0;
  const msgMs = Date.parse(msg.createdAt || 0) || 0;
  if (lockMs > 0 && msgMs < lockMs) {
    return { approved: false, code: 'release_message_predates_lock', reason: 'Release message predates the current stage lock' };
  }

  // Check if this message was already consumed for another gate or another goal revision
  const consumedKey = keyOf('gate-evidence', cleanMsgId);
  const consumedRec = platform.store.get('gate-consumed-evidence', consumedKey);
  if (consumedRec) {
    if (consumedRec.task_id === task.id && consumedRec.gate_id === task.gate.gate_id) {
      return { approved: true, idempotent: true, task, consumed_key: consumedKey, msg_version: msg.updatedAt || msg.createdAt || 'v1' };
    }
    return { approved: false, code: 'release_message_consumed', reason: 'This user message was already consumed by another stage gate' };
  }

  const text = String(msg.content || '').trim();
  if (!text && !msg.promptResponse) {
    return { approved: false, code: 'release_empty_message', reason: 'Release message contains no text' };
  }

  if (msg.promptResponse) {
    const invalid = promptError(platform.room, msg, task);
    if (invalid) return invalid;
  }
  const locked = tasksInRoom(roomId).filter(t => t.gate?.locked);
  const { error: targetMismatch, multiLockCandidates } = targetCheck(platform.room, locked, msg, task);
  if (targetMismatch) return targetMismatch;

  const msgVersion = msg.updatedAt || msg.createdAt || 'v1';
  const cacheKey = keyOf('gate-judge', cleanMsgId, msgVersion, task.gate.gate_id, task.goal_revision || 1, multiLockCandidates ? locked.map(t => t.id).sort().join(',') : 'single');
  const cached = platform.store.get(gateVerificationCacheRecords, cacheKey);

  let verdict = cached?.verdict || null;
  if (!verdict) {
    verdict = judgeMessage(msg, text, semanticDecision, cacheKey, multiLockCandidates);
    if (typeof verdict !== 'string') return verdict;
    platform.store.save(gateVerificationCacheRecords, {
      id: cacheKey,
      message_id: cleanMsgId,
      msg_version: msgVersion,
      task_id: task.id,
      gate_id: task.gate.gate_id,
      goal_revision: task.goal_revision || 1,
      verdict,
      decided_at: new Date().toISOString(),
    });
  }

  if (verdict !== 'approve') {
    return { approved: false, code: 'release_not_approved', reason: 'User message does not clearly approve releasing the locked stage gate' };
  }

  return {
    approved: true,
    cache_key: cacheKey,
    consumed_key: consumedKey,
    msg_version: msgVersion,
    task,
  };
}

export function consumeEvidence(store, liveTask, evaluated, releaseMessageId, actor) {
  if (evaluated.idempotent) return { approved: true, idempotent: true, task: liveTask };

  const cleanMsgId = String(releaseMessageId).trim();
  const consumedKey = evaluated.consumed_key || keyOf('gate-evidence', cleanMsgId);
  const already = store.get('gate-consumed-evidence', consumedKey);
  if (already) {
    if (already.task_id === liveTask.id && already.gate_id === liveTask.gate.gate_id) {
      return { approved: true, idempotent: true, task: liveTask };
    }
    return { approved: false, code: 'release_message_consumed', reason: 'Release message was already consumed' };
  }

  const nowIso = new Date().toISOString();
  store.save('gate-consumed-evidence', {
    id: consumedKey,
    message_id: cleanMsgId,
    task_id: liveTask.id,
    gate_id: liveTask.gate.gate_id,
    goal_revision: liveTask.goal_revision || 1,
    consumed_at: nowIso,
  });
  const consumedList = [...new Set([...(liveTask.gate.consumed_evidence_ids || []), cleanMsgId])];
  const unlockedGate = {
    ...liveTask.gate,
    locked: false,
    locked_at: null,
    reason: '',
    released_by: { kind: 'user', id: 'user', via_message_id: cleanMsgId, requested_by: actor?.id || null },
    released_at: nowIso,
    released_evidence_id: cleanMsgId,
    consumed_evidence_ids: consumedList,
  };
  const saved = store.save(taskRecords, {
    id: liveTask.id,
    status: 'active',
    status_label: null,
    waiting_reason: null,
    gate: unlockedGate,
    stalled: false,
    stall_reason: null,
    last_progress_at: nowIso,
    updated_at: nowIso,
    updated_by: { kind: 'user', id: 'user' },
    revision: (liveTask.revision ?? 0) + 1,
  });
  return { approved: true, task: saved };
}

function checkApproval(task, roomId, { gate_id, goal_revision, revision, stage_id }) {
  if (!task || task.room_id !== roomId) reject('task_not_found', 'Task not found in this Room', 404);
  if (!task.gate) reject('invalid_task', 'Task does not have an active gate', 409);
  if (!task.gate.locked) {
    reject('gate_already_unlocked', 'Stage gate has already been unlocked or consumed', 409, {
      gate_id: task.gate.gate_id,
      goal_revision: task.goal_revision || 1,
      revision: task.revision,
    });
  }
  if (task.gate.gate_id && !gate_id && (revision === null || revision === undefined) && (goal_revision === null || goal_revision === undefined)) {
    reject('gate_version_required', 'Approving a stage gate requires gate_id, goal_revision, or task revision', 409, {
      expected_gate_id: task.gate.gate_id,
      expected_goal_revision: task.goal_revision || 1,
      expected_revision: task.revision ?? 0,
    });
  }
  if (gate_id && task.gate.gate_id && gate_id !== task.gate.gate_id) {
    reject('gate_stale', 'Stage gate version has changed; refresh before approving', 409, {
      expected_gate_id: task.gate.gate_id,
      goal_revision: task.goal_revision || 1,
      revision: task.revision,
    });
  }
  if (goal_revision !== null && goal_revision !== undefined && Number(goal_revision) !== (task.goal_revision || 1)) {
    reject('gate_stale', 'Goal has been revised since this confirmation was shown; confirm the latest goal instead', 409, {
      expected_goal_revision: task.goal_revision || 1,
      gate_id: task.gate.gate_id,
      revision: task.revision,
    });
  }
  if (revision !== null && revision !== undefined && Number(revision) !== (task.revision ?? 0)) {
    reject('gate_stale', 'Task revision changed since this confirmation was shown', 409, {
      expected_revision: task.revision ?? 0,
      gate_id: task.gate.gate_id,
    });
  }
  if (stage_id && task.gate.stage_id && stage_id !== task.gate.stage_id) {
    reject('gate_stale', 'Confirmation targets a different stage than the current locked gate', 409, {
      expected_stage_id: task.gate.stage_id,
    });
  }
}

// Panel approval reads, checks and advances a single revision atomically.
export function approveInTransaction(store, task, roomId, actor, versions, nowIso) {
  checkApproval(task, roomId, versions);
  const evidenceId = versions.source_message_id || `panel:${task.gate.gate_id}:r${task.revision ?? 0}`;
  const consumedList = [...new Set([...(task.gate.consumed_evidence_ids || []), evidenceId])];
  const curVal = task.gate.current ?? 0;
  const unlocked = {
    ...task.gate,
    locked: false,
    locked_at: null,
    reason: '',
    released_by: { kind: actor.kind, id: actor.id },
    released_at: nowIso,
    released_evidence_id: evidenceId,
    consumed_evidence_ids: consumedList,
  };
  const updatedTask = store.save(taskRecords, {
    id: task.id,
    status: 'active',
    status_label: null,
    waiting_reason: null,
    gate: unlocked,
    stalled: false,
    stall_reason: null,
    audit_count: 0,
    last_audit_at: null,
    last_progress_at: nowIso,
    updated_at: nowIso,
    updated_by: actor,
    revision: (task.revision ?? 0) + 1,
  });
  return { saved: updatedTask, cur: curVal, nextGate: unlocked };
}
