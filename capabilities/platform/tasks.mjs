import { randomUUID } from 'node:crypto';
import { idOf, keyOf, reject } from './contract.mjs';
import { sessionRecords } from './executions.mjs';
import { cleanText } from './task-display.mjs';
import { emptyWorkSummary, summarizeRoomWork } from './task-work-summary.mjs';
import {
  createTaskQueries, migrateTaskRecords, queryLiveSessions, taskHandoffs, taskRecords,
} from './task-records.mjs';
import { compareTaskPriority, sessionViews, taskLiveness } from './task-activity.mjs';
import { currentActionableStep, taskPlan } from './task-plan.mjs';
import { approveInTransaction, consumeEvidence, evaluateRelease } from './task-gates.mjs';
import { observerPatch, proposeTaskChange, publishAlert } from './task-observer.mjs';
import {
  clearTasks, completionView, matchExistingGoal, notifyTaskChange, releaseExistingGate, releasePriorGate, taskChange, taskDetails,
} from './task-update.mjs';
import {
  matchMessageTask, notifyTaskState, recordRoomActivity, recordUserReply, sessionChange, sessionTask,
} from './task-events.mjs';
import {
  beginSessionStops, cancellationScope, cancelWithoutGoals, clearRoomTrack, dismissWaitingTasks, resumeTask,
} from './task-lifecycle.mjs';
import {
  checkTaskWatchdog, latestSessionFinish, pendingTaskDelivery, pendingTimeWakeup,
} from './task-watchdog.mjs';
import {
  syncTaskOutcomeToWorkCase, checkTaskCompletion,
} from './task-archive.mjs';
import { taskView, roomWorkItems } from './task-views.mjs';

export { taskRecords };

const MAX_MILESTONES = 12;
const GOVERNANCE_QUEUE_KIND = 'task-governance-queue';

export class TaskManager {
  constructor(platform) {
    this.platform = platform;
    this.migrated = false;
    Object.assign(this, createTaskQueries(platform.store.db));
    platform.store.db.exec(`CREATE INDEX IF NOT EXISTS task_governance_room_pending
      ON records(json_extract(data,'$.room_id'), created_at)
      WHERE kind='${GOVERNANCE_QUEUE_KIND}' AND json_extract(data,'$.status')='pending'`);
    this._pendingGovernanceByRoom = platform.store.db.prepare(`SELECT data FROM records
      WHERE kind='${GOVERNANCE_QUEUE_KIND}' AND json_extract(data,'$.status')='pending' AND json_extract(data,'$.room_id')=?
      ORDER BY created_at,rowid`);
  }

  ensureMigrated() {
    if (this.migrated || !this.platform?.store) return;
    try {
      migrateTaskRecords(this.platform.store, task => this.taskHasLiveSessions(task));
      this.migrated = true;
    } catch (err) {
      // Do NOT mark migrated=true on failure so subsequent calls can retry recovery.
      try { console.error('[tasks] migrateTaskRecords failed:', err?.message || err); } catch {}
    }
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

  listPendingGovernanceNotices(roomId) {
    if (!roomId) return [];
    return this._pendingGovernanceByRoom.all(roomId).map(row => JSON.parse(row.data));
  }

  listStagedProposals(roomId) {
    return this.listPendingGovernanceNotices(roomId);
  }

  enqueueGovernanceNotice(roomId, notice = {}, { notifySupervisor = true } = {}) {
    if (!roomId || !notice) return null;
    const nowIso = new Date().toISOString();
    const kind = notice.kind || 'proposal';
    const taskId = notice.task_id || null;
    const actorId = notice.actor_id || null;
    const summary = String(notice.summary || notice.live_summary || '').trim();
    // Deduplicate identical pending soft notices in place instead of stacking duplicate queue rows.
    if (!notice.id && (kind === 'proposal_soft_notice' || kind === 'soft_gate_bypass')) {
      const existing = this.listPendingGovernanceNotices(roomId).find(item =>
        item
        && item.kind === kind
        && (item.task_id || null) === taskId
        && (item.actor_id || null) === actorId
        && String(item.summary || item.live_summary || '').trim() === summary,
      );
      if (existing) {
        return this.platform.store.save(GOVERNANCE_QUEUE_KIND, {
          ...existing,
          ...notice,
          id: existing.id,
          room_id: roomId,
          kind,
          status: 'pending',
          count: (Number(existing.count) || 1) + 1,
          at: existing.at || nowIso,
          last_at: nowIso,
          updated_at: nowIso,
        });
      }
    }
    const id = String(notice.id || `gov_${randomUUID().slice(0, 12)}`);
    const record = this.platform.store.save(GOVERNANCE_QUEUE_KIND, {
      ...notice,
      id,
      room_id: roomId,
      kind,
      status: 'pending',
      at: notice.at || nowIso,
      updated_at: nowIso,
    });
    if (notifySupervisor) {
      try {
        this.platform.tensionSupervisor?.enqueueTrigger?.(roomId, {
          kind: 'task_governance_notice',
          anchor: `gov:${roomId}:${record.task_id || record.id}`,
          task_id: record.task_id || null,
          summary: String(record.summary || record.live_summary || `任务治理提醒 (${record.kind})`).slice(0, 260),
        }, { activate: false });
      } catch {}
    }
    return record;
  }

  ackGovernanceNotices(roomId, { ids = null, taskId = null, beforeIso = null, includeUnscoped = false, actor = null } = {}) {
    if (!roomId) return 0;
    const pending = this.listPendingGovernanceNotices(roomId);
    if (!pending.length) return 0;
    const idSet = Array.isArray(ids) && ids.length ? new Set(ids.map(v => String(v || '').trim()).filter(Boolean)) : null;
    const nowIso = new Date().toISOString();
    let acked = 0;
    for (const item of pending) {
      if (idSet) {
        if (!idSet.has(item.id)) continue;
      } else if (taskId) {
        // NEVER sweep room-wide unscoped proposals (task_id == null) when saving an unrelated existing task!
        if (!item.task_id && !includeUnscoped) continue;
        if (item.task_id && item.task_id !== taskId) continue;
        // Strict `<` comparison against caller's read-time snapshot (using last_at when deduplicated)
        // so notices arriving or refreshed during/at save are never swallowed!
        const latestAt = item.last_at || item.at;
        if (beforeIso && latestAt && String(latestAt) >= beforeIso) continue;
      } else if (!includeUnscoped) {
        continue;
      }
      this.platform.store.save(GOVERNANCE_QUEUE_KIND, {
        id: item.id,
        status: 'handled',
        handled_at: nowIso,
        handled_by: actor || null,
        updated_at: nowIso,
      });
      acked++;
    }
    return acked;
  }

  clearRoomGovernanceQueue(roomId) {
    if (!roomId) return 0;
    return this.ackGovernanceNotices(roomId, { includeUnscoped: true, actor: { kind: 'platform', id: 'room_clear' } });
  }

  stageProposal(roomId, proposal) {
    if (!roomId || !proposal) return proposal;
    const persisted = this.enqueueGovernanceNotice(roomId, {
      ...proposal,
      kind: proposal.kind || 'task_proposal',
    });

    const observer = this.platform.runtime?.taskObserver;
    const hasObserverModel = Boolean(this.platform.models?.resolveTaskObserver?.()?.id);
    if (observer?.onStagedProposal && hasObserverModel) {
      observer.onStagedProposal(roomId, persisted);
    } else if (proposal.requested_status === 'completed' || proposal.clear || proposal.title) {
      this.escalateToSteward(roomId, {
        kind: proposal.requested_status === 'completed' ? 'stage_ready' : 'scope_change',
        task_id: proposal.task_id || null,
        summary: `${proposal.bot_name} 提交了任务变更请求（${proposal.task_title || proposal.title || '当前目标'}：${proposal.requested_status || '更新'}）`,
      });
    }
    return persisted;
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

  listForRoom(roomId, { includeHiddenTerminal = false, maxRecentTerminal = 4 } = {}) {
    const raw = this.rawForRoom(roomId);
    if (!raw.length) return [];
    const selected = includeHiddenTerminal ? raw : (() => {
      const liveOrVisible = [];
      const hiddenTerminal = [];
      for (const task of raw) {
        if (!['completed', 'cancelled'].includes(task.status) || !task.panel_hidden_at) {
          liveOrVisible.push(task);
        } else {
          hiddenTerminal.push(task);
        }
      }
      if (!hiddenTerminal.length || maxRecentTerminal <= 0) return liveOrVisible;
      hiddenTerminal.sort((a, b) => String(b.terminal_at || b.updated_at || b.created_at || '')
        .localeCompare(String(a.terminal_at || a.updated_at || a.created_at || '')));
      return [...liveOrVisible, ...hiddenTerminal.slice(0, maxRecentTerminal)];
    })();
    const activities = this.platform.runtime?.roomActivities?.(roomId) || [];
    const activeTasks = raw.filter(t => t.status === 'active');
    return selected
      .map(task => this.view(task, activities, activeTasks))
      .filter(Boolean)
      .sort(compareTaskPriority);
  }

  view(taskOrId, roomActivities = null, activeTasks = null, activeSessions = null, precomputedPrompts = null) {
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
    return taskView(task, { sessionIds, sessions, liveness, steps, done, total, active, activeIndex }, {
      prompts: () => (Array.isArray(precomputedPrompts) ? precomputedPrompts : (this.platform.room?.listOpenPrompts?.(task.room_id) || [])),
      listHandoffs: (id, roomId) => this.listHandoffs(id, roomId),
    });
  }

  buildWorkState(roomId, context = { actor: { kind: 'user', id: 'user' } }, shared = null) {
    const room = this.platform.store.get('rooms', roomId);
    const stop_epoch = this.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;
    if (!room || room.archivedAt) {
      return { stop_epoch, tasks: [], open_prompts: [], live_executions: [], active_wakeups: [], summary: emptyWorkSummary() };
    }
    const activeSessions = shared?.activeSessions || null;
    const activities = shared?.activities || this.platform.runtime?.roomActivities?.(roomId, activeSessions) || [];
    const precomputedPrompts = shared?.openPromptsByRoom?.has(roomId)
      ? shared.openPromptsByRoom.get(roomId)
      : null;
    const raw = this.rawForRoom(roomId).filter(t => t.status !== 'cancelled' && !t.panel_hidden_at);
    const activeTasks = raw.filter(t => t.status === 'active');
    const tasks = raw
      .map(t => this.view(t, activities, activeTasks, activeSessions, precomputedPrompts))
      .filter(Boolean)
      .sort(compareTaskPriority);

    const { live_executions, open_prompts, active_wakeups, blocked_dispatches } = roomWorkItems(this.platform, roomId, context, shared);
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

  resolveTaskInRoom(roomId, explicitId) {
    if (!roomId || !explicitId) return null;
    const raw = String(explicitId).trim();
    if (!raw) return null;
    const direct = this.get(raw);
    if (direct && direct.room_id === roomId) return direct;
    if (raw.length < 6) return null;
    const lower = raw.toLowerCase();
    const matches = this.rawForRoom(roomId).filter(t => String(t.id).toLowerCase().startsWith(lower));
    return matches.length === 1 ? matches[0] : null;
  }

  hideFromPanel(roomId, taskId, nowIso = new Date().toISOString()) {
    const task = this.get(taskId);
    if (!task || task.room_id !== roomId || task.panel_hidden_at) return false;
    this.platform.store.save(taskRecords, {
      id: task.id,
      panel_hidden_at: nowIso,
      ...(['completed', 'cancelled'].includes(task.status) && !task.terminal_at ? { terminal_at: task.updated_at || nowIso } : {}),
    });
    if (!this.rawForRoom(roomId).some(t => ['active', 'waiting'].includes(t.status))) {
      clearRoomTrack(this, roomId);
    }
    notifyTaskState(this.platform, roomId, task.id);
    return true;
  }

  syncTaskOutcome(task, { terminalStatus = null } = {}) {
    return syncTaskOutcomeToWorkCase(this.platform, task, { terminalStatus });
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
    if (Array.isArray(patch.steps) && Array.isArray(task.steps)) {
      const prevById = new Map(task.steps.map(s => [s.id, s]));
      const changedSteps = saved.steps.filter(s => {
        const prev = prevById.get(s.id);
        return prev && prev.status !== s.status;
      });
      if (changedSteps.length) {
        try { this.platform.tensionSupervisor?.onTaskStageChanged?.(roomId, saved, changedSteps); } catch {}
      }
    }
    if (saved.status === 'completed') {
      this.syncTaskOutcome(saved, { terminalStatus: 'completed' });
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
    if (context.actor.kind === 'bot') {
      if (!room.members.includes(context.actor.id)) {
        reject('room_forbidden', 'Room membership is required to update Room tasks', 403);
      }
      const activeWorkRoom = context.session?.origin_room?.kind === 'room'
        ? context.session.origin_room.id
        : (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null);
      if (activeWorkRoom && activeWorkRoom !== roomId) {
        reject('room_forbidden', 'Cannot update tasks in another Room from the current working conversation', 403);
      }
    }

    const explicitId = typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : null;
    const isReopeningWithFeedback = Boolean(
      (typeof args.reopen_reason === 'string' && args.reopen_reason.trim())
      || (typeof args.rejection_reason === 'string' && args.rejection_reason.trim())
      || (typeof args.rejected_artifact_version === 'string' && args.rejected_artifact_version.trim()),
    );
    const isExplicitReopen = String(args.status || '').trim().toLowerCase() === 'active';
    let existing = explicitId ? this.resolveTaskInRoom(roomId, explicitId) : null;
    if (explicitId && !existing) {
      reject('task_not_found', `Task not found in this Room: ${explicitId}`, 404);
    }
    // Soft reopen: only switch a completed/cancelled task back to 'active' on explicit reopen or rework intent!
    // Pure metadata updates (e.g. live_summary, done_criteria) preserve the existing terminal status.
    const effectiveArgs = (existing && ['completed', 'cancelled'].includes(existing.status)
      && args.clear !== true && args.user_adopted !== true && !args.status
      && isReopeningWithFeedback)
      ? { ...args, status: 'active' }
      : args;

    const isSteward = this.isStewardActor(room, context.actor, existing);

    if (!isSteward && context.actor.kind === 'bot') {
      return proposeTaskChange(this, roomId, existing, effectiveArgs, context.actor);
    }
    if (effectiveArgs.clear === true) return clearTasks(this, roomId, existing, context.actor);
    if (!existing && context.actor.kind === 'bot') {
      existing = matchExistingGoal(effectiveArgs, this.rawForRoom(roomId));
    }

    const nowIso = new Date().toISOString();
    const isCreating = !existing;
    if (isCreating && !effectiveArgs.title) {
      reject('invalid_task', 'Creating a Room task requires a non-empty title');
    }

    // Evidence consumption stays within the caller's transaction, before the dependent plan is validated.
    const { actor } = context;
    let unlocked = isCreating ? releasePriorGate(this, effectiveArgs, roomId, actor) : null;
    const details = taskDetails(this, effectiveArgs, room, actor, existing);
    if (existing?.gate?.locked && actor.kind === 'bot' && effectiveArgs.release_message_id) {
      unlocked = releaseExistingGate(this, effectiveArgs, roomId, existing, actor);
      existing = this.get(existing.id) || existing;
    }

    const plan = taskPlan(effectiveArgs, existing, {
      ...details, actor, room, nowIso, hasLiveSessions: task => this.taskHasLiveSessions(task),
    });
    const unresolvedObjections = plan.status === 'completed'
      ? checkTaskCompletion(this.platform, roomId, existing, actor)
      : [];
    if (plan.status === 'cancelled' && existing) {
      void this.cancel(roomId, existing.id, context.actor).catch(() => {});
      return { room_id: roomId, task_id: existing.id, cancelled: true, task: null };
    }

    const { record, goalScopeChanged } = taskChange({
      args: effectiveArgs, existing, details, plan, actor, roomId, nowIso,
      appendMilestone: (task, text, kind) => this.appendMilestone(task, text, kind),
    });
    const saved = this.platform.store.save(taskRecords, record);
    // Ack ONLY explicit notice IDs or an explicit caller read-time snapshot (`ack_notices_before`),
    // and ALWAYS run ack BEFORE enqueueing new softNotices produced by this save!
    // Omitting ack_notice_ids or passing [] NEVER silently swallows unread governance notices.
    const explicitAckIds = Array.isArray(effectiveArgs.ack_notice_ids) && effectiveArgs.ack_notice_ids.length
      ? effectiveArgs.ack_notice_ids
      : null;
    const explicitAckBefore = typeof effectiveArgs.ack_notices_before === 'string' && effectiveArgs.ack_notices_before.trim()
      ? effectiveArgs.ack_notices_before.trim()
      : null;
    if (explicitAckIds) {
      this.ackGovernanceNotices(roomId, { ids: explicitAckIds, actor });
    } else if (explicitAckBefore && !isCreating) {
      this.ackGovernanceNotices(roomId, { taskId: saved.id, beforeIso: explicitAckBefore, actor });
    }
    // Persist any soft notices generated by Steward task updates into the unified governance queue.
    if (plan.softNotices?.length) {
      for (const sn of plan.softNotices) {
        this.enqueueGovernanceNotice(roomId, {
          kind: sn.code || 'soft_gate_notice',
          task_id: saved.id,
          task_title: saved.title,
          actor_id: actor?.id || null,
          summary: sn.message || sn.code,
        });
      }
    }
    notifyTaskChange(this, saved, existing, goalScopeChanged, unlocked, effectiveArgs, actor);
    notifyTaskState(this.platform, roomId, record.id);
    const view = this.view(saved);
    const enriched = {
      ...view,
      ...(plan.softNotices?.length ? { notices: plan.softNotices } : {}),
      ...(unresolvedObjections.length ? { unresolved_objections: unresolvedObjections } : {}),
    };
    return plan.status === 'completed' ? completionView(this, roomId, record.id, enriched) : enriched;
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
    if (session.engine && session.engine !== 'exec' && session.access !== 'read' && task.intent === 'execute') {
      try {
        this.platform.tensionSupervisor?.onGoalOrPlanChanged?.(roomId, task, { firstHeavyLaunch: true, sessionId: session.id });
      } catch {}
    }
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
    if (sess?.internal_deep_discuss === true || sess?.delivery_mode === 'silent') return;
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

  resolveAlert(taskId, { sessionId = null, kind = null, source = null, action = 'resolve', force = false } = {}) {
    const task = this.get(taskId);
    if (!task) return false;
    const pool = Array.isArray(task.active_alerts) && task.active_alerts.length
      ? task.active_alerts.map(a => ({ ...a }))
      : (task.alert && !task.alert.resolved ? [{ ...task.alert }] : []);
    const unresolved = pool.filter(a => a && !a.resolved);
    if (!unresolved.length) return false;

    const matches = a => {
      if (kind && a.kind !== kind) return false;
      if (source && a.source !== source) return false;
      return force
        ? (!sessionId || !a.target_session_id || a.target_session_id === sessionId)
        : (!a.target_session_id || (sessionId && a.target_session_id === sessionId));
    };
    const matched = unresolved.filter(matches);
    if (!matched.length) return false;

    const nowIso = new Date().toISOString();
    if (action === 'acknowledge' && !force) {
      const updatedAlerts = unresolved.map(a => (matches(a)
        ? { ...a, acknowledged_at: nowIso, ...(sessionId ? { acknowledged_session_id: sessionId } : {}) }
        : a));
      const displayAlert = updatedAlerts.at(-1) || task.alert;
      this.platform.store.save(taskRecords, {
        id: task.id,
        alert: displayAlert,
        active_alerts: updatedAlerts,
        updated_at: nowIso,
      });
      notifyTaskState(this.platform, task.room_id, task.id);
      return true;
    }

    const remaining = [];
    let lastResolved = null;
    for (const a of unresolved) {
      if (matches(a)) {
        lastResolved = { ...a, resolved: true, resolved_at: nowIso };
        if (a.open_question_id) {
          try { this.platform.cognitionStore?.resolveOpenQuestion?.(a.open_question_id, { reason: 'alert_resolved' }); } catch {}
        }
      } else {
        remaining.push(a);
      }
    }
    this.platform.store.save(taskRecords, {
      id: task.id,
      alert: remaining.at(-1) || lastResolved || task.alert,
      active_alerts: remaining,
      updated_at: nowIso,
    });
    notifyTaskState(this.platform, task.room_id, task.id);
    return true;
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
    const nowIso = new Date().toISOString();
    // When cancelling the entire room, hide any unhidden completed cards without turning completed history into cancelled!
    if (!taskId) {
      for (const item of all) {
        if (item.status === 'completed' && !item.panel_hidden_at) {
          this.platform.store.save(taskRecords, { id: item.id, panel_hidden_at: nowIso });
        }
      }
    }
    const targets = taskId
      ? all.filter(t => t.id === taskId && !['completed', 'cancelled'].includes(t.status))
      : all.filter(t => ['active', 'waiting'].includes(t.status));
    if (!targets.length) return cancelWithoutGoals(this, roomId, taskId, all, pauseWakeups, includeAllRoomSessions);
    const scope = cancellationScope(this, roomId, all, targets, includeAllRoomSessions);
    for (const task of targets) {
      const saved = this.platform.store.save(taskRecords, {
        id: task.id,
        status: 'cancelled',
        status_label: null,
        gate: null,
        alert: null,
        waiting_reason: null,
        terminal_at: task.terminal_at || nowIso,
        panel_hidden_at: task.panel_hidden_at || nowIso,
        revision: (task.revision ?? 0) + 1,
        updated_at: nowIso,
        updated_by: _actor,
      });
      this.syncTaskOutcome(saved, { terminalStatus: 'cancelled' });
      try { this.platform.room?.closeTaskPrompts?.(roomId, task.id, { reason: '任务已取消' }); } catch {}
      try { this.platform.inferenceSpeed?.onTaskEnded?.(roomId, task.id, 'cancelled'); } catch {}
      try { this.platform.tensionSupervisor?.onTaskStopped?.(roomId, task.id); } catch {}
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

  remove(roomId, taskId = null, { hardDelete = false } = {}) {
    const targets = taskId
      ? [this.get(taskId)].filter(t => t && t.room_id === roomId)
      : this.rawForRoom(roomId);
    if (!targets.length) return;
    const nowIso = new Date().toISOString();
    const cancelledTargets = [];
    this.platform.store.transaction(() => {
      for (const task of targets) {
        if (hardDelete) {
          this.platform.store.remove(taskRecords, task.id);
          continue;
        }
        if (['completed', 'cancelled'].includes(task.status)) {
          if (!task.panel_hidden_at || !task.terminal_at) {
            this.platform.store.save(taskRecords, {
              id: task.id,
              terminal_at: task.terminal_at || task.updated_at || nowIso,
              panel_hidden_at: task.panel_hidden_at || nowIso,
            });
          }
          continue;
        }
        const saved = this.platform.store.save(taskRecords, {
          id: task.id,
          status: 'cancelled',
          status_label: null,
          gate: null,
          alert: null,
          waiting_reason: null,
          terminal_at: nowIso,
          panel_hidden_at: nowIso,
          revision: (task.revision ?? 0) + 1,
          updated_at: nowIso,
        });
        cancelledTargets.push(saved);
      }
    });
    for (const task of cancelledTargets) {
      this.syncTaskOutcome(task, { terminalStatus: 'cancelled' });
      try { this.platform.inferenceSpeed?.onTaskEnded?.(roomId, task.id, 'cancelled'); } catch {}
      try { this.platform.tensionSupervisor?.onTaskStopped?.(roomId, task.id); } catch {}
    }
    if (!this.rawForRoom(roomId).some(t => ['active', 'waiting'].includes(t.status))) {
      clearRoomTrack(this, roomId);
    }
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
    return pendingTaskDelivery(this.roomPendingDeliveries, roomId, task, this.platform);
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
