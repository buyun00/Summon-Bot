import { randomUUID } from 'node:crypto';
import { reject } from './contract.mjs';
import { cleanText } from './task-display.mjs';
import { isFormalProjectRoom } from '../chatroom/message-data.mjs';

const TASK_STATUSES = new Set(['active', 'waiting', 'completed', 'cancelled']);
const TASK_INTENTS = new Set(['inquiry', 'execute']);
const STEP_STATUSES = new Set(['pending', 'in_progress', 'waiting', 'done', 'blocked', 'skipped']);
const WAITING_ON_VALUES = new Set(['user', 'team', 'external']);
export const MAX_STAGES = 64;

export function normalizeIntent(value, fallback = 'inquiry') {
  return TASK_INTENTS.has(value) ? value : fallback;
}

export function normalizeOwner(owner, roomMembers, memberNameMap = null) {
  if (owner == null || owner === '') return null;
  let resolved = typeof owner === 'string'
    ? (owner.trim() === 'user' ? 'user' : owner.trim())
    : owner?.kind === 'user'
      ? 'user'
      : owner?.kind === 'bot' && typeof owner.id === 'string'
        ? owner.id.trim()
        : null;
  if (!resolved) return null;
  if (Array.isArray(roomMembers) && roomMembers.length && !roomMembers.includes(resolved)) {
    const key = resolved.replace(/^@+/, '').trim().toLowerCase();
    const mapped = memberNameMap?.get(key) || null;
    if (mapped && roomMembers.includes(mapped)) {
      resolved = mapped;
    } else {
      return null;
    }
  }
  return resolved;
}

function normalizeStepStatus(raw, fallback = 'pending') {
  if (raw == null) return fallback;
  const s = String(raw).trim().toLowerCase();
  if (STEP_STATUSES.has(s)) return s;
  if (s === 'pending_verify') return 'in_progress';
  if (s === 'awaiting_user') return 'waiting';
  reject('invalid_task', `Invalid step status: ${raw}`);
}

function normalizeStep(raw, index, roomMembers, nowIso, priorStep = null, memberNameMap = null) {
  const id = cleanText(raw?.id || priorStep?.id || `s${index + 1}`, 48) || `s${index + 1}`;
  const title = cleanText(raw?.title ?? priorStep?.title ?? '', 140);
  if (!title) reject('invalid_task', `Step ${id} requires a non-empty title`);
  const status = raw?.status !== undefined
    ? normalizeStepStatus(raw.status, priorStep?.status ?? 'pending')
    : (priorStep?.status ?? 'pending');
  const owner = raw?.owner !== undefined
    ? normalizeOwner(raw.owner, roomMembers, memberNameMap)
    : (priorStep?.owner ?? null);
  const gate_hint = raw?.gate_hint !== undefined
    ? cleanText(raw.gate_hint, 32)
    : (priorStep?.gate_hint ?? '');
  const note = raw?.note !== undefined
    ? cleanText(raw.note, 260)
    : (priorStep?.note ?? '');
  const statusChanged = !priorStep || priorStep.status !== status;
  const statusChangedAt = statusChanged
    ? nowIso
    : (typeof priorStep.status_changed_at === 'string' && priorStep.status_changed_at ? priorStep.status_changed_at : null);
  const changed = !priorStep
    || priorStep.status !== status
    || priorStep.title !== title
    || priorStep.owner !== owner
    || (priorStep.gate_hint ?? '') !== gate_hint
    || (priorStep.note ?? '') !== note;
  return {
    id,
    title,
    owner,
    status,
    ...(statusChangedAt ? { status_changed_at: statusChangedAt } : {}),
    ...(gate_hint ? { gate_hint } : {}),
    ...(note ? { note } : {}),
    updated_at: changed ? nowIso : (priorStep?.updated_at || nowIso),
  };
}

function upsertSteps(existingSteps, incomingSteps, roomMembers, nowIso, memberNameMap, { replace = false, removeIds = [] } = {}) {
  const priorList = Array.isArray(existingSteps) ? existingSteps : [];
  const priorById = new Map(priorList.map(s => [s.id, s]));
  let next;

  if (replace) {
    if (!incomingSteps.length) {
      reject('invalid_task', 'Task steps cannot be empty when replace_steps is true');
    }
    const seen = new Set();
    next = incomingSteps.map((raw, idx) => {
      const step = normalizeStep(raw, idx, roomMembers, nowIso, raw?.id ? priorById.get(raw.id) : null, memberNameMap);
      if (seen.has(step.id)) step.id = `${step.id}-${idx + 1}`;
      seen.add(step.id);
      return step;
    });
  } else {
    next = priorList.map(s => ({ ...s }));
    for (const raw of incomingSteps) {
      if (!raw || typeof raw !== 'object') continue;
      const matchIdx = raw.id ? next.findIndex(s => s.id === raw.id) : -1;
      if (matchIdx >= 0) {
        next[matchIdx] = normalizeStep(raw, matchIdx, roomMembers, nowIso, next[matchIdx], memberNameMap);
        continue;
      }
      const existingIds = new Set(next.map(s => s.id));
      const added = normalizeStep(raw, next.length, roomMembers, nowIso, null, memberNameMap);
      while (existingIds.has(added.id)) added.id = `${added.id}-${next.length + 1}`;
      const insertBeforeId = typeof raw.insert_before === 'string' ? raw.insert_before.trim() : '';
      const insertIdx = insertBeforeId ? next.findIndex(s => s.id === insertBeforeId) : -1;
      if (insertIdx >= 0) next.splice(insertIdx, 0, added);
      else next.push(added);
    }
  }

  if (Array.isArray(removeIds) && removeIds.length) {
    const drop = new Set(removeIds.map(v => String(v || '').trim()).filter(Boolean));
    next = next.filter(s => !drop.has(s.id));
  }
  return next;
}

export function normalizeGate(raw, prior = null, { goalRevision = 1, stageId = null, forceRotate = false } = {}) {
  if (raw === null) return null;
  if (raw === undefined) return prior || null;
  if (typeof raw !== 'object' || Array.isArray(raw)) reject('invalid_task', 'Invalid gate specification');
  const total = Number.isSafeInteger(raw.total) && raw.total > 0 ? raw.total : (prior?.total ?? null);
  const current = Number.isSafeInteger(raw.current) && raw.current >= 0 ? raw.current : (prior?.current ?? 0);
  const label = raw.label !== undefined ? cleanText(raw.label, 48) : (prior?.label || '');
  const reason = raw.reason !== undefined ? cleanText(raw.reason, 180) : (prior?.reason || '');
  const locked = raw.locked !== undefined ? Boolean(raw.locked) : Boolean(prior?.locked);
  const resolvedStageId = typeof raw.stage_id === 'string' && raw.stage_id.trim()
    ? raw.stage_id.trim().slice(0, 48)
    : (stageId || prior?.stage_id || null);
  const newlyLocked = locked && !prior?.locked;
  const stageChangedWhileLocked = Boolean(
    locked && prior?.locked && (
      forceRotate
      || (prior.locked_goal_revision != null && prior.locked_goal_revision !== goalRevision)
      || (resolvedStageId && prior.stage_id && resolvedStageId !== prior.stage_id)
      || (current !== (prior.current ?? 0))
    )
  );
  const rotateGate = newlyLocked || stageChangedWhileLocked;
  const gateId = rotateGate
    ? `gate_${randomUUID().slice(0, 12)}`
    : (prior?.gate_id || `gate_${randomUUID().slice(0, 12)}`);
  const gateRevision = rotateGate
    ? ((prior?.gate_revision || 0) + 1)
    : (prior?.gate_revision || 1);
  return {
    kind: 'user_approval',
    gate_id: gateId,
    gate_revision: gateRevision,
    ...(resolvedStageId ? { stage_id: resolvedStageId } : {}),
    ...(total != null ? { total } : {}),
    current,
    ...(label ? { label } : {}),
    ...(reason ? { reason } : {}),
    locked,
    ...(locked ? {
      locked_at: rotateGate ? new Date().toISOString() : (prior?.locked_at || new Date().toISOString()),
      locked_goal_revision: goalRevision,
    } : {
      ...(prior?.released_by ? { released_by: prior.released_by } : {}),
      ...(prior?.released_at ? { released_at: prior.released_at } : {}),
      ...(prior?.released_evidence_id ? { released_evidence_id: prior.released_evidence_id } : {}),
    }),
    ...(Array.isArray(prior?.consumed_evidence_ids) && prior.consumed_evidence_ids.length
      ? { consumed_evidence_ids: prior.consumed_evidence_ids.slice(-20) }
      : {}),
  };
}

function normalizeBusinessStatusInput(rawStatus, rawReason, existing = null) {
  const explicitReason = rawReason !== undefined ? cleanText(rawReason, 260) : undefined;
  if (rawStatus === undefined || rawStatus === null || String(rawStatus).trim() === '') {
    const implicitStatus = explicitReason && (!existing || !['completed', 'cancelled'].includes(existing.status))
      ? 'waiting'
      : undefined;
    return { status: implicitStatus, waiting_reason: explicitReason };
  }
  const text = String(rawStatus).trim();
  const lower = text.toLowerCase();
  if (lower === 'stopped') return { status: 'cancelled', waiting_reason: explicitReason };
  if (TASK_STATUSES.has(lower)) return { status: lower, waiting_reason: explicitReason };
  if (lower === 'pending_verify') return { status: 'active', waiting_reason: explicitReason };
  if (lower === 'awaiting_user') return { status: 'waiting', waiting_reason: explicitReason || '等你确认' };
  return { status: 'waiting', waiting_reason: explicitReason || cleanText(text, 120) };
}

function deriveStatus(explicitStatus, steps, existingStatus = null, stepsChangedToActive = false, stepsModified = true, { allowAutoComplete = true } = {}) {
  if (explicitStatus === 'cancelled') return 'cancelled';
  if (explicitStatus === 'completed') return 'completed';
  if (explicitStatus === 'waiting') return 'waiting';
  // Explicit active / reopen MUST win over allClosed so reopening a completed task never auto-closes it.
  if (explicitStatus === 'active') return 'active';
  // Preserve existing terminal status ('completed' / 'cancelled') on metadata-only edits even when incomplete steps were preserved!
  if ((existingStatus === 'completed' || existingStatus === 'cancelled') && !stepsChangedToActive) {
    return existingStatus;
  }
  const hasActionable = steps.some(s => s.status === 'in_progress' || s.status === 'pending');
  const hasWaiting = steps.some(s => s.status === 'waiting' || s.status === 'blocked');
  const allClosed = steps.length > 0 && steps.every(s => s.status === 'done' || s.status === 'skipped');
  // Formal project rooms require explicit Summon closure; never auto-close solely because all stages are done/skipped.
  if (allClosed && !allowAutoComplete) {
    return existingStatus === 'waiting' && !stepsChangedToActive ? 'waiting' : 'active';
  }
  // If a task was explicitly reopened to active (keeping v1 done steps) and this update did not touch steps,
  // do NOT silently re-close it back to completed on a routine summary/note update!
  if (allClosed && existingStatus === 'active' && !stepsModified) return 'active';
  if (allClosed) return 'completed';
  if (existingStatus === 'waiting' && !stepsChangedToActive) return 'waiting';
  if (hasWaiting && !steps.some(s => s.status === 'in_progress')) return 'waiting';
  if (hasActionable) return 'active';
  return hasWaiting ? 'waiting' : (allowAutoComplete ? 'completed' : 'active');
}

export function currentActionableStep(steps = []) {
  return steps.find(s => s.status === 'in_progress')
    || steps.find(s => s.status === 'pending')
    || steps.find(s => s.status === 'waiting')
    || steps.find(s => s.status === 'blocked')
    || null;
}

function planSteps(args, existing, { room, nowIso, memberNameMap, title, owner_bot_id }) {
  let steps;
  if (Array.isArray(args.steps)) {
    steps = upsertSteps(existing?.steps || [], args.steps, room.members, nowIso, memberNameMap, {
      replace: args.replace_steps === true,
      removeIds: args.remove_step_ids || [],
    });
  } else if (existing?.steps?.length) {
    steps = existing.steps.map(s => ({ ...s }));
    if (Array.isArray(args.remove_step_ids) && args.remove_step_ids.length) {
      const drop = new Set(args.remove_step_ids.map(v => String(v || '').trim()).filter(Boolean));
      steps = steps.filter(s => !drop.has(s.id));
    }
  } else {
    steps = [normalizeStep({ id: 's1', title, owner: owner_bot_id, status: 'in_progress' }, 0, room.members, nowIso, null, memberNameMap)];
  }

  if (Array.isArray(args.step_updates) && args.step_updates.length) {
    steps = upsertSteps(steps, args.step_updates, room.members, nowIso, memberNameMap, { replace: false });
  }
  if (!steps.length) {
    steps = [normalizeStep({ id: 's1', title, owner: owner_bot_id, status: 'in_progress' }, 0, room.members, nowIso, null, memberNameMap)];
  }

  return steps;
}

export function taskPlan(args, existing, options) {
  const { actor, nowIso, hasLiveSessions } = options;
  const prevGoalRevision = existing?.goal_revision || 1;
  let gate = existing?.gate ?? null;
  const softNotices = [];
  const gateNewlyLocked = Boolean(args.gate && typeof args.gate === 'object' && args.gate.locked === true && !existing?.gate?.locked);
  if (args.gate !== undefined) {
    gate = normalizeGate(args.gate, existing?.gate ?? null, { goalRevision: prevGoalRevision });
  }

  let steps = planSteps(args, existing, options);
  if (args.intent !== undefined && !TASK_INTENTS.has(args.intent)) {
    reject('invalid_task', `Invalid task intent: ${args.intent}`);
  }
  const intent = args.intent !== undefined
    ? args.intent
    : normalizeIntent(existing?.intent, 'inquiry');

  const normalizedInput = normalizeBusinessStatusInput(args.status, args.waiting_reason, existing);
  const isReopeningTerminal = Boolean(
    existing && ['completed', 'cancelled'].includes(existing.status) && (
      (typeof args.reopen_reason === 'string' && args.reopen_reason.trim())
      || (typeof args.rejection_reason === 'string' && args.rejection_reason.trim())
      || (typeof args.rejected_artifact_version === 'string' && args.rejected_artifact_version.trim())
    ),
  );
  const effectiveExplicitStatus = normalizedInput.status ?? (isReopeningTerminal ? 'active' : undefined);

  const priorByIdMap = new Map((existing?.steps || []).map(s => [s.id, s]));
  const stepsChangedToActive = Boolean(existing?.steps) && (
    steps.some(step => {
      const prev = priorByIdMap.get(step.id);
      return step.status === 'in_progress' && (!prev || prev.status !== 'in_progress');
    }) || (existing?.status === 'waiting' && effectiveExplicitStatus === undefined && hasLiveSessions(existing) && steps.some(s => s.status === 'in_progress'))
  );

  if (existing?.gate?.locked && gate?.locked && actor.kind === 'bot' && (effectiveExplicitStatus === 'completed' || stepsChangedToActive)) {
    gate = { ...gate, locked: false, locked_at: null, released_at: nowIso, released_by: actor };
  }
  const stepsModified = Boolean(
    Array.isArray(args.steps)
    || (Array.isArray(args.step_updates) && args.step_updates.length > 0)
    || (Array.isArray(args.remove_step_ids) && args.remove_step_ids.length > 0),
  );
  const gateNewlyUnlocked = Boolean(existing?.gate?.locked && !gate?.locked);
  const allowAutoComplete = !isFormalProjectRoom(options?.room);
  let status = deriveStatus(effectiveExplicitStatus, steps, existing?.status ?? null, stepsChangedToActive, stepsModified, { allowAutoComplete });
  if (gateNewlyUnlocked && effectiveExplicitStatus === undefined && status === 'waiting') {
    status = 'active';
  }
  if (gate?.locked && status !== 'cancelled' && effectiveExplicitStatus !== 'active' && effectiveExplicitStatus !== 'completed') {
    status = 'waiting';
  }

  // Never whitewash blocked/waiting/pending steps into 'done' on completion; preserve real outcomes.
  const waiting_reason = status === 'waiting'
    ? (normalizedInput.waiting_reason !== undefined
        ? (normalizedInput.waiting_reason || null)
        : (gateNewlyLocked ? (gate?.reason || '已到达阶段确认点，等待你的确认') : (existing?.waiting_reason || null)))
    : null;
  const rawWaitingOn = typeof args.waiting_on === 'string' ? args.waiting_on.trim().toLowerCase() : null;
  const waiting_on = status === 'waiting'
    ? (WAITING_ON_VALUES.has(rawWaitingOn)
        ? rawWaitingOn
        : (gate?.locked ? 'user' : (WAITING_ON_VALUES.has(existing?.waiting_on) ? existing.waiting_on : null)))
    : null;
  return { intent, steps, gate, status, waiting_reason, waiting_on, softNotices };
}
