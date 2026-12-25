import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { groupLeadRole, isBuiltinSystemRoom, summonHubRoomId } from '../bot-management/roles.mjs';
import { keyOf, reject } from './contract.mjs';

export const supervisorRecords = 'tension-supervisors';
export const supervisorWatchRecords = 'tension-watches';
export const modelPolicyLeaseRecords = 'model-policy-leases';

const ROUTE_KICKOFF_DEBOUNCE_MS = 45_000;
const REVIEW_MIN_GAP_MS = 180_000;
const STAGNATION_CHECK_INTERVAL_MS = 25 * 60_000;
const USER_ROOM_MSG_COALESCE_MS = 90_000;
const OFFLINE_CARD_COOLDOWN_MS = 30 * 60_000;
const MAX_INLINE_DIRECTIVE_CHARS = 12_000;
const LIVE_SESSION_STATUSES = new Set(['opening', 'running', 'submitted', 'waiting', 'queued', 'needs_input', 'awaiting_input']);
const TERMINAL_OP_STATUSES = new Set(['completed', 'failed', 'stopped', 'cancelled', 'timed_out', 'timeout', 'quota_exhausted', 'not_submitted', 'unsupported']);

function cleanStr(value, maxLen = 600) {
  if (typeof value !== 'string') return '';
  const trimmed = value.replace(/\r\n/g, '\n').trim();
  return trimmed.length <= maxLen ? trimmed : trimmed.slice(0, maxLen);
}

function parsePositiveInt(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

function parseIsoMs(iso) {
  if (!iso || typeof iso !== 'string') return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function preserveDirectiveText(dataRoot, idTag, raw) {
  const text = typeof raw === 'string' ? raw.replace(/\r\n/g, '\n').trim() : '';
  if (!text) return { text: '' };
  if (text.length <= MAX_INLINE_DIRECTIVE_CHARS || !dataRoot) return { text };
  try {
    const dir = join(dataRoot, 'capabilities', 'tool-spills');
    mkdirSync(dir, { recursive: true });
    const filePath = join(dir, `supervisor-directive-${String(idTag || randomUUID().slice(0, 8)).replace(/[^a-zA-Z0-9_.-]/g, '_')}.txt`);
    writeFileSync(filePath, text, 'utf8');
    return {
      text: `${text.slice(0, 1200)}\n[完整原文已落盘（共 ${text.length} 字符）：${filePath}]`,
      text_file: filePath,
      text_total_chars: text.length,
    };
  } catch {
    return { text };
  }
}

export class TensionSupervisorService {
  constructor(platform) {
    this.platform = platform;
    this.store = platform.store;
    this.emit = platform.emit || (() => {});
    this.lastTickMs = 0;
    this.debounceReadyAt = new Map(); // roomId -> earliest readyAtMs
    this.retryBackoffUntil = new Map(); // roomId -> timestampMs
    this.retryCounts = new Map(); // roomId -> consecutive failures
    this.lastOfflineCardAt = new Map(); // roomId -> timestampMs
  }

  getRecord(roomId) {
    if (!roomId) return null;
    return this.store.get(supervisorRecords, roomId) || null;
  }

  ensureRecord(roomId) {
    const existing = this.getRecord(roomId);
    if (existing) return existing;
    const nowIso = new Date().toISOString();
    const stopEpoch = this.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;
    return this.store.save(supervisorRecords, {
      id: roomId,
      room_id: roomId,
      status: 'dormant',
      manual_override: null,
      stop_epoch_seen: stopEpoch,
      activated_at: null,
      last_review_at: null,
      last_correction_at: null,
      last_correction_msg_id: null,
      next_check_at: null,
      next_check_reason: null,
      pending_triggers: [],
      ledger: {
        summary: '',
        open_concerns: [],
        rejected_routes: [],
        user_directives: [],
        reviewed_goal_revisions: {},
        last_verdict: null,
        updated_at: nowIso,
      },
      created_at: nowIso,
      updated_at: nowIso,
    });
  }

  isEligibleRoom(roomId, { allowFocusIfExplicit = false } = {}) {
    if (!roomId || isBuiltinSystemRoom(roomId)) return false;
    const room = this.store.get('rooms', roomId);
    if (!room || room.mode !== 'group' || room.archivedAt) return false;
    const rec = this.getRecord(roomId);
    if (rec?.manual_override === 'off') return false;
    if (rec?.manual_override === 'on' || allowFocusIfExplicit) return true;
    return (room.room_lifecycle || 'project') === 'project';
  }

  listWatches(roomId, { status = 'open' } = {}) {
    const all = this.store.list(supervisorWatchRecords) || [];
    return all.filter(w => {
      if (!w) return false;
      if (roomId && w.room_id !== roomId) return false;
      if (status && w.status !== status) return false;
      return true;
    });
  }

  enqueueTrigger(roomId, trigger, {
    activate = true,
    allowFocusIfExplicit = false,
    debounceMs = 0,
    urgent = false,
  } = {}) {
    if (!roomId || !trigger || this.platform.draining) return null;
    if (!this.isEligibleRoom(roomId, { allowFocusIfExplicit })) return null;
    const isHubOrigin = trigger.from_hub === true || trigger.kind === 'hub_user_directive' || trigger.kind === 'hub_decision_reply';
    const stopped = this.platform.deliveries?.isRoomStopped?.(roomId);
    if (stopped && !isHubOrigin) {
      return null;
    }
    const rec = this.ensureRecord(roomId);
    if (rec.manual_override === 'off' && trigger.kind !== 'hub_user_directive') return null;
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const stopEpoch = this.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;

    const prevPending = Array.isArray(rec.pending_triggers) ? rec.pending_triggers : [];
    const anchor = trigger.anchor || `${trigger.kind}:${trigger.task_id || ''}:${trigger.operation_id || ''}:${trigger.alert_id || ''}:${trigger.message_id || ''}`;
    const entry = {
      id: trigger.id || `trig_${randomUUID().slice(0, 10)}`,
      kind: String(trigger.kind || 'signal'),
      anchor,
      state: 'pending',
      at: nowIso,
      stop_epoch: stopEpoch,
      ...(trigger.task_id ? { task_id: trigger.task_id } : {}),
      ...(Number.isSafeInteger(trigger.goal_revision) ? { goal_revision: trigger.goal_revision } : {}),
      ...(trigger.operation_id ? { operation_id: trigger.operation_id } : {}),
      ...(trigger.session_id ? { session_id: trigger.session_id } : {}),
      ...(trigger.artifact_result_id ? { artifact_result_id: trigger.artifact_result_id } : {}),
      ...(Number.isSafeInteger(trigger.artifact_revision) ? { artifact_revision: trigger.artifact_revision } : {}),
      ...(trigger.alert_id ? { alert_id: trigger.alert_id } : {}),
      ...(trigger.message_id ? { message_id: trigger.message_id } : {}),
      ...(trigger.hub_message_id ? { hub_message_id: trigger.hub_message_id } : {}),
      ...(trigger.policy_lease_key ? { policy_lease_key: trigger.policy_lease_key } : {}),
      ...(Array.isArray(trigger.allowed_policy_actions) && trigger.allowed_policy_actions.length
        ? { allowed_policy_actions: trigger.allowed_policy_actions }
        : {}),
      ...(trigger.watch_id ? { watch_id: trigger.watch_id } : {}),
      ...(Array.isArray(trigger.watch_ids) && trigger.watch_ids.length ? { watch_ids: trigger.watch_ids } : {}),
      ...(isHubOrigin ? { from_hub: true } : {}),
      ...(stopped || trigger.read_only_stopped === true ? { read_only_stopped: true } : {}),
      ...(trigger.go_dormant_after ? { go_dormant_after: true } : {}),
      ...(trigger.decision_id ? { decision_id: trigger.decision_id } : {}),
      ...(trigger.text_file ? { text_file: trigger.text_file, text_total_chars: trigger.text_total_chars } : {}),
      ...(Number.isSafeInteger(trigger.recheck_count) ? { recheck_count: trigger.recheck_count } : {}),
      ...(trigger.urgent || urgent ? { urgent: true } : {}),
      summary: typeof trigger.summary === 'string' ? trigger.summary.trim() : '',
    };

    const matchingInFlight = prevPending.find(t =>
      t && t.state === 'in_flight' && t.anchor === anchor && (t.from_hub || (t.stop_epoch ?? 0) === stopEpoch),
    );
    if (matchingInFlight && (!entry.message_id || matchingInFlight.message_id === entry.message_id)) {
      // Do not overwrite an in_flight trigger or enqueue a duplicate for the same anchor unless a newer distinct message arrived.
      return rec;
    }

    const filtered = prevPending.filter(t => {
      if (!t) return false;
      if (!t.from_hub && (t.stop_epoch ?? 0) !== stopEpoch) return false;
      // Preserve all in_flight triggers so ackTriggers always reconciles cleanly; deduplicate pending entries sharing anchor.
      if (t.state === 'in_flight') return true;
      return t.anchor !== anchor;
    });
    // Never silently drop critical or in_flight triggers; trim only older routine signals if queue > 32.
    let nextPending = [...filtered, entry];
    if (nextPending.length > 32) {
      const keep = [];
      const routine = [];
      for (const item of nextPending) {
        if (item.state === 'in_flight' || item.from_hub || item.watch_id || item.watch_ids?.length || item.kind === 'route_kickoff' || item.kind === 'normal_completion_audit') {
          keep.push(item);
        } else {
          routine.push(item);
        }
      }
      nextPending = [...keep, ...routine.slice(-Math.max(4, 32 - keep.length))];
    }

    const nextStatus = (activate && !this.platform.deliveries?.isRoomStopped?.(roomId)) ? 'active' : rec.status;
    const saved = this.store.save(supervisorRecords, {
      id: roomId,
      status: nextStatus,
      stop_epoch_seen: stopEpoch,
      ...(nextStatus === 'active' && !rec.activated_at ? { activated_at: nowIso } : {}),
      pending_triggers: nextPending,
      updated_at: nowIso,
    });

    if (urgent || isHubOrigin) {
      this.debounceReadyAt.delete(roomId);
      if (!isHubOrigin) this.retryBackoffUntil.delete(roomId);
      this.dispatchRoomIfReady(roomId, nowMs, { bypassGap: true });
    } else if (debounceMs > 0) {
      // Preserve the EARLIER readyAt so continuous incoming messages can NEVER starve an earlier route_kickoff!
      const readyAt = nowMs + debounceMs;
      const curReady = this.debounceReadyAt.get(roomId);
      if (curReady == null || readyAt < curReady) this.debounceReadyAt.set(roomId, readyAt);
    }
    return saved;
  }

  markTriggersInFlight(roomId, triggerIds) {
    const rec = this.getRecord(roomId);
    if (!rec || !Array.isArray(rec.pending_triggers)) return;
    const idSet = new Set(triggerIds);
    const nowIso = new Date().toISOString();
    const next = rec.pending_triggers.map(t => (t && idSet.has(t.id) ? { ...t, state: 'in_flight', in_flight_at: nowIso } : t));
    this.store.save(supervisorRecords, { id: roomId, pending_triggers: next, updated_at: nowIso });
  }

  recoverOrphanedInFlight(roomId) {
    if (!roomId) return 0;
    if (this.platform.runtime?.tensionSupervisor?.isRoomBusy?.(roomId)) return 0;
    const rec = this.getRecord(roomId);
    if (!rec || !Array.isArray(rec.pending_triggers)) return 0;
    let recovered = 0;
    const next = rec.pending_triggers.map(t => {
      if (t && t.state === 'in_flight') {
        recovered++;
        const { in_flight_at, ...rest } = t;
        return { ...rest, state: 'pending' };
      }
      return t;
    });
    if (recovered > 0) {
      this.store.save(supervisorRecords, { id: roomId, pending_triggers: next, updated_at: new Date().toISOString() });
    }
    return recovered;
  }

  ackTriggers(roomId, triggerIds) {
    const rec = this.getRecord(roomId);
    if (!rec || !Array.isArray(rec.pending_triggers)) return;
    const idSet = new Set(triggerIds);
    const remaining = rec.pending_triggers.filter(t => t && !idSet.has(t.id));
    this.retryCounts.delete(roomId);
    this.retryBackoffUntil.delete(roomId);
    this.store.save(supervisorRecords, {
      id: roomId,
      pending_triggers: remaining,
      runnable: true,
      blocked_reason: null,
      updated_at: new Date().toISOString(),
    });
  }

  releaseTriggersOnFailure(roomId, triggerIds, { backoffMs = null } = {}) {
    const rec = this.getRecord(roomId);
    if (!rec || !Array.isArray(rec.pending_triggers)) return;
    const idSet = new Set(triggerIds);
    const nowMs = Date.now();
    const fails = (this.retryCounts.get(roomId) || 0) + 1;
    this.retryCounts.set(roomId, fails);
    const delay = backoffMs ?? Math.min(15 * 60_000, 60_000 * (2 ** Math.min(3, fails - 1)));
    const next = rec.pending_triggers.map(t => {
      if (!t || !idSet.has(t.id)) return t;
      const itemFails = (Number(t.fail_count) || 0) + 1;
      const itemDelay = backoffMs ?? Math.min(15 * 60_000, 60_000 * (2 ** Math.min(3, itemFails - 1)));
      const { in_flight_at, ...rest } = t;
      return { ...rest, state: 'pending', fail_count: itemFails, retry_after_ms: nowMs + itemDelay };
    });
    this.retryBackoffUntil.set(roomId, nowMs + delay);
    this.store.save(supervisorRecords, {
      id: roomId,
      pending_triggers: next,
      ...(fails >= 2 ? { runnable: false, blocked_reason: 'supervisor_retry_backoff' } : {}),
      updated_at: new Date(nowMs).toISOString(),
    });
  }

  canSendOfflineCard(roomId, nowMs = Date.now()) {
    const prev = this.lastOfflineCardAt.get(roomId) || 0;
    if (nowMs - prev < OFFLINE_CARD_COOLDOWN_MS) return false;
    this.lastOfflineCardAt.set(roomId, nowMs);
    return true;
  }

  // Trigger #1: Early route-choice review on authorized execute goal creation, scope change, or first heavy work launch.
  onGoalOrPlanChanged(roomId, task, { isNew = false, scopeChanged = false, firstHeavyLaunch = false, sessionId = null, operationId = null } = {}) {
    if (!roomId || !task || task.intent !== 'execute' || !['active', 'waiting'].includes(task.status)) return null;
    if (!this.isEligibleRoom(roomId)) return null;
    if (this.platform.deliveries?.isRoomStopped?.(roomId)) return null;
    const goalRev = task.goal_revision || 1;
    // When a task's goal_revision advances, cancel stale open watches bound to older revisions of that task (#07)!
    if (scopeChanged) {
      const nowIso = new Date().toISOString();
      for (const w of this.listWatches(roomId, { status: 'open' })) {
        if (w.task_id === task.id && w.goal_revision != null && Number(w.goal_revision) < goalRev) {
          this.store.save(supervisorWatchRecords, {
            id: w.id,
            status: 'cancelled',
            cancel_reason: 'goal_revision_advanced',
            updated_at: nowIso,
          });
        }
      }
    }
    const rec = this.getRecord(roomId);
    const reviewed = rec?.ledger?.reviewed_goal_revisions?.[task.id] || null;
    if (!isNew && !scopeChanged && !firstHeavyLaunch) return null;
    if (firstHeavyLaunch && reviewed?.heavy_reviewed_rev === goalRev && rec?.status === 'active') return null;
    if ((isNew || scopeChanged) && reviewed?.plan_reviewed_rev === goalRev && rec?.status === 'active') return null;

    const reason = isNew
      ? `新授权执行目标立项：「${task.title}」（v${goalRev}），趁批量投入前做首次冷眼路线审视`
      : scopeChanged
        ? `目标「${task.title}」范围/约束变更为 v${goalRev}，复核路线与并行分工`
        : `目标「${task.title}」（v${goalRev}）启动首个重型工作会话，趁铺开前审视技术路线是否优先成熟方案`;
    return this.enqueueTrigger(roomId, {
      kind: 'route_kickoff',
      anchor: `route_kickoff:${task.id}:v${goalRev}:${firstHeavyLaunch ? 'heavy' : 'plan'}`,
      task_id: task.id,
      goal_revision: goalRev,
      ...(sessionId ? { session_id: sessionId } : {}),
      ...(operationId ? { operation_id: operationId } : {}),
      summary: reason,
    }, { activate: true, debounceMs: ROUTE_KICKOFF_DEBOUNCE_MS });
  }

  // Trigger #1b: Task stage transitions consume kind==='task_stage' watches (supporting step_id & target_status) + register milestone doc sync!
  onTaskStageChanged(roomId, task, changedSteps = [], { replayWatchId = null } = {}) {
    if (!roomId || !task?.id || !changedSteps.length || this.platform.deliveries?.isRoomStopped?.(roomId)) return 0;
    if (!replayWatchId && changedSteps.some(s => s.status === 'done')) {
      try {
        this.platform.nerves?.postDreamTension?.({
          roomId,
          mode: 'consolidate',
          reason: `任务「${task.title}」完成阶段节点（${changedSteps.filter(s => s.status === 'done').map(s => s.title).join('、')}），待沉淀进 docs/CURRENT.md`,
        });
      } catch {}
    }
    const stopEpoch = this.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;
    const nowIso = new Date().toISOString();
    const watches = this.listWatches(roomId, { status: 'open' }).filter(w => w.kind === 'task_stage');
    const matchedIds = [];
    for (const w of watches) {
      if (replayWatchId && w.id !== replayWatchId) continue;
      if ((w.stop_epoch ?? 0) !== stopEpoch) {
        this.store.save(supervisorWatchRecords, { id: w.id, status: 'cancelled', cancel_reason: 'stop_epoch_advanced', updated_at: nowIso });
        continue;
      }
      if (w.task_id && w.task_id !== task.id) continue;
      if (w.goal_revision != null && (task.goal_revision || 1) !== Number(w.goal_revision)) continue;
      if (w.step_id) {
        const hitStep = changedSteps.some(s => s.id === w.step_id && (!w.target_status || s.status === w.target_status));
        if (!hitStep) continue;
      } else if (w.target_status) {
        if (!changedSteps.some(s => s.status === w.target_status)) continue;
      }
      this.store.save(supervisorWatchRecords, { id: w.id, status: 'triggered', triggered_at: nowIso, updated_at: nowIso });
      matchedIds.push(w.id);
    }
    if (!matchedIds.length) return 0;
    const stepSummary = changedSteps.map(s => `${s.id}:${s.title}(${s.status})`).join('；');
    this.enqueueTrigger(roomId, {
      kind: 'task_stage_changed',
      anchor: replayWatchId ? `stage_recheck:${replayWatchId}` : `stage:${task.id}:${changedSteps.map(s => `${s.id}:${s.status}`).join(',')}`,
      task_id: task.id,
      goal_revision: task.goal_revision || 1,
      watch_ids: matchedIds,
      summary: `目标「${task.title}」阶段推进（${stepSummary}），触发约定阶段复查。`,
    }, { activate: true, debounceMs: 8_000 });
    return matchedIds.length;
  }

  // Resolve an operation_id or live-steer send_input call_id to its underlying session-operations record.
  resolveOperationRecord(operationId, sessionId = null) {
    if (!operationId) return null;
    const direct = this.store.get('session-operations', operationId);
    if (direct) return direct;
    let resolvedSessionId = sessionId || null;
    const callRec = this.store.get('platform-calls', operationId);
    const isCompletedLiveSteer = Boolean(
      callRec?.tool === 'send_input'
      && callRec.status === 'completed'
      && callRec.target?.kind === 'session'
      && callRec.target.id
      && callRec.result?.input_status
      && callRec.result.input_status !== 'unconfirmed',
    );
    if (!resolvedSessionId && callRec?.tool === 'send_input' && callRec.target?.kind === 'session' && callRec.target.id) {
      resolvedSessionId = callRec.target.id;
    }
    if (resolvedSessionId && this.store.db) {
      try {
        const rows = this.store.db.prepare(`
          SELECT data FROM records
          WHERE kind='session-operations'
            AND json_extract(data,'$.session_id') = ?
          ORDER BY COALESCE(json_extract(data,'$.started_at'), created_at) DESC, rowid DESC
        `).all(resolvedSessionId);
        const ops = rows.map(r => JSON.parse(r.data));
        const matched = ops.find(op =>
          op.id === operationId
          || op.call_id === operationId
          || (Array.isArray(op.steered_call_ids) && op.steered_call_ids.includes(operationId)),
        );
        if (matched) return matched;
        // Legacy pre-upgrade fallback: only match a completed live-steer call strictly enclosed by an op's active window (never fall back to ops[0]).
        if (isCompletedLiveSteer && ops.length) {
          const callAtMs = parseIsoMs(callRec.created_at || callRec.updated_at);
          if (callAtMs > 0) {
            return ops.find(op => {
              const startMs = parseIsoMs(op.started_at || op.created_at);
              const endMs = parseIsoMs(op.finished_at);
              return startMs > 0 && startMs <= callAtMs && (!endMs || endMs >= callAtMs);
            }) || null;
          }
        }
      } catch {}
    }
    return null;
  }

  // Trigger #2: Operation settled (bound to specific operation_id / call_id / steered_call_ids — NOT just session_id!).
  onOperationSettled(op, session = null) {
    if (!op?.id) return 0;
    const sess = session || (op.session_id ? this.store.get('platform-sessions', op.session_id) : null);
    const roomId = sess?.origin_room?.id || (sess?.space?.kind === 'room' ? sess.space.id : null);
    if (!roomId || this.platform.deliveries?.isRoomStopped?.(roomId)) return 0;
    const stopEpoch = this.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;
    const nowIso = new Date().toISOString();
    const watches = this.listWatches(roomId, { status: 'open' });
    const steeredIds = Array.isArray(op.steered_call_ids) ? op.steered_call_ids : [];
    const matchedIds = [];
    let firstReason = '';
    for (const w of watches) {
      if ((w.stop_epoch ?? 0) !== stopEpoch) {
        this.store.save(supervisorWatchRecords, { id: w.id, status: 'cancelled', cancel_reason: 'stop_epoch_advanced', updated_at: nowIso });
        continue;
      }
      if (w.kind !== 'operation') continue;
      let hitOp = Boolean(w.operation_id && (
        w.operation_id === op.id
        || w.operation_id === op.call_id
        || steeredIds.includes(w.operation_id)
      ));
      if (!hitOp && w.operation_id && w.session_id && w.session_id === sess?.id && !this.store.get('session-operations', w.operation_id)) {
        const mapped = this.resolveOperationRecord(w.operation_id, w.session_id);
        if (mapped?.id === op.id) hitOp = true;
      }
      const hitSessFallback = Boolean(!w.operation_id && w.session_id && w.session_id === sess?.id);
      if (!hitOp && !hitSessFallback) continue;
      this.store.save(supervisorWatchRecords, {
        id: w.id,
        status: 'triggered',
        triggered_at: nowIso,
        settled_operation_id: op.id,
        settled_status: op.status || 'completed',
        updated_at: nowIso,
      });
      matchedIds.push(w.id);
      if (!firstReason && w.reason) firstReason = w.reason;
    }
    if (!matchedIds.length) return 0;
    this.enqueueTrigger(roomId, {
      kind: 'operation_settled',
      anchor: `op:${op.id}`,
      watch_id: matchedIds[0],
      watch_ids: matchedIds,
      task_id: sess?.task_id || null,
      goal_revision: sess?.goal_revision ?? undefined,
      operation_id: op.id,
      session_id: sess?.id || null,
      summary: `盯防操作 ${op.id.slice(0, 8)}（${sess?.engine || 'engine'}）已结束（${op.status || 'completed'}）：${firstReason || sess?.work_summary || ''}`,
    }, { activate: true, debounceMs: 5_000 });
    return matchedIds.length;
  }

  // Trigger #4: Real artifact version registered (strict AND matching including goal_revision + milestone doc-sync mark!).
  onArtifactVersionRegistered({ roomId, taskId = null, goalRevision = null, resultId, resultRevision, sessionId = null, callId = null, title = '', summary = '' } = {}) {
    if (!roomId || !resultId || !this.isEligibleRoom(roomId)) return 0;
    if (this.platform.deliveries?.isRoomStopped?.(roomId)) return 0;
    try {
      this.platform.nerves?.postDreamTension?.({
        roomId,
        mode: 'consolidate',
        reason: `新成果版本落地（${resultId} v${resultRevision || 1} · ${title || '产物'}），待同步进 docs/CURRENT.md`,
      });
    } catch {}
    const stopEpoch = this.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;
    const nowIso = new Date().toISOString();
    const liveTask = taskId ? this.platform.tasks?.get?.(taskId) : null;
    const effectiveGoalRev = parsePositiveInt(goalRevision) ?? (liveTask ? (liveTask.goal_revision || 1) : null);
    const watches = this.listWatches(roomId, { status: 'open' });
    const matchedIds = [];
    for (const w of watches) {
      if (w.kind !== 'artifact_version') continue;
      if ((w.stop_epoch ?? 0) !== stopEpoch) {
        this.store.save(supervisorWatchRecords, { id: w.id, status: 'cancelled', cancel_reason: 'stop_epoch_advanced', updated_at: nowIso });
        continue;
      }
      // Every specified constraint MUST match simultaneously (never OR across unrelated tasks or stale goal revisions!).
      if (w.artifact_result_id && w.artifact_result_id !== resultId) continue;
      if (w.task_id && w.task_id !== taskId) continue;
      if (w.goal_revision != null && (effectiveGoalRev == null || Number(effectiveGoalRev) !== Number(w.goal_revision))) continue;
      if (w.min_revision && (Number(resultRevision) || 0) < Number(w.min_revision)) continue;
      matchedIds.push(w.id);
      this.store.save(supervisorWatchRecords, { id: w.id, status: 'triggered', triggered_at: nowIso, updated_at: nowIso });
    }
    const rec = this.getRecord(roomId);
    if (!matchedIds.length && rec?.status !== 'active') return 0;
    this.enqueueTrigger(roomId, {
      kind: 'artifact_version_registered',
      anchor: `artifact:${resultId}:v${resultRevision}`,
      ...(matchedIds.length ? { watch_id: matchedIds[0], watch_ids: matchedIds } : {}),
      task_id: taskId,
      ...(effectiveGoalRev != null ? { goal_revision: effectiveGoalRev } : {}),
      session_id: sessionId,
      operation_id: callId,
      artifact_result_id: resultId,
      artifact_revision: Number(resultRevision) || 1,
      summary: `新实质成果版本落地（${resultId} v${resultRevision} · ${title || '产物'}）：${summary || '可多模态核验真实效果'}`,
    }, { activate: true, debounceMs: 10_000 });
    return 1;
  }

  // Trigger #4b (#08): Public chat attachments sent by a Bot in an active project room (covers real media/build deliveries even when exec didn't emit result.artifacts!).
  onRoomAttachmentDelivered(roomId, message, taskId = null) {
    if (!roomId || !message?.id || message.internalOnly || !Array.isArray(message.attachments) || !message.attachments.length) return 0;
    if (!this.isEligibleRoom(roomId) || this.platform.deliveries?.isRoomStopped?.(roomId)) return 0;
    const rec = this.getRecord(roomId);
    const openArtifactWatches = this.listWatches(roomId, { status: 'open' }).filter(w =>
      w.kind === 'artifact_version' && (!w.task_id || w.task_id === taskId),
    );
    if (rec?.status !== 'active' && !openArtifactWatches.length) return 0;
    const names = message.attachments.map(a => a?.name || a?.id).filter(Boolean).slice(0, 8);
    const liveTask = taskId ? this.platform.tasks?.get?.(taskId) : null;
    this.enqueueTrigger(roomId, {
      kind: 'chat_attachment_delivered',
      anchor: `chat_att:${message.id}`,
      task_id: taskId || null,
      ...(liveTask ? { goal_revision: liveTask.goal_revision || 1 } : {}),
      message_id: message.id,
      summary: `成员 ${message.senderName || message.senderId} 在群内公开发布附件（${names.join('、')}，共 ${message.attachments.length} 个 · 消息 #${message.sequence || message.id.slice(0, 8)}），可亲眼验收真实产物。`,
    }, { activate: true, debounceMs: 12_000 });
    return 1;
  }

  // Trigger #5: Lightweight read-only wire from TaskObserver (preserves 100% of TaskObserver's own panel/alert behavior).
  onObserverSignal(roomId, { kind = 'alert', taskId = null, sessionId = null, alertId = null, severity = 'warn', summary = '' } = {}) {
    if (!roomId || !summary || !this.isEligibleRoom(roomId)) return null;
    if (this.platform.deliveries?.isRoomStopped?.(roomId)) return null;
    const highValueEscalation = kind === 'stage_ready' || kind === 'conflict_or_stall' || kind === 'scope_change';
    const highValueAlert = kind === 'alert' && (severity === 'critical' || Boolean(alertId));
    if (!highValueEscalation && !highValueAlert) return null;
    const liveTask = taskId ? this.platform.tasks?.get?.(taskId) : null;
    return this.enqueueTrigger(roomId, {
      kind: 'observer_signal',
      anchor: `obs:${kind}:${taskId || 'room'}:${alertId || sessionId || ''}`,
      task_id: taskId,
      ...(liveTask ? { goal_revision: liveTask.goal_revision || 1 } : {}),
      session_id: sessionId,
      alert_id: alertId,
      summary: `TaskObserver 信号（${kind}/${severity}${alertId ? ` · alert:${alertId}` : ''}）：${summary}`,
    }, { activate: true, debounceMs: 12_000 });
  }

  // Trigger #6: User message in Summon Hub (direct decision-card reply) or in an active supervised project room.
  onUserMessage(roomId, message) {
    if (!roomId || !message || message.senderId !== 'user') return null;
    if (message.delegatedBy) return null;

    if (roomId === summonHubRoomId) {
      if (!message.replyTo) return null;
      const parent = this.platform.room?.getMessage?.(message.replyTo);
      const card = parent?.card;
      if (!card?.decision_id) return null;
      return this.onHubDecisionReply(message, parent);
    }

    const rec = this.getRecord(roomId);
    if (!rec || rec.status !== 'active' || rec.manual_override === 'off') return null;
    const preserved = preserveDirectiveText(this.platform.dataRoot, `roommsg_${message.id}`, message.content || '');
    return this.enqueueTrigger(roomId, {
      kind: 'user_room_message',
      anchor: `user_room:${roomId}`,
      message_id: message.id,
      ...(preserved.text_file ? { text_file: preserved.text_file, text_total_chars: preserved.text_total_chars } : {}),
      summary: `用户在项目群发来新消息 #${message.sequence || message.id.slice(0, 8)}：${preserved.text}`,
    }, { activate: true, debounceMs: USER_ROOM_MSG_COALESCE_MS });
  }

  onHubDecisionReply(userMessage, parentMessage) {
    const card = parentMessage?.card;
    if (!card?.decision_id) return null;
    const nowIso = new Date().toISOString();
    if (card.status && card.status !== 'open') {
      return { handled: true, already_acted: true, decision_id: card.decision_id };
    }
    if (card.expires_at && parseIsoMs(card.expires_at) > 0 && parseIsoMs(card.expires_at) < Date.now()) {
      this.platform.room?.updateMessageCard?.(parentMessage.id, {
        status: 'dismissed',
        status_label: '已过期，未改变当前运行策略',
        acted_at: nowIso,
      });
      return { handled: true, expired: true, decision_id: card.decision_id };
    }

    const preserved = preserveDirectiveText(this.platform.dataRoot, `hubreply_${userMessage.id}`, userMessage.content || '');

    if (card.decision_kind === 'model_policy' && card.policy_lease_key) {
      const allowedActions = Array.isArray(card.policy_options) ? card.policy_options.map(o => o.action).filter(Boolean) : [];
      const supRoomId = card.supervisor_room_id || null;
      const roomStopped = Boolean(supRoomId && this.platform.deliveries?.isRoomStopped?.(supRoomId));
      const queued = supRoomId
        ? this.enqueueTrigger(supRoomId, {
            kind: 'hub_decision_reply',
            anchor: `hub_reply:${card.decision_id}:${userMessage.id}`,
            decision_id: card.decision_id,
            hub_message_id: parentMessage.id,
            policy_lease_key: card.policy_lease_key,
            allowed_policy_actions: allowedActions,
            message_id: userMessage.id,
            task_id: card.task_id || null,
            ...(Number.isSafeInteger(card.goal_revision) ? { goal_revision: card.goal_revision } : {}),
            ...(preserved.text_file ? { text_file: preserved.text_file, text_total_chars: preserved.text_total_chars } : {}),
            from_hub: true,
            urgent: true,
            summary: `用户在 Summon 主群回复了策略提醒卡（decision_id=${card.decision_id}, lease_key=${card.policy_lease_key}, 可选动作=[${allowedActions.join(', ')}]）：${preserved.text}`,
          }, { activate: !roomStopped, allowFocusIfExplicit: true, urgent: true })
        : null;
      // Keep card status 'open' until policy action is validated & persisted; if room can't queue supervisor, guide user to click button!
      this.platform.room?.updateMessageCard?.(parentMessage.id, {
        updated_status_note: queued
          ? '已收到你的文字回复，正在核对并生效…'
          : '该提醒对应房间未启用张力监制，请直接点击上方按钮立即生效',
      });
      return { handled: true, queued: Boolean(queued), kind: 'model_policy', decision_id: card.decision_id };
    }

    const targetRoomId = card.supervisor_room_id || card.source_room_id;
    if (!targetRoomId || isBuiltinSystemRoom(targetRoomId)) return null;
    const targetRoom = this.store.get('rooms', targetRoomId);
    if (!targetRoom || targetRoom.archivedAt) return null;

    // Validate card task freshness BEFORE writing into user_directives or acking the card!
    if (card.task_id) {
      const cardFresh = this.isActionFresh(targetRoomId, {
        taskId: card.task_id,
        goalRevision: Number.isSafeInteger(card.goal_revision) ? card.goal_revision : null,
        allowWhileStopped: true,
        allowCompleted: true,
      });
      if (!cardFresh.ok) {
        this.platform.room?.updateMessageCard?.(parentMessage.id, {
          status: 'dismissed',
          status_label: '关联任务已取消或目标已换版，未写入当前指令',
          acted_at: nowIso,
        });
        return { handled: true, stale: true, reason: cardFresh.reason, decision_id: card.decision_id };
      }
    }

    const roomStopped = Boolean(this.platform.deliveries?.isRoomStopped?.(targetRoomId));
    const queued = this.enqueueTrigger(targetRoomId, {
      kind: 'hub_decision_reply',
      anchor: `hub_reply:${card.decision_id}:${userMessage.id}`,
      decision_id: card.decision_id,
      hub_message_id: parentMessage.id,
      message_id: userMessage.id,
      task_id: card.task_id || null,
      ...(Number.isSafeInteger(card.goal_revision) ? { goal_revision: card.goal_revision } : {}),
      ...(preserved.text_file ? { text_file: preserved.text_file, text_total_chars: preserved.text_total_chars } : {}),
      from_hub: true,
      urgent: true,
      summary: `用户在 Summon 主群直接回复了决策卡「${card.title || card.decision_id}」：${preserved.text}`,
    }, { activate: !roomStopped, allowFocusIfExplicit: true, urgent: true });
    if (queued && !roomStopped) {
      const rec = this.ensureRecord(targetRoomId);
      const directives = [...(rec.ledger?.user_directives || []), {
        at: nowIso,
        source: 'hub_card_reply',
        decision_id: card.decision_id,
        message_id: userMessage.id,
        ...(card.task_id ? { task_id: card.task_id } : {}),
        ...(Number.isSafeInteger(card.goal_revision) ? { goal_revision: card.goal_revision } : {}),
        text: preserved.text,
        ...(preserved.text_file ? { text_file: preserved.text_file } : {}),
      }].slice(-12);
      this.store.save(supervisorRecords, {
        id: targetRoomId,
        ledger: { ...(rec.ledger || {}), user_directives: directives, updated_at: nowIso },
        updated_at: nowIso,
      });
    }
    if (queued) {
      this.platform.room?.updateMessageCard?.(parentMessage.id, {
        status: 'acked',
        status_label: '已直达项目张力监制',
        acted_at: nowIso,
      });
    }
    return { handled: true, queued: Boolean(queued), target_room_id: targetRoomId, decision_id: card.decision_id };
  }

  // Called via manage_field({ action: "instruct_supervisor", room_id, instruction, supervisor_mode }) from Summon Hub or User.
  instructSupervisor({ roomId, instruction = '', mode = 'instruct', actor = null, context = null, sourceMessageId = null } = {}) {
    if (!roomId) reject('invalid_arguments', 'instruct_supervisor requires room_id');
    if (isBuiltinSystemRoom(roomId)) reject('invalid_arguments', 'Cannot attach a project supervisor to a built-in system room');
    const room = this.store.get('rooms', roomId);
    if (!room || room.archivedAt) reject('room_not_found', `Room not found or archived: ${roomId}`, 404);

    if (actor?.kind === 'bot') {
      const botRec = this.store.get('platform-bots', actor.id);
      const isHubLead = botRec?.built_in_role?.id === groupLeadRole
        && context?.conversation?.space?.kind === 'room'
        && context?.conversation?.space?.id === summonHubRoomId;
      if (!isHubLead) {
        reject('supervisor_control_forbidden', '只有用户本人或 Summon 主群总控可以向项目张力监制下达指令或开关监制；被监督群的成员无权修改或关闭监制。', 403);
      }
    }

    const rec = this.ensureRecord(roomId);
    const nowIso = new Date().toISOString();
    const cleanMode = ['enable', 'disable', 'status', 'instruct'].includes(mode) ? mode : 'instruct';
    const preserved = preserveDirectiveText(this.platform.dataRoot, `hubdir_${roomId.slice(0, 8)}_${Date.now()}`, instruction);

    if (cleanMode === 'status') {
      return {
        room_id: roomId,
        room_name: room.name || roomId,
        status: rec.status,
        manual_override: rec.manual_override,
        last_review_at: rec.last_review_at,
        last_correction_at: rec.last_correction_at,
        next_check_at: rec.next_check_at,
        next_check_reason: rec.next_check_reason,
        open_watches: this.listWatches(roomId, { status: 'open' }),
        ledger: rec.ledger || {},
      };
    }

    if (cleanMode === 'disable') {
      this.cancelRoomWatches(roomId, 'disabled_by_user');
      this.platform.runtime?.tensionSupervisor?.stopRoom?.(roomId);
      const saved = this.store.save(supervisorRecords, {
        id: roomId,
        status: 'disabled',
        manual_override: 'off',
        next_check_at: null,
        next_check_reason: null,
        pending_triggers: [],
        updated_at: nowIso,
      });
      return { ok: true, room_id: roomId, status: saved.status, manual_override: 'off', queued: false };
    }

    if (cleanMode === 'instruct' && rec.manual_override === 'off') {
      return {
        ok: false,
        room_id: roomId,
        room_name: room.name || roomId,
        status: 'disabled',
        queued: false,
        reason: 'supervisor_disabled_by_user',
        message: '该项目张力监制已被手动关闭；如需恢复请传 supervisor_mode:"enable"。',
      };
    }

    const roomStopped = Boolean(this.platform.deliveries?.isRoomStopped?.(roomId));
    const directives = (!roomStopped && preserved.text)
      ? [...(rec.ledger?.user_directives || []), {
          at: nowIso,
          source: 'hub_instruction',
          ...(sourceMessageId ? { message_id: sourceMessageId } : {}),
          text: preserved.text,
          ...(preserved.text_file ? { text_file: preserved.text_file } : {}),
        }].slice(-12)
      : (rec.ledger?.user_directives || []);
    const nextStatus = roomStopped
      ? (rec.status === 'active' ? 'dormant' : rec.status)
      : 'active';
    this.store.save(supervisorRecords, {
      id: roomId,
      status: nextStatus,
      ...(cleanMode === 'enable' ? { manual_override: 'on' } : {}),
      ...(!roomStopped && !rec.activated_at ? { activated_at: nowIso } : {}),
      ledger: { ...(rec.ledger || {}), user_directives: directives, updated_at: nowIso },
      updated_at: nowIso,
    });

    const queuedRec = this.enqueueTrigger(roomId, {
      kind: 'hub_user_directive',
      anchor: `hub_dir:${roomId}:${Date.now()}`,
      ...(sourceMessageId ? { message_id: sourceMessageId } : {}),
      ...(preserved.text_file ? { text_file: preserved.text_file, text_total_chars: preserved.text_total_chars } : {}),
      from_hub: true,
      ...(roomStopped ? { read_only_stopped: true } : {}),
      urgent: true,
      summary: preserved.text
        ? `用户在 Summon 主群对「${room.name || roomId}」张力监制下达${roomStopped ? '（当前项目处于已停工状态，仅做只读汇报，不改动项目状态）' : '新口径'}：${preserved.text}`
        : `用户在 Summon 主群手动开启了「${room.name || roomId}」的张力监制，请做一次冷眼全局体检。`,
    }, { activate: !roomStopped, allowFocusIfExplicit: true, urgent: true });

    return {
      ok: Boolean(queuedRec),
      room_id: roomId,
      room_name: room.name || roomId,
      status: queuedRec ? nextStatus : rec.status,
      queued: Boolean(queuedRec),
      ...(roomStopped ? { read_only_stopped: true } : {}),
    };
  }

  // Register a structured watch with dedup against already-triggered watches, full field replacement, AND retroactive check!
  registerWatch(roomId, rawWatch = {}) {
    if (!roomId || !rawWatch || typeof rawWatch !== 'object') return null;
    const nowIso = new Date().toISOString();
    const stopEpoch = this.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;
    const kind = ['operation', 'artifact_version', 'time', 'task_stage'].includes(rawWatch.kind) ? rawWatch.kind : 'time';
    const key = cleanStr(rawWatch.key || `${kind}:${rawWatch.operation_id || rawWatch.artifact_result_id || rawWatch.task_id || randomUUID().slice(0, 6)}`, 160);
    const id = keyOf('tw', roomId.slice(0, 8), key);

    const existing = this.store.get(supervisorWatchRecords, id);
    const rawOpId = rawWatch.operation_id ? String(rawWatch.operation_id).trim() : null;
    const rawSessionId = rawWatch.session_id ? String(rawWatch.session_id).trim() : null;
    const resolvedOp = (kind === 'operation' && rawOpId)
      ? this.resolveOperationRecord(rawOpId, rawSessionId)
      : null;
    const nextOpId = resolvedOp?.id || rawOpId;
    const nextSessionId = rawSessionId || resolvedOp?.session_id || null;
    const nextTaskId = rawWatch.task_id ? String(rawWatch.task_id).trim() : null;
    const nextGoalRev = parsePositiveInt(rawWatch.goal_revision);
    const nextStepId = rawWatch.step_id ? String(rawWatch.step_id).trim() : null;
    const nextTargetStatus = rawWatch.target_status ? String(rawWatch.target_status).trim() : null;
    const nextArtResultId = rawWatch.artifact_result_id ? String(rawWatch.artifact_result_id).trim() : null;
    const nextMinRev = parsePositiveInt(rawWatch.min_revision);
    const nextCheckAt = rawWatch.next_check_at ? String(rawWatch.next_check_at).trim() : null;

    // Prevent already-triggered identical watch (including same task & goal_revision!) from re-firing in a loop!
    if (existing && existing.status === 'triggered' && (existing.stop_epoch ?? 0) === stopEpoch) {
      const sameScope = (existing.task_id ?? null) === nextTaskId && (existing.goal_revision ?? null) === nextGoalRev;
      const sameOp = kind === 'operation' && sameScope && nextOpId && (existing.operation_id === nextOpId || existing.settled_operation_id === nextOpId);
      const sameArt = kind === 'artifact_version' && sameScope && (existing.min_revision ?? null) === nextMinRev && (existing.artifact_result_id ?? null) === nextArtResultId;
      const sameStage = kind === 'task_stage' && sameScope && (existing.step_id ?? null) === nextStepId && (existing.target_status ?? null) === nextTargetStatus;
      if (sameOp || sameArt || sameStage) return existing;
    }

    // Explicitly write null for omitted filter fields so store.save shallow-merge never leaves stale old conditions behind!
    const watch = this.store.save(supervisorWatchRecords, {
      id,
      room_id: roomId,
      key,
      kind,
      status: 'open',
      stop_epoch: stopEpoch,
      operation_id: nextOpId,
      session_id: nextSessionId,
      task_id: nextTaskId,
      goal_revision: nextGoalRev,
      step_id: nextStepId,
      target_status: nextTargetStatus,
      artifact_result_id: nextArtResultId,
      min_revision: nextMinRev,
      next_check_at: nextCheckAt,
      reason: cleanStr(rawWatch.reason || '', 300),
      expected_outcome: cleanStr(rawWatch.expected_outcome || '', 300),
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
    });

    // Immediate retroactive check for race conditions (operation or artifact already finished before watch registration)
    if (kind === 'operation' && watch.operation_id) {
      const op = resolvedOp || this.resolveOperationRecord(watch.operation_id, watch.session_id);
      if (op && TERMINAL_OP_STATUSES.has(op.status)) {
        this.onOperationSettled(op);
      }
    } else if (kind === 'artifact_version' && watch.artifact_result_id) {
      const deliveries = (this.store.list('delivery-results') || [])
        .filter(r => r && r.room_id === roomId
          && r.result_id === watch.artifact_result_id
          && (!watch.task_id || r.task_id === watch.task_id)
          && (watch.goal_revision == null || (Number(r.goal_revision) || 1) === Number(watch.goal_revision)));
      const latestRev = deliveries.reduce((max, r) => Math.max(max, Number(r.result_revision) || 0), 0);
      if (latestRev > 0 && (!watch.min_revision || latestRev >= watch.min_revision)) {
        this.onArtifactVersionRegistered({
          roomId,
          taskId: watch.task_id || null,
          goalRevision: watch.goal_revision,
          resultId: watch.artifact_result_id,
          resultRevision: latestRev,
          title: '已落地成果版本',
          summary: watch.reason || '登记前已落盘，立即回查验收',
        });
      }
    } else if (kind === 'task_stage' && watch.task_id && watch.target_status) {
      // Immediate retroactive check ONLY when an explicit target_status was requested (distinguishes "step already done" vs "wait for next change")!
      const liveTask = this.platform.tasks?.get?.(watch.task_id);
      if (liveTask && liveTask.room_id === roomId && ['active', 'waiting', 'completed'].includes(liveTask.status)
        && (watch.goal_revision == null || (liveTask.goal_revision || 1) === Number(watch.goal_revision))) {
        const matchedSteps = (liveTask.steps || []).filter(s =>
          s && s.status === watch.target_status && (!watch.step_id || s.id === watch.step_id),
        );
        if (matchedSteps.length) {
          this.onTaskStageChanged(roomId, liveTask, matchedSteps, { replayWatchId: watch.id });
        }
      }
    } else if (kind === 'task_stage' && watch.task_id && watch.step_id && !watch.target_status) {
      // If a watch without explicit target_status targets a step that is already terminal (done/skipped),
      // close it immediately instead of leaving an orphaned open watch that can never fire.
      const liveTask = this.platform.tasks?.get?.(watch.task_id);
      if (liveTask && liveTask.room_id === roomId
        && (watch.goal_revision == null || (liveTask.goal_revision || 1) === Number(watch.goal_revision))) {
        const targetStep = (liveTask.steps || []).find(s => s && s.id === watch.step_id);
        if (targetStep && ['done', 'skipped'].includes(targetStep.status)) {
          this.store.save(supervisorWatchRecords, {
            id: watch.id,
            status: 'cancelled',
            cancel_reason: 'step_already_terminal',
            updated_at: nowIso,
          });
        }
      }
    }
    return this.store.get(supervisorWatchRecords, id) || watch;
  }

  cancelRoomWatches(roomId, reason = 'room_stopped', { taskId = null } = {}) {
    const nowIso = new Date().toISOString();
    let count = 0;
    for (const w of this.listWatches(roomId, { status: 'open' })) {
      if (taskId && w.task_id !== taskId) continue;
      this.store.save(supervisorWatchRecords, {
        id: w.id,
        status: 'cancelled',
        cancel_reason: reason,
        updated_at: nowIso,
      });
      count++;
    }
    return count;
  }

  // Hard Stop Isolation: user stop IMMEDIATELY invalidates alarms, watches, queued triggers, and in-flight runs.
  onRoomStopped(roomId, stopEpoch = null) {
    if (!roomId) return;
    const epoch = Number.isSafeInteger(stopEpoch) ? stopEpoch : (this.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0);
    const nowIso = new Date().toISOString();
    this.debounceReadyAt.delete(roomId);
    this.retryBackoffUntil.delete(roomId);
    this.cancelRoomWatches(roomId, 'room_stopped_by_user');
    try { this.platform.runtime?.tensionSupervisor?.stopRoom?.(roomId); } catch {}
    const existing = this.getRecord(roomId);
    if (!existing) return;
    this.store.save(supervisorRecords, {
      id: roomId,
      status: existing.manual_override === 'off' ? 'disabled' : 'dormant',
      stop_epoch_seen: epoch,
      next_check_at: null,
      next_check_reason: null,
      pending_triggers: [],
      updated_at: nowIso,
    });
  }

  // Single-task cancellation: cancel ONLY watches/triggers bound to this taskId; leave sibling tasks untouched!
  onTaskStopped(roomId, taskId) {
    if (!roomId || !taskId) return;
    this.cancelRoomWatches(roomId, 'task_cancelled', { taskId });
    const rec = this.getRecord(roomId);
    if (!rec) return;
    const nextPending = (rec.pending_triggers || []).filter(t => t && t.task_id !== taskId);
    const remainingActive = (this.platform.tasks?.rawForRoom?.(roomId) || [])
      .filter(t => t && t.id !== taskId && t.intent === 'execute' && ['active', 'waiting'].includes(t.status));
    this.store.save(supervisorRecords, {
      id: roomId,
      pending_triggers: nextPending,
      ...(remainingActive.length === 0 && rec.manual_override !== 'on'
        ? { status: 'dormant', next_check_at: null, next_check_reason: null }
        : {}),
      updated_at: new Date().toISOString(),
    });
  }

  // Normal completion ONLY (never called on user stop/cancel): allow one wrap-up deliverable & doc-sync audit.
  onTaskCompletedNormally(roomId, task) {
    if (!roomId || !task || !this.isEligibleRoom(roomId)) return null;
    if (this.platform.deliveries?.isRoomStopped?.(roomId)) return null;
    const rec = this.getRecord(roomId);
    if (!rec || rec.status !== 'active') return null;
    this.cancelRoomWatches(roomId, 'task_completed_normally', { taskId: task.id });
    const otherLiveExecute = (this.platform.tasks?.rawForRoom?.(roomId) || [])
      .some(t => t && t.id !== task.id && t.intent === 'execute' && ['active', 'waiting'].includes(t.status));
    if (!otherLiveExecute && (rec.next_check_at || rec.next_check_reason)) {
      this.store.save(supervisorRecords, {
        id: roomId,
        next_check_at: null,
        next_check_reason: null,
        updated_at: new Date().toISOString(),
      });
    }
    return this.enqueueTrigger(roomId, {
      kind: 'normal_completion_audit',
      anchor: `complete_audit:${task.id}:v${task.goal_revision || 1}`,
      task_id: task.id,
      goal_revision: task.goal_revision || 1,
      go_dormant_after: !otherLiveExecute && rec.manual_override !== 'on',
      summary: `目标「${task.title}」正常完结，做最后一次收尾核查（核对最终产物完整性与 docs/CURRENT.md 沉淀情况）。`,
    }, { activate: true, debounceMs: 15_000 });
  }

  // Strict freshness check before committing ANY side-effect:
  // cancelled/missing tasks ALWAYS fail; completed tasks pass ONLY when allowCompleted === true (e.g. normal_completion_audit).
  isActionFresh(roomId, snapshot = {}) {
    const room = this.store.get('rooms', roomId);
    if (!room || room.archivedAt) return { ok: false, reason: 'room_archived' };
    const allowWhileStopped = snapshot.allowWhileStopped === true;
    if (this.platform.deliveries?.isRoomStopped?.(roomId) && !allowWhileStopped) {
      return { ok: false, reason: 'room_stopped_by_user' };
    }
    const liveEpoch = this.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;
    if (Number.isSafeInteger(snapshot.stopEpoch) && liveEpoch > snapshot.stopEpoch && !allowWhileStopped) {
      return { ok: false, reason: 'stop_epoch_advanced' };
    }
    if (snapshot.taskId) {
      const liveTask = this.platform.tasks?.get?.(snapshot.taskId);
      if (!liveTask || liveTask.status === 'cancelled') {
        return { ok: false, reason: 'task_deleted_or_cancelled' };
      }
      if (liveTask.status === 'completed' && snapshot.allowCompleted !== true) {
        return { ok: false, reason: 'task_completed' };
      }
      if (liveTask.room_id !== roomId) {
        return { ok: false, reason: 'task_room_mismatch' };
      }
      if (Number.isSafeInteger(snapshot.goalRevision) && (liveTask.goal_revision || 1) > snapshot.goalRevision) {
        return { ok: false, reason: 'goal_revision_advanced' };
      }
    }
    return { ok: true };
  }

  // Publish an independent, non-folding decision card into Summon Hub (allowed even when source room IS Summon Hub!).
  surfaceDecisionCard({
    roomId = null,
    title = '张力监制提醒',
    summary = '',
    decisionKind = 'supervisor_escalation',
    taskId = null,
    goalRevision = null,
    suggestedAction = null,
    policyLeaseKey = null,
    policyOptions = null,
    urgent = true,
    badge = '张力监制',
    expiresAt = null,
    expiresInHours = 48,
  } = {}) {
    const cleanSum = cleanStr(summary, 1500);
    if (!cleanSum) return { surfaced: false, reason: 'empty_summary' };
    const decisionId = `dec_${randomUUID().slice(0, 10)}`;
    const room = roomId ? this.store.get('rooms', roomId) : null;
    const resolvedExpiresAt = (typeof expiresAt === 'string' && parseIsoMs(expiresAt) > Date.now())
      ? new Date(parseIsoMs(expiresAt)).toISOString()
      : (Number.isFinite(Number(expiresInHours)) && Number(expiresInHours) > 0
          ? new Date(Date.now() + Number(expiresInHours) * 3_600_000).toISOString()
          : null);
    const res = this.platform.surfaceToSummon({
      kind: 'relay',
      title,
      summary: cleanSum,
      badge,
      urgent: Boolean(urgent),
      noFold: true,
      allowHubSelf: true,
      respectPresence: false,
      sourceRoomId: roomId || null,
      sourceRoomName: room?.name || (roomId ? roomId.slice(0, 8) : '系统策略'),
      sourceKey: `decision:${decisionId}`,
      resultId: `decision:${decisionId}`,
      resultRevision: 1,
      taskId: taskId || null,
      goalRevision: Number.isSafeInteger(goalRevision) ? goalRevision : null,
      suggestedAction: suggestedAction || null,
      webhookNotify: Boolean(urgent),
      card: {
        no_fold: true,
        decision_id: decisionId,
        decision_kind: decisionKind,
        ...(roomId ? { supervisor_room_id: roomId } : {}),
        ...(taskId ? { task_id: taskId } : {}),
        ...(Number.isSafeInteger(goalRevision) ? { goal_revision: goalRevision } : {}),
        ...(policyLeaseKey ? { policy_lease_key: policyLeaseKey } : {}),
        ...(Array.isArray(policyOptions) && policyOptions.length ? { policy_options: policyOptions } : {}),
        ...(resolvedExpiresAt ? { expires_at: resolvedExpiresAt } : {}),
      },
    });
    return { ...res, decision_id: decisionId, expires_at: resolvedExpiresAt };
  }

  // --- Lightweight Model Policy Leases (strict kind + target + project scope isolation + revocable permanent leases!) ---
  policyLeaseTargetId({ kind = 'credits_deep', tankId = null, engineId = null } = {}) {
    if (String(kind || '').trim().toLowerCase() === 'engine_unavailable') {
      return String(engineId || tankId || 'default').trim();
    }
    return String(tankId || engineId || 'default').trim();
  }

  policyLeaseKeyFor({ kind = 'credits_deep', targetId, roomId = null }) {
    const cleanKind = String(kind || 'credits_deep').trim().toLowerCase();
    const cleanTarget = String(targetId || 'default').trim();
    return roomId ? `policy:${cleanKind}:${cleanTarget}:room:${roomId}` : `policy:${cleanKind}:${cleanTarget}:global`;
  }

  getPolicyLease(leaseKey, nowMs = Date.now()) {
    if (!leaseKey) return null;
    const rec = this.store.get(modelPolicyLeaseRecords, leaseKey);
    if (!rec) return null;
    if (rec.decision === 'revoked') return null;
    if (rec.permanent === true) return rec;
    if (rec.window_reset_at && parseIsoMs(rec.window_reset_at) > 0 && parseIsoMs(rec.window_reset_at) <= nowMs) {
      return null;
    }
    if (rec.expires_at && parseIsoMs(rec.expires_at) > 0 && parseIsoMs(rec.expires_at) <= nowMs) {
      return null;
    }
    return rec;
  }

  savePolicyLease(leaseKey, patch = {}) {
    if (!leaseKey) return null;
    const nowIso = new Date().toISOString();
    const prev = this.store.get(modelPolicyLeaseRecords, leaseKey) || { id: leaseKey, created_at: nowIso };
    return this.store.save(modelPolicyLeaseRecords, {
      ...prev,
      ...patch,
      id: leaseKey,
      updated_at: nowIso,
    });
  }

  resolveEffectivePolicyLease({ kind = 'credits_deep', tankId = null, engineId = null, roomId = null } = {}, nowMs = Date.now()) {
    const targetId = this.policyLeaseTargetId({ kind, tankId, engineId });
    if (roomId) {
      const roomLease = this.getPolicyLease(this.policyLeaseKeyFor({ kind, targetId, roomId }), nowMs);
      if (roomLease && roomLease.decision && roomLease.decision !== 'pending_user' && roomLease.decision !== 'revoked') {
        return roomLease;
      }
    }
    const globalLease = this.getPolicyLease(this.policyLeaseKeyFor({ kind, targetId, roomId: null }), nowMs);
    if (globalLease && globalLease.decision && globalLease.decision !== 'pending_user' && globalLease.decision !== 'revoked' && globalLease.permanent === true) {
      return globalLease;
    }
    return null;
  }

  notifyModelPolicyChoice({
    kind = 'credits_deep',
    tank = null,
    engineId = null,
    roomId = null,
    reason = '',
    windowResetAt = null,
    severityStage = 'warned',
  } = {}) {
    const targetId = this.policyLeaseTargetId({ kind, tankId: tank?.id, engineId });
    const leaseKey = this.policyLeaseKeyFor({ kind, targetId, roomId });
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (this.resolveEffectivePolicyLease({ kind, tankId: tank?.id, engineId, roomId }, nowMs)) {
      return { notified: false, reason: 'already_decided' };
    }

    const existing = this.getPolicyLease(leaseKey, nowMs);
    const room = roomId ? this.store.get('rooms', roomId) : null;
    const roomLabel = room?.name || (roomId ? roomId.slice(0, 8) : '当前任务');
    const accountLabel = tank?.shortLabel || tank?.name || engineId || '当前模型账号';
    const pctText = Number.isFinite(tank?.primaryPercent) ? `${tank.primaryPercent}%` : '低余量';
    const creditsText = tank?.balanceLabel || (tank?.usage?.credits != null ? `${tank.usage.credits} credits` : '可用余额/Credits');
    const resetText = windowResetAt ? `（受限窗口预计 ${new Date(windowResetAt).toLocaleString('zh-CN', { hour12: false })} 重置）` : '';

    if (existing && existing.decision === 'pending_user' && existing.kind === kind) {
      // Upgrade existing Hub card in place ONLY within the same (kind, targetId, roomId) so buttons always match!
      if (severityStage === 'blocked_updated' && existing.status_stage !== 'blocked_updated' && existing.hub_message_id) {
        const upgradeSummary = `【状态升级 · 已暂缓提档】「${roomLabel}」关联的「${accountLabel}」当前受限（${reason || pctText}）${resetText}。因尚未收到你的授权，已保持常规安全边界，未擅自消耗 ${creditsText} 或切换连接。`;
        this.platform.room?.updateMessageCard?.(existing.hub_message_id, {
          urgent: true,
          updated_status_note: '已从预警升级为受限保持常规',
          summary: upgradeSummary,
        }, upgradeSummary);
        this.savePolicyLease(leaseKey, { status_stage: 'blocked_updated' });
        return { notified: true, updated_in_place: true, lease_key: leaseKey };
      }
      return { notified: false, reason: 'already_notified_this_window', lease_key: leaseKey };
    }

    const isEngine = kind === 'engine_unavailable';
    const title = isEngine
      ? `${roomLabel} · 手动指定引擎「${engineId || accountLabel}」受限`
      : `${roomLabel} · 「${accountLabel}」窗口仅剩 ${pctText}，是否动用 Credits？`;
    const summary = isEngine
      ? `「${roomLabel}」需要深度研究，但你手动指定的引擎「${engineId || accountLabel}」当前受限（${reason || '不可用/配额不足'}）${resetText}。程序已保持常规主模型不暗中跨连接换模型；仅针对本项目，请指示本周期处理方式（点按钮或回复本卡）。`
      : `「${roomLabel}」触发深度思考，但「${accountLabel}」订阅窗口仅剩 ${pctText}${resetText}，账号另有 ${creditsText}。程序已保守暂缓提档，未静默消耗 Credits；仅针对本项目（不自动扩大到其他项目），你希望本周期怎么处理？`;

    const policyOptions = isEngine
      ? [
          { action: 'policy_keep_standard_window', label: '本周期保持常规不换线', tone: 'primary' },
          { action: 'policy_allow_engine_fallback_window', label: '本周期本项目允许切备选深度轨' },
        ]
      : roomId
        ? [
            { action: 'policy_allow_credits_window', label: '本周期本项目允许用 Credits', tone: 'primary' },
            { action: 'policy_keep_standard_window', label: '本周期暂不用，保持常规' },
            { action: 'policy_allow_credits_project_permanent', label: '以后仅本项目始终允许用 Credits' },
          ]
        : [
            { action: 'policy_allow_credits_window', label: '本周期允许用 Credits', tone: 'primary' },
            { action: 'policy_keep_standard_window', label: '本周期暂不用，保持常规' },
            { action: 'policy_allow_credits_global_permanent', label: '全局以后始终允许用 Credits' },
          ];

    const fallbackExpiry = new Date(nowMs + 24 * 3_600_000).toISOString();
    const effectiveExpiry = windowResetAt && parseIsoMs(windowResetAt) > nowMs ? windowResetAt : fallbackExpiry;
    const res = this.surfaceDecisionCard({
      roomId,
      title,
      summary,
      decisionKind: 'model_policy',
      policyLeaseKey: leaseKey,
      policyOptions,
      urgent: severityStage === 'blocked_updated',
      badge: '模型策略提醒',
      expiresAt: effectiveExpiry,
    });
    if (res?.surfaced) {
      this.savePolicyLease(leaseKey, {
        kind,
        tank_id: tank?.id || null,
        engine_id: engineId || null,
        scope_kind: roomId ? 'room' : 'global',
        room_id: roomId || null,
        decision: 'pending_user',
        status_stage: severityStage,
        window_reset_at: windowResetAt || null,
        expires_at: effectiveExpiry,
        permanent: false,
        hub_message_id: res.message?.id || null,
        decision_id: res.decision_id || null,
        notified_at: nowIso,
      });
      return { notified: true, lease_key: leaseKey, decision_id: res.decision_id, message_id: res.message?.id || null };
    }
    return { notified: false, reason: res?.reason || 'surface_failed' };
  }

  // Unified strict validator for BOTH button clicks (including permanent lease revocation) and free-text Hub replies!
  resolveModelPolicyAction(leaseKey, action, { messageId = null, decisionId = null } = {}) {
    if (!leaseKey) reject('invalid_arguments', 'policy_lease_key is required');
    const existing = this.store.get(modelPolicyLeaseRecords, leaseKey);
    if (!existing) reject('lease_not_found', `未找到对应的策略记录：${leaseKey}`, 404);

    const cardMsgId = messageId || existing.hub_message_id;
    const cardMsg = cardMsgId ? this.platform.room?.getMessage?.(cardMsgId) : null;
    const card = cardMsg?.card || null;
    if (!card || !card.decision_id) {
      reject('card_not_found', '未找到对应的有效策略提醒卡', 404);
    }
    if (existing.decision_id && card.decision_id !== existing.decision_id) {
      reject('stale_decision_card', '该提醒卡属于已过期的旧周期，不能修改当前新周期的策略决定', 409);
    }
    if (decisionId && card.decision_id !== decisionId) {
      reject('decision_mismatch', '策略决定编号与原卡片不匹配', 409);
    }

    const cleanAct = String(action || '').trim().toLowerCase();
    if (cleanAct === 'policy_revoke') {
      if (existing.permanent !== true) {
        reject('not_permanent_lease', '该策略记录不是长期授权，无需撤销', 409);
      }
      const nowIso = new Date().toISOString();
      const saved = this.savePolicyLease(leaseKey, {
        decision: 'revoked',
        permanent: false,
        status_stage: 'revoked',
        revoked_at: nowIso,
      });
      if (existing.scope_kind === 'global') {
        const targetId = this.policyLeaseTargetId({ kind: existing.kind, tankId: existing.tank_id, engineId: existing.engine_id });
        const globalKey = this.policyLeaseKeyFor({ kind: existing.kind || 'credits_deep', targetId, roomId: null });
        if (globalKey !== leaseKey && this.store.get(modelPolicyLeaseRecords, globalKey)) {
          this.savePolicyLease(globalKey, { decision: 'revoked', permanent: false, status_stage: 'revoked', revoked_at: nowIso });
        }
      }
      this.platform.room?.updateMessageCard?.(cardMsgId, {
        status: 'revoked',
        status_label: '已撤销长期授权（恢复默认策略）',
        revocable_policy: false,
        updated_status_note: '',
        acted_at: nowIso,
      });
      return { ok: true, lease: saved, status_label: '已撤销长期授权（恢复默认策略）' };
    }

    if (card.status && card.status !== 'open') {
      reject('card_already_acted', '该策略卡片已处理完成，如需更改请直接发送新指令', 409);
    }
    if (card.expires_at && parseIsoMs(card.expires_at) > 0 && parseIsoMs(card.expires_at) <= Date.now()) {
      this.platform.room?.updateMessageCard?.(cardMsgId, {
        status: 'dismissed',
        status_label: '已过期，未改变当前策略',
        acted_at: new Date().toISOString(),
      });
      reject('card_expired', '该策略提醒卡已过窗口期失效', 409);
    }

    const allowedCardActions = new Set((card.policy_options || []).map(o => String(o.action || '').toLowerCase()));
    if (allowedCardActions.size > 0 && !allowedCardActions.has(cleanAct)) {
      reject('action_not_offered_by_card', `当前卡片未提供动作 ${cleanAct}`, 400);
    }

    const nowIso = new Date().toISOString();
    let decision = 'keep_standard';
    let permanent = false;
    let writeGlobal = false;
    let statusLabel = '已生效：本周期保持常规';

    if (cleanAct === 'policy_allow_credits_window') {
      decision = 'allow_credits';
      statusLabel = '已生效：本周期仅本项目允许使用 Credits';
    } else if (cleanAct === 'policy_allow_engine_fallback_window') {
      decision = 'allow_engine_fallback';
      statusLabel = '已生效：本周期仅本项目允许切换备选深度轨';
    } else if (cleanAct === 'policy_allow_credits_project_permanent') {
      decision = 'allow_credits';
      permanent = true;
      writeGlobal = false; // STRICT project isolation: never leaks to Room B!
      statusLabel = '已生效：仅本项目长期允许使用 Credits';
    } else if (cleanAct === 'policy_allow_credits_global_permanent') {
      decision = 'allow_credits';
      permanent = true;
      writeGlobal = true;
      statusLabel = '已生效：全局长期允许使用 Credits';
    } else if (cleanAct === 'policy_keep_standard_window') {
      decision = 'keep_standard';
      statusLabel = '已生效：本周期保持常规不额外消耗';
    } else {
      reject('invalid_card_action', `不支持的模型策略动作: ${cleanAct}`);
    }

    const saved = this.savePolicyLease(leaseKey, {
      decision,
      permanent,
      status_stage: 'decided',
      decided_at: nowIso,
      source_message_id: cardMsgId,
    });

    if (writeGlobal && existing.scope_kind === 'global') {
      const targetId = this.policyLeaseTargetId({ kind: existing.kind, tankId: existing.tank_id, engineId: existing.engine_id });
      const globalKey = this.policyLeaseKeyFor({ kind: existing.kind || 'credits_deep', targetId, roomId: null });
      if (globalKey !== leaseKey) {
        this.savePolicyLease(globalKey, {
          kind: existing.kind || 'credits_deep',
          tank_id: existing.tank_id || null,
          engine_id: existing.engine_id || null,
          scope_kind: 'global',
          room_id: null,
          decision,
          permanent: true,
          status_stage: 'decided',
          decided_at: nowIso,
          source_message_id: cardMsgId,
        });
      }
    }

    // Update Hub card ONLY AFTER lease persistence succeeds!
    this.platform.room?.updateMessageCard?.(cardMsgId, {
      status: decision === 'keep_standard' ? 'acked' : 'confirmed',
      status_label: statusLabel,
      revocable_policy: permanent,
      updated_status_note: '',
      acted_at: nowIso,
    });
    return { ok: true, lease: saved, status_label: statusLabel };
  }

  // Budget & foreground quota admission for autonomous (non-user-triggered) supervisor checks (#13 & #09)
  canDispatchAutonomous(nowMs = Date.now(), { reserveTokens = 8000 } = {}) {
    const scheduler = this.platform.attentionScheduler;
    if (!scheduler) return { allowed: true };
    const settings = this.platform.nerves?.readProactiveSettings?.() || {};
    if (settings.implicit_proactive_enabled === false) {
      return { allowed: false, reason: 'implicit_proactive_disabled' };
    }
    const reflConnId = this.platform.runtime?.reflection?.resolveReflectionModel?.()?.connection_id || null;
    const budget = scheduler.checkDailyAutonomousBudget?.(nowMs, null, { reserveTokens, scopeKey: reflConnId });
    if (budget && !budget.allowed) return { allowed: false, reason: budget.code || 'daily_budget_exhausted' };
    const activeRuns = this.platform.runtime?.activeRuns?.() || [];
    const reflQuota = scheduler._reflectionQuotaState?.();
    // Only pause on genuine upstream quota error (never hardcoded percentage thresholds).
    if (reflQuota?.quotaCritical && activeRuns.length > 0) {
      return { allowed: false, reason: 'foreground_quota_error' };
    }
    return { allowed: true };
  }

  dispatchRoomIfReady(roomId, nowMs = Date.now(), { bypassGap = false } = {}) {
    const runtimeSup = this.platform.runtime?.tensionSupervisor;
    if (!runtimeSup?.enqueueRoomReview) return false;
    if (runtimeSup.isRoomBusy?.(roomId)) return false;
    this.recoverOrphanedInFlight(roomId);

    const rec = this.getRecord(roomId);
    if (!rec || rec.manual_override === 'off') return false;
    const pending = (Array.isArray(rec.pending_triggers) ? rec.pending_triggers : []).filter(t => t && t.state !== 'in_flight');
    if (!pending.length) return false;

    const roomStopped = Boolean(this.platform.deliveries?.isRoomStopped?.(roomId));
    const readyHub = pending.filter(t => t.from_hub === true && (!t.retry_after_ms || t.retry_after_ms <= nowMs));
    const readyAuto = roomStopped ? [] : pending.filter(t => t.from_hub !== true && (!t.retry_after_ms || t.retry_after_ms <= nowMs));

    // Strictly separate Hub user-channel batches from autonomous backlog so autonomous work NEVER piggybacks without its own resource lease (#09)!
    let batch = [];
    if (readyHub.length > 0) {
      // A query queued while stopped must never borrow a later instruction's permissions.
      const readOnly = readyHub[0].read_only_stopped === true;
      const boundary = readyHub.findIndex(t => (t.read_only_stopped === true) !== readOnly);
      batch = boundary < 0 ? readyHub : readyHub.slice(0, boundary);
    } else if (readyAuto.length > 0) {
      const retryUntil = this.retryBackoffUntil.get(roomId) || 0;
      if (retryUntil > nowMs) return false;
      const readyAt = this.debounceReadyAt.get(roomId) || 0;
      if (!bypassGap && readyAt > nowMs) return false;
      const lastMs = parseIsoMs(rec.last_review_at);
      const hasUrgent = readyAuto.some(t => t?.urgent === true);
      if (!bypassGap && !hasUrgent && lastMs > 0 && (nowMs - lastMs) < REVIEW_MIN_GAP_MS) return false;
      const admission = this.canDispatchAutonomous(nowMs, { reserveTokens: 8000 });
      if (!admission.allowed) {
        if (rec.runnable !== false || rec.blocked_reason !== admission.reason) {
          this.store.save(supervisorRecords, {
            id: roomId,
            runnable: false,
            blocked_reason: admission.reason || 'budget_blocked',
            updated_at: new Date(nowMs).toISOString(),
          });
        }
        return false;
      }
      if (rec.runnable === false) {
        this.store.save(supervisorRecords, { id: roomId, runnable: true, blocked_reason: null, updated_at: new Date(nowMs).toISOString() });
      }
      batch = readyAuto;
    } else {
      return false;
    }

    const ok = runtimeSup.enqueueRoomReview(roomId, batch);
    if (ok) {
      this.debounceReadyAt.delete(roomId);
      return true;
    }
    return false;
  }

  // Deterministic 0-token tick called from AttentionScheduler.tick
  tick(nowMs = Date.now()) {
    if (this.platform.draining) return { checked: 0, dispatched: 0 };
    if (nowMs - this.lastTickMs < 15_000) return { checked: 0, dispatched: 0 };
    this.lastTickMs = nowMs;

    const allRecs = this.store.list(supervisorRecords) || [];
    const nowIso = new Date(nowMs).toISOString();
    let checked = 0;
    let dispatched = 0;

    // 1. Check due time watches (with stop_epoch & task/goal_revision cleanup!) + retro-check open operation watches settled during restart!
    for (const w of (this.store.list(supervisorWatchRecords) || [])) {
      if (!w || w.status !== 'open') continue;
      const liveEpoch = this.platform.deliveries?.roomStopEpoch?.(w.room_id) ?? 0;
      if (this.platform.deliveries?.isRoomStopped?.(w.room_id) || (w.stop_epoch ?? 0) !== liveEpoch) {
        this.store.save(supervisorWatchRecords, { id: w.id, status: 'cancelled', cancel_reason: 'room_stopped_or_epoch_changed', updated_at: nowIso });
        continue;
      }
      if (w.task_id) {
        const liveTask = this.platform.tasks?.get?.(w.task_id);
        if (!liveTask || liveTask.status === 'cancelled' || liveTask.status === 'completed'
          || (w.goal_revision != null && (liveTask.goal_revision || 1) > Number(w.goal_revision))) {
          this.store.save(supervisorWatchRecords, { id: w.id, status: 'cancelled', cancel_reason: 'task_terminal_or_goal_revised', updated_at: nowIso });
          continue;
        }
        if (w.kind === 'task_stage' && w.step_id && !w.target_status) {
          const targetStep = (liveTask.steps || []).find(s => s && s.id === w.step_id);
          if (targetStep && ['done', 'skipped'].includes(targetStep.status)) {
            this.store.save(supervisorWatchRecords, { id: w.id, status: 'cancelled', cancel_reason: 'step_already_terminal', updated_at: nowIso });
            continue;
          }
        }
      }
      if (w.kind === 'operation' && w.operation_id) {
        const op = this.resolveOperationRecord(w.operation_id, w.session_id);
        if (op && TERMINAL_OP_STATUSES.has(op.status)) {
          this.onOperationSettled(op);
        }
        continue;
      }
      if (w.kind === 'time' && w.next_check_at) {
        const dueMs = parseIsoMs(w.next_check_at);
        if (dueMs > 0 && dueMs <= nowMs) {
          this.store.save(supervisorWatchRecords, { id: w.id, status: 'triggered', triggered_at: nowIso, updated_at: nowIso });
          this.enqueueTrigger(w.room_id, {
            kind: 'watch_time_due',
            anchor: `watch_time:${w.id}`,
            watch_id: w.id,
            task_id: w.task_id || null,
            ...(Number.isSafeInteger(w.goal_revision) ? { goal_revision: w.goal_revision } : {}),
            summary: `约定复查闹钟到期：${w.reason || w.key}`,
          }, { activate: true });
        }
      }
    }

    // 2. Check active rooms: self-scheduled next_check_at alarms + real stagnation check + pending triggers
    for (const rec of allRecs) {
      if (!rec?.room_id || rec.room_id === 'global' || rec.manual_override === 'off') continue;
      checked++;
      const roomId = rec.room_id;
      const room = this.store.get('rooms', roomId);
      if (!room || room.archivedAt) continue;
      if (this.platform.deliveries?.isRoomStopped?.(roomId)) {
        const liveEpoch = this.platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;
        if ((rec.stop_epoch_seen ?? 0) < liveEpoch) {
          this.onRoomStopped(roomId, liveEpoch);
        } else if (rec.status === 'active' || (rec.pending_triggers || []).some(t => t && !t.from_hub)) {
          // Already cleaned for this stop epoch: prune any stray non-hub triggers & stay dormant WITHOUT killing an active read-only Hub query!
          const hubOnly = (rec.pending_triggers || []).filter(t => t && t.from_hub === true);
          this.cancelRoomWatches(roomId, 'room_stopped_by_user');
          this.store.save(supervisorRecords, {
            id: roomId,
            status: rec.manual_override === 'off' ? 'disabled' : 'dormant',
            next_check_at: null,
            next_check_reason: null,
            pending_triggers: hubOnly,
            updated_at: nowIso,
          });
        }
        if (this.dispatchRoomIfReady(roomId, nowMs)) dispatched++;
        continue;
      }

      if (rec.status === 'active' && rec.next_check_at) {
        const dueMs = parseIsoMs(rec.next_check_at);
        if (dueMs > 0 && dueMs <= nowMs) {
          this.store.save(supervisorRecords, { id: roomId, next_check_at: null, next_check_reason: null, updated_at: nowIso });
          this.enqueueTrigger(roomId, {
            kind: 'scheduled_checkpoint',
            anchor: `checkpoint:${roomId}`,
            summary: `自设检查点闹钟到期：${rec.next_check_reason || '周期性冷眼复核路线、并行度与产物'}`,
          }, { activate: true });
        }
      }

      // Real stagnation / under-utilization check (re-read live record so triggers enqueued earlier in this tick are respected)
      const liveRec = this.getRecord(roomId) || rec;
      if (liveRec.status === 'active') {
        // Check stagnation on active tasks AND team/external-blocked waiting tasks (rooms waiting solely on user remain quiet).
        const liveExecuteTasks = (this.platform.tasks?.rawForRoom?.(roomId) || [])
          .filter(t => t && t.intent === 'execute' && (
            t.status === 'active'
            || (t.status === 'waiting' && (t.waiting_on === 'team' || t.waiting_on === 'external'))
          ));
        if (liveExecuteTasks.length > 0) {
          const lastReviewMs = Math.max(parseIsoMs(liveRec.last_review_at), parseIsoMs(liveRec.activated_at));
          const hasPendingOrActive = (liveRec.pending_triggers || []).some(Boolean)
            || Boolean(this.platform.runtime?.tensionSupervisor?.isRoomBusy?.(roomId));
          if (lastReviewMs > 0 && (nowMs - lastReviewMs) >= STAGNATION_CHECK_INTERVAL_MS && !hasPendingOrActive) {
            const liveSessions = (this.platform.executions?.liveSessions?.() || []).filter(s =>
              !s.authority_revoked && s.control?.state === 'active' && LIVE_SESSION_STATUSES.has(s.status)
              && (s.origin_room?.id === roomId || (s.space?.kind === 'room' && s.space.id === roomId)),
            );
            const nonUserMembers = (room.members || []).filter(id => id && id !== 'user');
            const busyBotCount = new Set(liveSessions.map(s => s.execution_actor?.id || s.owner?.id).filter(Boolean)).size;
            const hasIdleCapacity = nonUserMembers.length >= 2 && busyBotCount < nonUserMembers.length;
            const hasOpenAlert = liveExecuteTasks.some(t => (t.active_alerts || []).some(a => !a.resolved) || t.stalled);
            const quietProgressMs = Math.min(...liveExecuteTasks.map(t => nowMs - (parseIsoMs(t.last_progress_at) || lastReviewMs)));
            const slowProgress = quietProgressMs >= 15 * 60_000;
            if (hasIdleCapacity || hasOpenAlert || slowProgress) {
              this.enqueueTrigger(roomId, {
                kind: 'periodic_stagnation_check',
                anchor: `stagnation:${roomId}`,
                task_id: liveExecuteTasks[0].id,
                goal_revision: liveExecuteTasks[0].goal_revision || 1,
                summary: `距上次监制巡检已过 ${Math.round((nowMs - lastReviewMs) / 60_000)} 分钟（活跃目标 ${liveExecuteTasks.length} 个、在跑会话 ${liveSessions.length} 路、在忙成员 ${busyBotCount}/${nonUserMembers.length}${hasOpenAlert ? '、含未解告警' : ''}），请抽查路线质量、并行利用率、产物与文档沉淀。`,
              }, { activate: true });
            }
          }
        }
      }

      if (this.dispatchRoomIfReady(roomId, nowMs)) dispatched++;
    }
    return { checked, dispatched };
  }
}
