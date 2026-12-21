import { randomUUID } from 'node:crypto';
import { idOf, keyOf, reject } from './contract.mjs';
import { sessionRecords } from './executions.mjs';
import { cleanText } from './task-display.mjs';
import { emptyWorkSummary, summarizeRoomWork } from './task-work-summary.mjs';
import { createTaskQueries, migrateTaskRecords, queryLiveSessions, taskHandoffs, taskRecords } from './task-records.mjs';
import { compareTaskPriority, isHeavySession, sessionViews, taskLiveness } from './task-activity.mjs';
import { currentActionableStep, normalizeIntent, taskPlan } from './task-plan.mjs';
import { approveInTransaction, consumeEvidence, evaluateRelease } from './task-gates.mjs';
import { observerPatch, proposeTaskChange, publishAlert } from './task-observer.mjs';
import {
  clearTasks, completionView, matchExistingGoal, notifyTaskChange, releaseExistingGate, releasePriorGate, taskChange, taskDetails,
} from './task-update.mjs';
import { matchMessageTask, notifyTaskState, recordRoomActivity, recordUserReply, sessionChange, sessionTask } from './task-events.mjs';
import {
  beginSessionStops, cancellationScope, cancelWithoutGoals, clearRoomTrack, dismissWaitingTasks, resumeTask,
} from './task-lifecycle.mjs';
import { checkTaskWatchdog, latestSessionFinish, pendingTaskDelivery, pendingTimeWakeup } from './task-watchdog.mjs';

export { taskRecords };

const MAX_MILESTONES = 12;
const MAX_STAGED_PER_ROOM = 32;

export class TaskManager {
  constructor(platform) {
    this.platform = platform;
    this.migrated = false;
    this.stagedByRoom = new Map(); // roomId -> Proposal[]
    Object.assign(this, createTaskQueries(platform.store.db));
  }

  ensureMigrated() {
    if (this.migrated || !this.platform?.store) return;
    this.migrated = true;
    try { migrateTaskRecords(this.platform.store, task => this.taskHasLiveSessions(task)); } catch {}
  }

  stewardBotId(room, task = null) {
    if (room?.lead_bot_id && room.members?.includes(room.lead_bot_id)) return room.lead_bot_id;
    const botMembers = (room?.members || []).filter(m => m && m !== 'user');
    if (botMembers.length === 1) return botMembers[0];
    return task?.owner_bot_id || null;
  }

  isStewardActor(room, actor, task = null) {
    if (!actor || actor.kind === 'user' || actor.kind === 'platform') return true;
    if (actor.kind !== 'bot') return false;
    const steward = this.stewardBotId(room, task);
    if (!steward) return true;
    return actor.id === steward;
  }

  get(taskId) {
    this.ensureMigrated();
    if (!taskId) return null;
    return this.platform.store.get(taskRecords, taskId) || null;
  }

  rawForRoom(roomId) {
    this.ensureMigrated();
    if (!roomId) return [];
    return this.platform.store.db.prepare(`SELECT data FROM records WHERE kind='room-tasks'
      AND json_extract(data,'$.room_id')=? ORDER BY created_at,rowid`).all(roomId).map(row => JSON.parse(row.data));
  }

  listStagedProposals(roomId) {
    return this.stagedByRoom.get(roomId) || [];
  }

  stageProposal(roomId, proposal) {
    if (!roomId || !proposal) return proposal;
    const list = this.stagedByRoom.get(roomId) || [];
    list.push(proposal);
    if (list.length > MAX_STAGED_PER_ROOM) list.splice(0, list.length - MAX_STAGED_PER_ROOM);
    this.stagedByRoom.set(roomId, list);

    const observer = this.platform.runtime?.taskObserver;
    const hasObserverModel = Boolean(this.platform.models?.resolveTaskObserver?.()?.id);
    if (observer?.onStagedProposal && hasObserverModel) {
      observer.onStagedProposal(roomId, proposal);
    } else if (proposal.requested_status === 'completed' || proposal.clear || proposal.title) {
      // Fallback when no TaskObserver model is configured: escalate major proposals directly to Steward
      this.escalateToSteward(roomId, {
        kind: proposal.requested_status === 'completed' ? 'stage_ready' : 'scope_change',
        task_id: proposal.task_id || null,
        summary: `${proposal.bot_name} 暂存了任务变更请求（${proposal.task_title || proposal.title || '当前目标'}：${proposal.requested_status || '更新'}）`,
      });
    }
    return proposal;
  }

  liveSessionsForTask(task, activeSessions = null) {
    return queryLiveSessions(this.platform.store, task, activeSessions);
  }

  memberNameMapForRoom(room) {
    const map = new Map();
    for (const memberId of room?.members || []) {
      if (!memberId || memberId === 'user') continue;
      const label = this.platform.actorLabel?.(memberId);
      if (label && typeof label === 'string') {
        const key = label.trim().toLowerCase();
        if (key && !map.has(key)) map.set(key, memberId);
      }
      const shortKey = memberId.slice(0, 8).toLowerCase();
      if (!map.has(shortKey)) map.set(shortKey, memberId);
    }
    return map;
  }

  computeTaskLiveness(task, roomActivities = [], activeTasks = null, precomputedLive = null) {
    const nowMs = Date.now();
    const liveSessions = Array.isArray(precomputedLive) ? precomputedLive : this.liveSessionsForTask(task);
    return taskLiveness(this.platform, task, roomActivities, activeTasks, liveSessions, nowMs);
  }

  listForRoom(roomId) {
    const raw = this.rawForRoom(roomId);
    if (!raw.length) return [];
    const activities = this.platform.runtime?.roomActivities?.(roomId) || [];
    const activeTasks = raw.filter(t => t.status === 'active');
    return raw
      .map(task => this.view(task, activities, activeTasks))
      .filter(Boolean)
      .sort(compareTaskPriority);
  }

  view(taskOrId, roomActivities = null, activeTasks = null, activeSessions = null) {
    const task = typeof taskOrId === 'string' ? this.get(taskOrId) : taskOrId;
    if (!task) return null;
    const steps = Array.isArray(task.steps) ? task.steps : [];
    const total = steps.length;
    const done = steps.filter(s => s.status === 'done' || s.status === 'skipped').length;
    const active = currentActionableStep(steps);
    const activeIndex = active ? steps.findIndex(s => s.id === active.id) + 1 : total;
    const sessionIds = Array.isArray(task.session_ids) ? task.session_ids : [];
    const liveForTask = this.liveSessionsForTask(task, activeSessions);
    const sessions = sessionViews(this.platform.store, sessionIds, liveForTask);
    const activities = roomActivities ?? (this.platform.runtime?.roomActivities?.(task.room_id, activeSessions) || []);
    const liveness = this.computeTaskLiveness(task, activities, activeTasks, liveForTask);
    const status_label = task.gate?.locked ? '等你确认' : null;
    const openPrompts = this.platform.room?.listOpenPrompts?.(task.room_id) || [];
    const has_prompt = openPrompts.some(p => p?.task_id === task.id);
    const awaiting_user = Boolean(
      task.gate?.locked
      || has_prompt
      || task.status === 'awaiting_user'
      || steps.some(s => s?.status === 'awaiting_user'),
    );
    return {
      ...task,
      kind: 'task',
      gate: task.gate ?? null,
      intent: normalizeIntent(task.intent),
      status_label,
      has_prompt,
      awaiting_user,
      liveness,
      session_ids: sessionIds,
      sessions,
      handoffs: this.listHandoffs(task.id, task.room_id),
      milestones: Array.isArray(task.milestones) ? task.milestones : [],
      live_summary: task.live_summary || '',
      live_summary_scope: task.live_summary_scope || (task.live_summary ? 'task' : null),
      live_summary_updated_at: task.live_summary_updated_at || null,
      alert: task.alert || null,
      waiting_reason: task.gate?.locked ? (task.gate.reason || task.waiting_reason || '已到达阶段确认点') : (task.waiting_reason || null),
      progress: {
        done,
        total,
        current_step_id: active?.id || null,
        current_step_index: active ? activeIndex : total,
        current_step_title: active?.title || null,
        current_step_owner: active?.owner || task.owner_bot_id || null,
        current_step_status: active?.status || task.status,
      },
    };
  }

  buildWorkState(roomId, context = { actor: { kind: 'user', id: 'user' } }, shared = null) {
    const room = this.platform.store.get('rooms', roomId);
    const stop_epoch = this.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;
    if (!room || room.archivedAt) {
      return { stop_epoch, tasks: [], open_prompts: [], live_executions: [], active_wakeups: [], summary: emptyWorkSummary() };
    }
    const activeSessions = shared?.activeSessions || null;
    const activities = shared?.activities || this.platform.runtime?.roomActivities?.(roomId, activeSessions) || [];
    const raw = this.rawForRoom(roomId).filter(t => t.status !== 'cancelled');
    const activeTasks = raw.filter(t => t.status === 'active');
    const tasks = raw
      .map(t => this.view(t, activities, activeTasks, activeSessions))
      .filter(Boolean)
      .sort(compareTaskPriority);

    const nowMs = Date.now();
    const rawExecs = this.platform.executions?.roomLiveViews?.({ kind: 'room', id: roomId }, context, shared) || [];
    const live_executions = rawExecs.map(e => ({
      ...e,
      is_heavy: e.execution_ref?.kind === 'session' ? isHeavySession(e, nowMs) : false,
    }));

    const open_prompts = (this.platform.room?.listOpenPrompts?.(roomId) || []).map(p => ({
      message_id: p.message_id,
      kind: p.kind,
      sender_id: p.sender_id,
      sender_name: p.sender_name,
      title: p.title,
      preview: p.preview,
      ...(p.task_id ? { task_id: p.task_id } : {}),
    }));

    const active_wakeups = (this.platform.deliveries?.listRoomTimeWakeups?.(roomId) || []).map(w => ({
      ...w,
      bot_name: this.platform.actorLabel?.(w.bot_id) || w.bot_id,
    }));

    const blocked_dispatches = (this.platform.store.list('dispatch-blocks') || [])
      .filter(b => b?.room_id === roomId && ['blocked_by_update', 'ready_to_resume'].includes(b.status))
      .slice(-8)
      .map(b => ({
        id: b.id,
        status: b.status,
        last_confirmed_state: b.last_confirmed_state,
        reason: b.reason,
        next_action: b.next_action,
        engine: b.engine || null,
        work_summary: b.work_summary || null,
        task_id: b.task_id || null,
        blocked_at: b.blocked_at || null,
      }));

    const summary = this.deriveWorkSummary(room, tasks, live_executions, activities, open_prompts);
    return {
      stop_epoch,
      tasks,
      open_prompts,
      live_executions,
      active_wakeups,
      ...(blocked_dispatches.length ? { blocked_dispatches } : {}),
      summary,
    };
  }

  deriveWorkSummary(room, tasks, liveExecutions, activities, openPrompts = []) {
    return summarizeRoomWork({
      tasks, liveExecutions, activities, openPrompts,
      actorLabel: id => this.platform.actorLabel?.(id),
      liveSilenceInfo: id => this.platform.exec?.liveSilenceInfo?.(id),
    });
  }

  listHandoffs(taskId, roomId) {
    return taskHandoffs(this.platform.store, taskId, roomId);
  }

  findBySession(sessionId) {
    if (!sessionId) return null;
    const session = this.platform.store.get(sessionRecords, sessionId);
    if (session?.task_id) {
      const direct = this.get(session.task_id);
      if (direct) return direct;
    }
    return this.platform.store.list(taskRecords).find(task =>
      Array.isArray(task.session_ids) && task.session_ids.includes(sessionId),
    ) || null;
  }

  archiveTaskCase(task, { reason = 'snapshot', terminalStatus = null } = {}) {
    if (!task?.id || !this.platform?.cognitionStore) return null;
    try {
      const originMsg = task.origin_message_id ? this.platform.room?.getMessage?.(task.origin_message_id) : null;
      const sessions = (task.session_ids || [])
        .map(sid => this.platform.store.get(sessionRecords, sid))
        .filter(Boolean);
      return this.platform.cognitionStore.archiveWorkCase(task, {
        reason,
        terminalStatus,
        originMessage: originMsg,
        sessions,
      });
    } catch {
      return null;
    }
  }

  findArchivedTaskCase(roomId, explicitId) {
    const cognition = this.platform?.cognitionStore;
    if (!cognition || !roomId || !explicitId) return null;
    const raw = String(explicitId).trim();
    if (!raw) return null;
    const direct = cognition.getWorkCase(raw);
    if (direct && !direct.deleted && direct.room_id === roomId && (direct.archived_at || direct.terminal_status)) {
      return direct;
    }
    if (raw.length < 6) return null;
    const cases = cognition.listWorkCases({ room_id: roomId, limit: 100 });
    return cases.find(wc => (
      (wc.archived_at || wc.terminal_status)
      && (
        wc.goal_id === raw
        || wc.id === raw
        || wc.id === `wc_${raw}`
        || (typeof wc.goal_id === 'string' && wc.goal_id.startsWith(raw))
      )
    )) || null;
  }

  evaluateNaturalLanguageRelease({ roomId, task, releaseMessageId, actor = null, semanticDecision = null } = {}) {
    return evaluateRelease(this.platform, id => this.rawForRoom(id), { roomId, task, releaseMessageId, semanticDecision });
  }

  /**
   * Async pre-check that runs optional lightweight model disambiguation STRICTLY OUTSIDE
   * any SQLite transaction and caches the verdict ONLY (never unlocks or consumes evidence).
   */
  async prepareNaturalLanguageReleaseAsync({ roomId, task, releaseMessageId, actor = null } = {}) {
    const first = this.evaluateNaturalLanguageRelease({ roomId, task, releaseMessageId, actor });
    if (!first.needs_disambiguation) return first;

    let semanticDecision = 'unavailable';
    try {
      const disambiguator = this.platform.runtime?.disambiguateGateRelease;
      if (typeof disambiguator === 'function') {
        semanticDecision = await disambiguator({
          roomId,
          task,
          message: first.message,
          lockedTasks: first.locked_tasks || null,
        });
      }
    } catch {
      semanticDecision = 'unavailable';
    }
    return this.evaluateNaturalLanguageRelease({ roomId, task, releaseMessageId, actor, semanticDecision });
  }

  /**
   * Atomic consumption + gate unlock executed INSIDE the caller's SQLite transaction AFTER
   * role/permission & parameter validation. If the outer transaction throws, both evidence
   * consumption and gate unlock roll back atomically!
   */
  consumeAndUnlockGateInTx({ roomId, task, releaseMessageId, actor = null, semanticDecision = null } = {}) {
    const liveTask = task?.id ? this.get(task.id) : null;
    if (!liveTask || liveTask.room_id !== roomId || !liveTask.gate?.locked) {
      return { approved: false, code: 'gate_not_locked', reason: 'Gate is no longer locked' };
    }
    if (task.gate?.gate_id && liveTask.gate.gate_id !== task.gate.gate_id) {
      return { approved: false, code: 'gate_stale', reason: 'Stage gate version changed during verification' };
    }
    if (task.goal_revision && (liveTask.goal_revision || 1) !== (task.goal_revision || 1)) {
      return { approved: false, code: 'gate_stale', reason: 'Goal revision changed during verification' };
    }
    const evaluated = this.evaluateNaturalLanguageRelease({ roomId, task: liveTask, releaseMessageId, actor, semanticDecision });
    if (!evaluated.approved) return evaluated;
    return consumeEvidence(this.platform.store, liveTask, evaluated, releaseMessageId, actor);
  }

  /**
   * Standalone transactional wrapper (kept for direct callers).
   */
  verifyNaturalLanguageRelease({ roomId, task, releaseMessageId, actor = null, semanticDecision = null } = {}) {
    const released = this.platform.store.transaction(() => this.consumeAndUnlockGateInTx({
      roomId,
      task,
      releaseMessageId,
      actor,
      semanticDecision,
    }));
    if (released.approved && !released.idempotent) {
      try { this.platform.room?.closeTaskPrompts?.(roomId, task.id, { reason: '用户已在对话中确认放行' }); } catch {}
      notifyTaskState(this.platform, roomId, task.id);
    }
    return released;
  }

  async verifyNaturalLanguageReleaseAsync({ roomId, task, releaseMessageId, actor = null } = {}) {
    const prep = await this.prepareNaturalLanguageReleaseAsync({ roomId, task, releaseMessageId, actor });
    if (!prep.approved) return prep;
    return this.verifyNaturalLanguageRelease({ roomId, task, releaseMessageId, actor });
  }

  findLockedGateForRoom(roomId, taskId = null) {
    if (!roomId) return null;
    const all = this.rawForRoom(roomId);
    if (!all.length) return null;
    if (taskId) {
      const exact = all.find(t => t.id === taskId && t.gate?.locked);
      if (exact) return exact;
    }
    return all.find(t => t.gate?.locked) || null;
  }

  appendMilestone(task, text, kind = 'progress') {
    const cleaned = cleanText(text, 120);
    if (!cleaned) return Array.isArray(task.milestones) ? task.milestones : [];
    const list = Array.isArray(task.milestones) ? [...task.milestones] : [];
    if (list.at(-1)?.text === cleaned) return list;
    list.push({ id: randomUUID().slice(0, 8), text: cleaned, kind, at: new Date().toISOString() });
    if (list.length > MAX_MILESTONES) list.splice(0, list.length - MAX_MILESTONES);
    return list;
  }

  enqueueStewardEvent(room, stewardId, payload) {
    if (!room || !stewardId) return null;
    const bot = this.platform.store.get('platform-bots', stewardId);
    if (!bot || bot.enabled === false || bot.archivedAt) return null;
    const nowIso = new Date().toISOString();
    const event = this.platform.store.save('platform-events', {
      ...payload,
      kind: 'event',
      author: { kind: 'platform', id: 'platform' },
      bot_id: stewardId,
      space: { kind: 'room', id: room.id },
      roomId: room.id,
      time: nowIso,
    });
    this.platform.deliveries.enqueue(
      stewardId,
      event,
      [{ id: keyOf('task_steward', payload.task_id || room.id, payload.type), revision: payload.revision || 1, kind: payload.type }],
      [],
    );
    return event;
  }

  escalateToSteward(roomId, { kind = 'scope_change', task_id = null, summary = '', guidance = '' } = {}) {
    const room = this.platform.store.get('rooms', roomId);
    if (!room || room.archivedAt) return null;
    const task = task_id ? this.get(task_id) : null;
    const stewardId = this.stewardBotId(room, task);
    if (!stewardId) return null;
    const cleanSummary = cleanText(summary, 280);
    if (!cleanSummary) return null;
    const defaultGuidance = `任务专属快读升级了一项需要群主裁决的大变更（${kind}）：${cleanSummary}。请核对全群上下文后决定是否调用 update_task 新建/调整顶层目标、增量更新宏观阶段、锁定/解锁门控或统一收官结案。`;
    const ev = this.enqueueStewardEvent(room, stewardId, {
      id: keyOf('task.escalation', roomId, task?.id || 'room', kind, Date.now()),
      type: 'task.escalation',
      escalation_kind: kind,
      ...(task ? { task_id: task.id, task_title: task.title } : {}),
      summary: cleanSummary,
      revision: (task?.revision ?? 0) + 1,
      guidance: cleanText(guidance || defaultGuidance, 420),
    });
    if (ev) this.platform.runtime?.wake?.();
    return ev;
  }

  // Whitelisted minor updates applied directly by TaskObserver (never edits title, never wipes stages, never touches gate)
  recordObserverUpdate(roomId, taskId, { live_summary = null, milestone = null, step_updates = null, complete_solo_task = false, expected_revision = null } = {}) {
    const task = this.get(taskId);
    if (!task || task.room_id !== roomId || ['completed', 'cancelled'].includes(task.status)) return null;
    const patch = observerPatch(this, task, { live_summary, milestone, step_updates, complete_solo_task, expected_revision });
    if (!patch) return task;
    const saved = this.platform.store.save(taskRecords, patch);
    if (saved.status === 'completed') {
      this.archiveTaskCase(saved, { reason: 'observer_completed', terminalStatus: 'completed' });
      this.closeAlertOpenQuestions(saved, 'task_completed');
      try { this.platform.room?.closeTaskPrompts?.(roomId, saved.id, { reason: '任务已完成' }); } catch {}
      try { this.platform.nerves?.noteTaskDelivered?.(saved); } catch {}
    }
    notifyTaskState(this.platform, roomId, task.id);
    return saved;
  }

  update(args, context) {
    const roomId = idOf(args.room, 'room');
    const room = this.platform.store.get('rooms', roomId);
    if (!room) reject('room_not_found', 'Room not found', 404);
    if (room.archivedAt) reject('room_archived', 'Cannot update tasks in an archived Room', 409);
    if (context.actor.kind === 'bot' && !room.members.includes(context.actor.id)) {
      reject('room_forbidden', 'Room membership is required to update Room tasks', 403);
    }

    const explicitId = typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : null;
    const isReopeningWithFeedback = Boolean(
      (typeof args.reopen_reason === 'string' && args.reopen_reason.trim())
      || (typeof args.rejection_reason === 'string' && args.rejection_reason.trim())
      || (typeof args.rejected_artifact_version === 'string' && args.rejected_artifact_version.trim()),
    );
    let existing = explicitId ? this.get(explicitId) : null;
    if (explicitId && (!existing || existing.room_id !== roomId)) {
      const archivedCase = this.findArchivedTaskCase(roomId, explicitId);
      if (archivedCase) {
        if (isReopeningWithFeedback) {
          // #20: When the user rejects a recently completed deliverable on the very next turn (after recordUserReply archived+removed the completed task),
          // allow reopening the original task cleanly instead of rejecting with task_already_completed!
          const nowIsoReopen = new Date().toISOString();
          existing = {
            id: archivedCase.goal_id || explicitId,
            room_id: roomId,
            title: archivedCase.title || args.title || '重新打开的任务',
            intent: archivedCase.intent || 'execute',
            done_criteria: archivedCase.done_criteria || '',
            goal_revision: archivedCase.goal_revision || 1,
            source_kind: archivedCase.source_kind || 'user',
            active_constraints: Array.isArray(archivedCase.active_constraints) ? archivedCase.active_constraints : [],
            constraint_changes: Array.isArray(archivedCase.constraint_changes) ? archivedCase.constraint_changes : [],
            status: 'active',
            gate: null,
            owner_bot_id: archivedCase.owner_bot_id || (context.actor.kind === 'bot' ? context.actor.id : room.lead_bot_id || null),
            origin_message_id: archivedCase.origin_message_id || archivedCase.goal_origin_message_id || null,
            goal_origin_message_id: archivedCase.goal_origin_message_id || archivedCase.origin_message_id || null,
            original_request_snapshot: archivedCase.original_request_snapshot || null,
            session_ids: Array.isArray(archivedCase.session_ids) ? archivedCase.session_ids : [],
            // #11: Restore archived steps from `steps_snapshot` (the field saved by archiveWorkCase) so reopening preserves prior stages & ownership!
            steps: Array.isArray(archivedCase.steps_snapshot) && archivedCase.steps_snapshot.length
              ? archivedCase.steps_snapshot.map(s => ({ ...s }))
              : (Array.isArray(archivedCase.steps) ? archivedCase.steps.map(s => ({ ...s })) : []),
            milestones: Array.isArray(archivedCase.milestones) ? archivedCase.milestones : [],
            revision: (archivedCase.revision || 1),
            created_at: archivedCase.created_at || nowIsoReopen,
            updated_at: nowIsoReopen,
          };
        } else {
          reject(
            'task_already_completed',
            `目标「${archivedCase.title || explicitId}」已结案归档，不再接受修改；若因用户否决某版需重开，请附带 reopen_reason / rejection_reason / rejected_artifact_version；若开启全新交付请不传旧 task_id。`,
            409,
            { archived_task_id: archivedCase.goal_id || explicitId, terminal_status: archivedCase.terminal_status || 'completed' },
          );
        }
      } else {
        reject('task_not_found', `Task not found in this Room: ${explicitId}`, 404);
      }
    }

    const isSteward = this.isStewardActor(room, context.actor, existing);

    if (!isSteward && context.actor.kind === 'bot') {
      return proposeTaskChange(this, roomId, existing, args, context.actor);
    }
    if (args.clear === true) return clearTasks(this, roomId, existing, context.actor);
    if (!existing && context.actor.kind === 'bot') {
      existing = matchExistingGoal(args, this.rawForRoom(roomId));
    }

    const nowIso = new Date().toISOString();
    const isCreating = !existing;
    if (isCreating && !args.title) {
      reject('invalid_task', 'Creating a Room task requires a non-empty title');
    }

    // Evidence consumption stays within the caller's transaction, before the dependent plan is validated.
    const { actor } = context;
    let unlocked = isCreating ? releasePriorGate(this, args, roomId, actor) : null;
    const details = taskDetails(this, args, room, actor, existing);
    if (existing?.gate?.locked && actor.kind === 'bot' && args.release_message_id) {
      unlocked = releaseExistingGate(this, args, roomId, existing, actor);
      existing = this.get(existing.id) || existing;
    }

    const plan = taskPlan(args, existing, {
      ...details, actor, room, nowIso, hasLiveSessions: task => this.taskHasLiveSessions(task),
    });
    // #20: Block Bots from closing a task while an active unresolved contested/user-objected proposal for this goal exists (ignoring superseded stop_epoch proposals).
    if (plan.status === 'completed' && actor.kind === 'bot' && existing?.id && this.platform.cognitionStore?.listDecisions) {
      const liveStopEpoch = this.platform.deliveries?.roomStopEpoch?.(roomId);
      const contestedForTask = this.platform.cognitionStore.listDecisions({ room_id: roomId, goal_id: existing.id, limit: null })
        .find(d => {
          if (!d || d.decision_type !== 'proposal') return false;
          if (Number.isSafeInteger(liveStopEpoch) && Number.isSafeInteger(d.stop_epoch) && d.stop_epoch < liveStopEpoch) return false;
          const hasUnresolvedUserObj = (d.objections || []).some(o => !o.resolved && o.actor_kind === 'user');
          return d.proposal_status === 'contested' || hasUnresolvedUserObj;
        });
      if (contestedForTask) {
        reject(
          'proposal_contested',
          `目标「${existing.title}」仍存在未解决的方向异议（${contestedForTask.ai_introduced_choice}），暂不可直接结案；请先消解异议或取得用户拍板后再完成。`,
          409,
          { proposal_id: contestedForTask.id, objections: (contestedForTask.objections || []).filter(o => !o.resolved) },
        );
      }
    }
    if (plan.status === 'cancelled' && existing) {
      void this.cancel(roomId, existing.id, context.actor).catch(() => {});
      return { room_id: roomId, task_id: existing.id, cancelled: true, task: null };
    }

    const { record, goalScopeChanged } = taskChange({
      args, existing, details, plan, actor, roomId, nowIso,
      appendMilestone: (task, text, kind) => this.appendMilestone(task, text, kind),
    });
    const saved = this.platform.store.save(taskRecords, record);
    notifyTaskChange(this, saved, existing, goalScopeChanged, unlocked, args);
    notifyTaskState(this.platform, roomId, record.id);
    const view = this.view(saved);
    return plan.status === 'completed' ? completionView(this, roomId, record.id, view) : view;
  }

  findIdleWaitingTasks(roomId, excludeTaskId = null) {
    return this.rawForRoom(roomId)
      .filter(t => t.id !== excludeTaskId && t.status === 'waiting' && !t.gate?.locked && !this.taskHasLiveSessions(t))
      .map(t => ({ id: t.id.slice(0, 8), title: t.title, waiting_reason: t.waiting_reason || null }));
  }

  approveGate(roomId, taskId, actor = { kind: 'user', id: 'user' }, {
    gate_id = null,
    goal_revision = null,
    revision = null,
    stage_id = null,
    source_message_id = null,
  } = {}) {
    if (!actor || actor.kind !== 'user') {
      reject('gate_approval_forbidden', 'Only the user can directly approve a stage gate', 403);
    }
    const room = this.platform.store.get('rooms', roomId);
    if (!room) reject('room_not_found', 'Room not found', 404);
    const nowIso = new Date().toISOString();
    const { saved, cur, nextGate } = this.platform.store.transaction(() => {
      const task = taskId ? this.get(taskId) : this.rawForRoom(roomId).find(t => t.gate?.locked);
      const versions = { gate_id, goal_revision, revision, stage_id, source_message_id };
      return approveInTransaction(this.platform.store, task, roomId, actor, versions, nowIso);
    });
    try { this.platform.room?.closeTaskPrompts?.(roomId, saved.id, { reason: '用户已批准放行下一阶段' }); } catch {}
    const stewardId = this.stewardBotId(room, saved);
    if (stewardId) {
      this.enqueueStewardEvent(room, stewardId, {
        id: keyOf('goal.gate_approved', saved.id, saved.revision),
        type: 'goal.gate_approved',
        task_id: saved.id,
        task_title: saved.title,
        goal_revision: saved.goal_revision || 1,
        gate: nextGate,
        revision: saved.revision,
        guidance: `用户已在面板批准放行目标「${saved.title}」的阶段门禁${nextGate.total ? `（当前进度 ${cur}/${nextGate.total}）` : ''}。请立即推进下一阶段工作。`,
      });
      this.platform.runtime?.wake?.();
    }
    notifyTaskState(this.platform, roomId, saved.id);
    return {
      room_id: roomId,
      task: this.view(saved),
      work_state: this.buildWorkState(roomId, { actor }),
    };
  }

  bindSession(session, explicitTaskId = null) {
    const match = sessionTask(this, session, explicitTaskId);
    if (!match) return null;
    const { roomId, task } = match;
    const nowIso = new Date().toISOString();
    const sessionIds = Array.isArray(task.session_ids) ? [...task.session_ids] : [];
    if (!sessionIds.includes(session.id)) sessionIds.push(session.id);
    this.platform.store.save(taskRecords, {
      id: task.id,
      session_ids: sessionIds,
      audit_count: 0,
      last_audit_at: null,
      stalled: false,
      stall_reason: null,
      last_progress_at: nowIso,
      updated_at: nowIso,
    });
    notifyTaskState(this.platform, roomId, task.id);
    return task.id;
  }

  resolveMessageTask(roomId, botId, { explicitTaskId = null, originMessageId = null, mentions = [] } = {}) {
    return matchMessageTask(this, roomId, botId, explicitTaskId, originMessageId, mentions);
  }

  recordHandoffActivity(taskId, message) {
    const task = this.get(taskId);
    if (!task) return;
    if (['completed', 'cancelled'].includes(task.status)) {
      this.platform.emit('room', { id: task.room_id });
      return;
    }
    const nowIso = new Date().toISOString();
    this.platform.store.save(taskRecords, {
      id: task.id,
      last_progress_at: nowIso,
      updated_at: nowIso,
    });
    this.platform.runtime?.taskObserver?.onHandoff?.(task.room_id, task.id, message);
    notifyTaskState(this.platform, task.room_id, task.id);
  }

  onSessionStateChange(sessionId, status, meta = {}) {
    const sess = this.platform.store.get('platform-sessions', sessionId);
    if (sess?.internal_deep_discuss === true) return;
    const task = this.findBySession(sessionId);
    if (!task) return;
    if (['completed', 'cancelled'].includes(task.status)) return;
    const patch = sessionChange(this, task, sessionId, status, meta);
    this.platform.store.save(taskRecords, patch);
    notifyTaskState(this.platform, task.room_id, task.id);
  }

  recordObserverPanel(taskId, { live_summary = null, milestone = null } = {}) {
    const task = this.get(taskId);
    if (!task) return null;
    return this.recordObserverUpdate(task.room_id, task.id, { live_summary, milestone });
  }

  deliverTaskAlert(taskId, alert, { sessionId = null } = {}) {
    const task = this.get(taskId);
    if (!task || ['completed', 'cancelled'].includes(task.status)) return null;
    const room = this.platform.store.get('rooms', task.room_id);
    if (!room || room.archivedAt) return null;
    return publishAlert(this, task, room, alert, sessionId);
  }

  closeAlertOpenQuestions(task, reason = 'alert_resolved') {
    if (!task || !this.platform.cognitionStore?.resolveOpenQuestion) return;
    const ids = new Set([
      ...(Array.isArray(task.alert_open_question_ids) ? task.alert_open_question_ids : []),
      ...(task.alert?.open_question_id ? [task.alert.open_question_id] : []),
    ]);
    for (const oqId of ids) {
      if (!oqId) continue;
      try { this.platform.cognitionStore.resolveOpenQuestion(oqId, { reason }); } catch {}
    }
  }

  resolveAlert(taskId) {
    const task = this.get(taskId);
    if (!task?.alert || task.alert.resolved) return;
    this.platform.store.save(taskRecords, {
      id: task.id,
      alert: { ...task.alert, resolved: true, resolved_at: new Date().toISOString() },
      updated_at: new Date().toISOString(),
    });
    if (task.alert.open_question_id) {
      try { this.platform.cognitionStore?.resolveOpenQuestion?.(task.alert.open_question_id, { reason: 'alert_resolved' }); } catch {}
    }
    notifyTaskState(this.platform, task.room_id, task.id);
  }

  // User reply records observational fact only (NEVER auto-unlocks locked stage gates!)
  // Archives completed/cancelled tasks into WorkCase BEFORE removal.
  onUserMessage(roomId, taskId = null, { isPromptResponse = false, messageId = null } = {}) {
    const nowIso = new Date().toISOString();
    const roomTasks = this.rawForRoom(roomId);
    if (!roomTasks.length) {
      notifyTaskState(this.platform, roomId);
      return;
    }
    const changed = recordUserReply(this, roomId, roomTasks, { taskId, isPromptResponse, messageId, nowIso });
    // Always emit so independent work_state.open_prompts refreshes immediately when user answers a prompt!
    notifyTaskState(this.platform, roomId, taskId);
    return changed;
  }

  // BUG-LT-21 root fix: Prompts are conversation-level overlays (work_state.open_prompts), NEVER mutate goal status to disposable waiting!
  onAwaitingUser(roomId, _reason = '', { taskId = null } = {}) {
    if (!roomId) return;
    const nowIso = new Date().toISOString();
    const target = taskId ? this.get(taskId) : null;
    if (target && target.room_id === roomId && target.status === 'active') {
      this.platform.store.save(taskRecords, {
        id: target.id,
        audit_count: 0,
        last_audit_at: null,
        stalled: false,
        stall_reason: null,
        last_progress_at: nowIso,
        updated_at: nowIso,
      });
    }
    notifyTaskState(this.platform, roomId, taskId);
  }

  onRoomActivity(roomId, kind = 'activity', taskId = null) {
    recordRoomActivity(this, roomId, kind, taskId);
  }

  noteDeterministicProgress(roomId, taskId, { sessionId = null, eventCount = 1, lastError = null, recovered = false } = {}) {
    if (!roomId || !taskId) return null;
    const task = this.get(taskId);
    if (!task || task.room_id !== roomId || !['active', 'waiting'].includes(task.status)) return null;
    const nowIso = new Date().toISOString();
    const prev = task.deterministic_progress && typeof task.deterministic_progress === 'object' ? task.deterministic_progress : {};
    const nextStats = {
      event_count: (prev.event_count || 0) + eventCount,
      last_session_id: sessionId || prev.last_session_id || null,
      last_activity_at: nowIso,
      ...(lastError ? { last_error: lastError } : recovered ? { last_error: null } : (prev.last_error ? { last_error: prev.last_error } : {})),
    };
    return this.platform.store.save(taskRecords, {
      id: task.id,
      last_progress_at: nowIso,
      deterministic_progress: nextStats,
    });
  }

  cancelSyncSubtree(roomId, taskId = null, _actor = { kind: 'user', id: 'user' }, { pauseWakeups = true, includeAllRoomSessions = false } = {}) {
    const all = this.rawForRoom(roomId);
    const targets = taskId ? all.filter(t => t.id === taskId) : all;
    if (!targets.length) return cancelWithoutGoals(this, roomId, taskId, all, pauseWakeups, includeAllRoomSessions);
    const scope = cancellationScope(this, roomId, all, targets, includeAllRoomSessions);
    for (const task of targets) {
      this.archiveTaskCase(task, { reason: 'cancelled', terminalStatus: 'cancelled' });
      try { this.platform.room?.closeTaskPrompts?.(roomId, task.id, { reason: '任务已取消' }); } catch {}
      try { this.platform.inferenceSpeed?.onTaskEnded?.(roomId, task.id, 'cancelled'); } catch {}
      this.platform.store.remove(taskRecords, task.id);
    }
    if (scope.roomNowEmptyOfActiveTasks) clearRoomTrack(this, roomId);
    this.platform.deliveries?.purgeTaskDeliveries?.(roomId, scope.cancelledIds, [...scope.sessionIds]);
    if (pauseWakeups) {
      this.platform.deliveries?.pauseRoomTimeWakeups?.(roomId, { taskIds: scope.cancelledIds, reason: 'task_cancelled' });
    }
    notifyTaskState(this.platform, roomId, taskId);
    return scope;
  }

  cancelAllForRoomSync(roomId, actor = { kind: 'user', id: 'user' }, options = {}) {
    return this.cancelSyncSubtree(roomId, null, actor, {
      pauseWakeups: options.pauseWakeups !== false,
      includeAllRoomSessions: true,
    });
  }

  async finishCancel(roomId, taskId = null, actor = { kind: 'user', id: 'user' }, syncResult) {
    const { stopPromises, stoppedSessions } = beginSessionStops(this.platform, roomId, actor, syncResult);
    await Promise.allSettled(stopPromises);
    this.platform.deliveries?.purgeTaskDeliveries?.(roomId, syncResult.cancelledIds, syncResult.sessionIds);
    this.platform.executions?.forceStopStaleRoomSessions?.(roomId, syncResult.sessionIds);
    notifyTaskState(this.platform, roomId, taskId);
    return {
      room_id: roomId,
      cancelled_task_ids: syncResult.cancelledIds,
      stopped_sessions: stoppedSessions,
      work_state: this.buildWorkState(roomId, { actor }),
    };
  }

  async cancel(roomId, taskId = null, actor = { kind: 'user', id: 'user' }) {
    const syncResult = this.cancelSyncSubtree(roomId, taskId, actor);
    return this.finishCancel(roomId, taskId, actor, syncResult);
  }

  async stop(roomId, taskId = null, actor = { kind: 'user', id: 'user' }) {
    return this.cancel(roomId, taskId, actor);
  }

  resume(roomId, taskId, actor = { kind: 'user', id: 'user' }, { goal_revision = null, revision = null } = {}) {
    const room = this.platform.store.get('rooms', roomId);
    if (!room) reject('room_not_found', 'Room not found', 404);
    const task = this.get(taskId);
    if (!task || task.room_id !== roomId) reject('task_not_found', 'Task not found in this Room', 404);
    const saved = resumeTask(this.platform, task, actor, goal_revision, revision);
    const stewardId = this.stewardBotId(room, saved);
    if (stewardId) {
      this.enqueueStewardEvent(room, stewardId, {
        id: keyOf('task.resume', saved.id, saved.revision),
        type: 'task.audit',
        task_id: saved.id,
        task_title: saved.title,
        revision: saved.revision,
        guidance: `用户点击了继续推进任务「${saved.title}」（task_id: ${saved.id.slice(0, 8)}），请立即恢复推进或分配对应成员继续执行。`,
      });
      this.platform.runtime?.wake?.();
    }
    notifyTaskState(this.platform, roomId, task.id);
    return { task: this.view(saved), work_state: this.buildWorkState(roomId, { actor }) };
  }

  remove(roomId, taskId = null) {
    const targets = taskId
      ? [this.get(taskId)].filter(t => t && t.room_id === roomId)
      : this.rawForRoom(roomId);
    if (!targets.length) return;
    this.platform.store.transaction(() => {
      for (const task of targets) {
        this.archiveTaskCase(task, {
          reason: 'removed',
          terminalStatus: ['completed', 'cancelled'].includes(task.status) ? task.status : 'removed',
        });
        this.platform.store.remove(taskRecords, task.id);
      }
    });
    for (const task of targets) {
      try { this.platform.inferenceSpeed?.onTaskEnded?.(roomId, task.id, 'removed'); } catch {}
    }
    if (!this.rawForRoom(roomId).length) clearRoomTrack(this, roomId);
    notifyTaskState(this.platform, roomId);
  }

  dismissWaiting(roomId, taskId = null) {
    return dismissWaitingTasks(this, roomId, taskId);
  }

  taskHasLiveSessions(task) {
    return this.liveSessionsForTask(task).length > 0;
  }

  roomHasPendingDeliveries(roomId) {
    return Boolean(this.pendingDelivery.get(roomId));
  }

  roomHasPendingTimeWakeup(roomId, task, nowMs) {
    return pendingTimeWakeup(this.platform.deliveries, roomId, task, nowMs);
  }

  latestTaskSessionFinishMs(task) {
    return latestSessionFinish(this.taskSessionTimes, task);
  }

  resolveTargetBot(room, task, step) {
    const candidates = [step?.owner, task.owner_bot_id, room.lead_bot_id];
    for (const id of candidates) {
      if (!id || id === 'user' || !room.members.includes(id)) continue;
      const bot = this.platform.store.get('platform-bots', id);
      if (bot && bot.enabled !== false && !bot.archivedAt) return bot;
    }
    return null;
  }

  taskHasPendingDeliveries(roomId, task) {
    return pendingTaskDelivery(this.roomPendingDeliveries, roomId, task);
  }

  tick() {
    if (this.platform.draining || !this.platform.runtime) return;
    this.ensureMigrated();
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const rows = this.watchdogTasks.all().map(r => JSON.parse(r.data));
    if (!rows.length) return;
    checkTaskWatchdog(this, rows, nowMs, nowIso);
  }
}
