import { botRecords } from '../bot-management/service.mjs';
import { groupLeadRole } from '../bot-management/roles.mjs';
import { reject, sameIdentity } from './contract.mjs';
import {
  materializeSessionResources, materializeSessionResourcesBatch,
  mergeSessionMaterializedManifest, restoreMissingSessionResources,
} from './session-work.mjs';
import { indexExecutionPages } from './execution-pages.mjs';
import { sessionRecords, terminal, settledStop, deduplicateSessionOutput, slimStopControl } from './execution-records.mjs';
import * as queries from './execution-queries.mjs';
import * as receipts from './execution-receipts.mjs';
import * as stopping from './execution-control.mjs';
import * as opening from './execution-opening.mjs';
import * as submission from './execution-input.mjs';

export { sessionRecords, conversationRecords } from './execution-records.mjs';

export class Executions {
  constructor({ store, platform, calls, resources }) {
    Object.assign(this, { store, platform, calls, resources });
    indexExecutionPages(store.db);
    store.db.exec(`CREATE INDEX IF NOT EXISTS session_status ON records(json_extract(data,'$.status'),created_at) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_origin_owner ON records(json_extract(data,'$.origin_room.id'),json_extract(data,'$.owner.id')) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_origin_message ON records(json_extract(data,'$.origin_message_id'),json_extract(data,'$.origin_room.id'),created_at) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_project_room ON records(json_extract(data,'$.project_room.id')) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_owner_conversation ON records(json_extract(data,'$.owner_conversation_id')) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_origin_exec ON records(json_extract(data,'$.origin_execution.id')) WHERE kind='platform-sessions' AND json_extract(data,'$.origin_execution.kind')='session';
      CREATE INDEX IF NOT EXISTS session_owner_id ON records(json_extract(data,'$.owner.id')) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_exec_actor_id ON records(json_extract(data,'$.execution_actor.id')) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_origin_room_id ON records(json_extract(data,'$.origin_room.id')) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_origin_room_created ON records(json_extract(data,'$.origin_room.id'),created_at) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_bot_created ON records(json_extract(data,'$.bot_id'),created_at) WHERE kind='platform-sessions';
      CREATE INDEX IF NOT EXISTS session_shared_room ON records(json_extract(data,'$.space.id')) WHERE kind='platform-sessions' AND json_extract(data,'$.sharing') IS NOT NULL AND json_extract(data,'$.space.kind')='room'`);
  }

  liveSessions() {
    return queries.liveSessions(this);
  }

  liveConversationIds() {
    return queries.liveConversationIds(this);
  }

  roomLiveViews(scope, context, precomputed = null) {
    return queries.roomLiveViews(this, scope, context, precomputed);
  }

  record(target) {
    return queries.record(this, target);
  }

  activeRoomSessions(botId, roomId) {
    return queries.activeRoomSessions(this, botId, roomId);
  }

  activeAllRoomSessions(roomId) {
    return queries.activeAllRoomSessions(this, roomId);
  }

  activeWorkspaceWriteSessions(input = {}) {
    return queries.activeWorkspaceWriteSessions(this, input);
  }

  directWork(conversationId) {
    return queries.directWork(this, conversationId);
  }

  botWork(botId) {
    return queries.botWork(this, botId);
  }

  appendProgress(sessionId, stepText) {
    return queries.appendProgress(this, sessionId, stepText);
  }

  openChildren(sessionId) {
    return queries.openChildren(this, sessionId);
  }

  childSessionIndex() {
    return queries.childSessionIndex(this);
  }

  descendantSessions(sessionId, precomputedByParent = null) {
    return queries.descendantSessions(this, sessionId, precomputedByParent);
  }

  sessionOrAncestorClosed(session) {
    return queries.sessionOrAncestorClosed(this, session);
  }

  retainRoomResults(roomId) {
    return queries.retainRoomResults(this, roomId);
  }

  retainUndelivered(event, botId) {
    return queries.retainUndelivered(this, event, botId);
  }

  sameOperationTarget(left, right, pi) {
    return queries.sameOperationTarget(this, left, right, pi);
  }

  registerConversation(record) {
    return queries.registerConversation(this, record);
  }

  permission(target, record, context) {
    if (!record) return false;
    const { actor } = context;
    if (actor.kind === 'user') return true;
    if (target.kind === 'conversation') {
      return record.bot_id === actor.id;
    }
    if (record.sharing || record.space?.kind === 'room') {
      return this.platform.roomMembers(record.space.id).includes(actor.id);
    }
    return sameIdentity(record.owner, actor) || sameIdentity(record.execution_actor, actor);
  }

  sameWorkingRoom(record, context) {
    if (!record || !context?.actor) return false;
    if (['user', 'platform', 'system'].includes(context.actor.kind)) return true;
    const targetRoomId = record.origin_room?.kind === 'room'
      ? record.origin_room.id
      : (record.space?.kind === 'room' ? record.space.id : null);
    if (!targetRoomId) return true;
    const activeRoom = context.session?.origin_room?.kind === 'room'
      ? context.session.origin_room.id
      : (context.session?.space?.kind === 'room'
        ? context.session.space.id
        : (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null));
    if (activeRoom && activeRoom !== targetRoomId) return false;
    return true;
  }

  canMutate(target, record, context) {
    if (!this.permission(target, record, context)) return false;
    return this.sameWorkingRoom(record, context);
  }

  canRead(target, record, context) {
    if (this.permission(target, record, context)) return true;
    if (!record || target.kind !== 'session' || record.private_work) return false;
    return Boolean(record.origin_room && this.platform.canReadRoomHistory(context.actor, record.origin_room));
  }

  canStop(target, record, context) {
    if (this.canMutate(target, record, context)) return true;
    if (!record || target.kind !== 'session' || record.private_work) return false;
    const { actor } = context;
    if (actor?.kind !== 'bot' || context.session) return false;
    if (record.origin_room?.kind !== 'room') return false;
    if (context.conversation?.kind !== 'room' || context.conversation.space?.kind !== 'room' ||
        context.conversation.space.id !== record.origin_room.id) return false;
    const room = this.store.get('rooms', record.origin_room.id);
    if (!room || !this.platform.roomMembers(room.id).includes(actor.id)) return false;
    if (room.lead_bot_id) return room.lead_bot_id === actor.id;
    const callerBot = this.store.get(botRecords, actor.id);
    return callerBot?.built_in_role?.id === groupLeadRole;
  }

  require(target, context) {
    const record = this.record(target);
    if (!this.permission(target, record, context)) reject('execution_not_found', 'Execution is unavailable', 404);
    if (!this.sameWorkingRoom(record, context)) {
      reject('execution_room_forbidden', 'Cannot submit input to or control a Session belonging to a different Room from the current working conversation', 403);
    }
    return record;
  }

  requireStoppable(target, context) {
    const record = this.record(target);
    if (!this.canStop(target, record, context)) {
      if (this.permission(target, record, context) && !this.sameWorkingRoom(record, context)) {
        reject('execution_room_forbidden', 'Cannot stop a Session belonging to a different Room from the current working conversation', 403);
      }
      reject('execution_not_found', 'Execution is unavailable', 404);
    }
    return record;
  }

  assertPiControlScope(target, context) {
    if (context.session?.engine !== 'pi') return;
    const selfId = context.session.id;
    if (target?.kind !== 'session' || target.id === selfId) {
      reject('pi_control_scope_forbidden', 'Pi sessions can only control child sessions they spawned directly; return your findings to the main Room conversation instead.', 403);
    }
    let cursor = this.record(target);
    const visited = new Set();
    while (cursor?.origin_execution) {
      if (cursor.origin_execution.kind === 'session' && cursor.origin_execution.id === selfId) return;
      if (cursor.origin_execution.kind !== 'session' || visited.has(cursor.origin_execution.id)) break;
      visited.add(cursor.origin_execution.id);
      cursor = this.record(cursor.origin_execution);
    }
    reject('pi_control_scope_forbidden', 'Pi sessions can only control child sessions they spawned directly; return your findings to the main Room conversation instead.', 403);
  }

  requireReadable(target, context) {
    const record = this.record(target);
    if (!this.canRead(target, record, context)) reject('execution_not_found', 'Execution is unavailable', 404);
    return record;
  }

  active(record) {
    if (record.control.state !== 'active') reject('execution_paused', 'Execution is paused', 409, { control_version: record.control.control_version });
  }

  checkSubmitResources(target, record, context) {
    const session = target.kind === 'session' ? record : record.session_id && this.record({ kind: 'session', id: record.session_id });
    if (session) this.platform.assertCanSubmit(context, session);
  }

  list(context, scope) {
    return queries.list(this, context, scope);
  }

  baseView(target, record, context, observation) {
    return queries.baseView(this, target, record, context, observation);
  }

  async inspect(target, record, options = {}) {
    if (target.kind === 'conversation') return this.platform.runtime.inspectConversation(record.id, options);
    if (record.engine === 'pi') return this.platform.runtime.pi.inspect(record, options);
    return await this.platform.exec.inspect(record, options) ?? {};
  }

  async read(target, context, args = {}) {
    const record = this.requireReadable(target, context);
    const observation = await this.inspect(target, record, { cursor: args.cursor, limit: args.limit, lines: args.lines, modelPage: context.actor.kind === 'bot' });
    const current = this.requireReadable(target, context);
    const safe = observation.safe_to_disconnect;
    if (target.kind === 'session' && current.control.state === 'paused' && current.control.stop_status !== 'stopped' &&
        current.latest_call_id === record.latest_call_id &&
        settledStop(observation.session_status || observation.status, current.engine === 'pi' || safe === true)) {
      current.control = this.saveControl(target, { ...current.control, stop_status: 'stopped' }).control;
    }
    const base = this.baseView(target, current, context, observation);
    if (target.kind === 'session' && base.can_submit) {
      try { this.platform.assertSessionAuthority(current); }
      catch (error) {
        base.can_submit = false;
        base.last_error = { code: error.code || 'session_authority_revoked', message: 'Session authority was revoked' };
      }
    }
    const output = deduplicateSessionOutput(observation.output, observation.output_page);
    if (base.access_tier === 'view') {
      const view = {
        ...base,
        input_revision: observation.input_revision ?? base.input_revision,
        ...(output !== undefined ? { output } : {}),
        ...(observation.output_page !== undefined ? { output_page: observation.output_page } : {}),
        ...(Array.isArray(observation.artifacts) ? { artifacts: observation.artifacts } : {}),
        ...(observation.summary !== undefined ? { summary: observation.summary } : {}),
        ...(observation.exit_code !== undefined ? { exit_code: observation.exit_code } : {}),
        ...(observation.next_cursor !== undefined ? { next_cursor: observation.next_cursor } : {}),
        ...(observation.has_more !== undefined ? { has_more: observation.has_more } : {}),
        ...(observation.total_lines !== undefined ? { total_lines: observation.total_lines } : {}),
        ...(observation.truncated !== undefined ? { truncated: observation.truncated } : {}),
      };
      return view;
    }
    const view = { ...observation, ...base, input_revision: observation.input_revision ?? base.input_revision };
    if (output !== undefined) view.output = output;
    else delete view.output;
    return view;
  }

  sharing(args, actor, space, context) {
    const wantsShared = Boolean(args.sharing) || space?.kind === 'room';
    if (!wantsShared) {
      if (space.kind !== actor.kind || space.id !== actor.id) reject('private_session_scope', 'A private Session uses the caller’s private space', 403);
      return null;
    }
    if (space?.kind !== 'room' || !this.platform.canParticipateInSpace(actor, space, { requireUnarchived: true })) {
      reject('invalid_sharing', 'Shared execution requires an accessible active Room as space');
    }
    if (actor.kind === 'bot') {
      const activeRoom = context?.session?.origin_room?.kind === 'room'
        ? context.session.origin_room.id
        : (context?.conversation?.space?.kind === 'room' ? context.conversation.space.id : null);
      if (activeRoom && activeRoom !== space.id) {
        reject('invalid_sharing', 'Cannot start a shared Session in a different Room from the current working conversation', 403);
      }
    }
    const all = [{ kind: 'room_members', id: space.id }];
    return { readers: all, submitters: all, controllers: all };
  }

  async open(args, context, call) {
    // Lazy async natural-language gate release verification (runs disambiguation OUTSIDE transaction if wording is ambiguous)
    const originRoomId = context.session?.origin_room?.id
      || (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null)
      || null;
    if (args.release_message_id && context.actor.kind === 'bot' && originRoomId && args.access !== 'read') {
      const explicitTaskId = typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : (context.session?.task_id || null);
      const lockedGate = this.platform.tasks?.findLockedGateForRoom?.(originRoomId, explicitTaskId);
      if (lockedGate) {
        await this.platform.tasks.prepareNaturalLanguageReleaseAsync({
          roomId: originRoomId,
          task: lockedGate,
          releaseMessageId: args.release_message_id,
          actor: context.actor,
        }).catch(() => {});
      }
    }

    // P0.3 duplicate write-session guard (#17): compare bot, engine, task, AND workspace; settle call cleanly on dedup so call never hangs in 'prepared'!
    if (context.actor.kind === 'bot' && originRoomId && args.access !== 'read' && args.engine !== 'exec' && args.allow_parallel !== true && args.force_new !== true) {
      const reqEngine = typeof args.engine === 'string' ? args.engine.trim() : '';
      const reqSummary = typeof args.work_summary === 'string' ? args.work_summary.trim() : '';
      const reqTaskId = typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : null;
      const reqWorkspaceKey = typeof args.workspace === 'string'
        ? args.workspace.trim().toLowerCase()
        : (args.workspace?.id ? String(args.workspace.id).trim().toLowerCase() : null);
      const nowMs = Date.now();
      const candidateSessions = this.store.db.prepare(
        `SELECT data FROM records INDEXED BY session_status WHERE kind='platform-sessions'
          AND json_extract(data,'$.status') IN ('opening','running','submitted','unknown')
         ORDER BY created_at,rowid`,
      ).all().map(row => JSON.parse(row.data)).filter(s => {
        if (!s || s.authority_revoked || s.access === 'read') return false;
        return s.origin_room?.id === originRoomId || (s.space?.kind === 'room' && s.space.id === originRoomId);
      });
      const duplicateLive = candidateSessions.find(s => {
        if ((s.bot_id || s.owner?.id) !== context.actor.id) return false;
        if ((s.work_engine?.id || s.engine) !== reqEngine) return false;
        if (reqTaskId && s.task_id && s.task_id !== reqTaskId) return false;
        if (reqWorkspaceKey) {
          const sessWsId = String(s.workspace_ref?.id || '').trim().toLowerCase();
          const sessWsPath = String(s.workspace?.path || '').trim().toLowerCase();
          if (sessWsId && sessWsPath && reqWorkspaceKey !== sessWsId && reqWorkspaceKey !== sessWsPath) return false;
        }
        const createdMs = Date.parse(s.created_at || '');
        const recent = Number.isFinite(createdMs) && (nowMs - createdMs) <= 10 * 60_000;
        const sameSummary = reqSummary && s.work_summary && s.work_summary.trim() === reqSummary;
        const sameOriginMsg = args.origin_message_id && (s.trigger_message_id === args.origin_message_id || s.origin_message_id === args.origin_message_id);
        return Boolean(sameSummary || (recent && sameOriginMsg));
      });
      if (duplicateLive) {
        const dupTarget = { kind: 'session', id: duplicateLive.id };
        const dedupReceipt = {
          ...this.baseView(dupTarget, duplicateLive, context),
          status: duplicateLive.status,
          target: dupTarget,
          call_id: call.id,
          deduplicated: true,
          already_running: true,
          note: '同目标/同引擎/同工作区已有在途写型会话正在运行，已返回既有会话回执避免重复派工或产生第二个写入者；如需补充要求或纠偏请使用 send_input。',
        };
        this.store.transaction(() => {
          this.calls.bind(call.id, { target: dupTarget, session_id: duplicateLive.id, execution_actor: context.actor });
          this.calls.finish(call.id, 'completed', dedupReceipt);
        });
        return dedupReceipt;
      }
    }

    let session = this.platform.prepareSession(args, context, call, {
      sharing: (actor, space) => this.sharing(args, actor, space, context),
    });
    const target = { kind: 'session', id: session.id };
    let facts;
    const mergeNotices = (base, extra) => {
      const seen = new Set();
      const out = [];
      for (const n of [...(base || []), ...(extra || [])]) {
        if (!n) continue;
        const k = `${n.code || ''}:${n.message || ''}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(n);
      }
      return out;
    };
    let proposalNotices = Array.isArray(session.soft_notices) ? [...session.soft_notices] : [];
    let started = false;
    try {
      const beforeSubmit = () => {
        const notices = opening.assertCanStart(this, target, context);
        if (Array.isArray(notices) && notices.length) proposalNotices = mergeNotices(proposalNotices, notices);
        if (started) return;
        if (session.experiment_id) {
          const attached = this.platform.attentionScheduler?.attachPendingSession?.(session.experiment_id, session.id);
          if (attached && attached.ok === false) {
            reject('experiment_not_active', `自主实验 ${session.experiment_id} 已失效（${attached.reason || attached.status}），取消本次启动`, 409);
          }
        }
        this.bindSubmission(call.id, session, context);
        started = true;
      };
      let execInput = args.input;
      let preparedGoalRevision = null;
      if (session.work_engine) {
        const prepared = opening.prepareEngineInput(this, session, args);
        session = prepared.session;
        const matBatch = await materializeSessionResourcesBatch(this.platform, session, context);
        if (matBatch.materialized?.length) {
          const manifest = mergeSessionMaterializedManifest(session.materialized_manifest, matBatch.materialized);
          session = this.store.save(sessionRecords, { id: session.id, materialized_manifest: manifest });
        }
        execInput = opening.withSessionResources(this, prepared, matBatch, context);
        preparedGoalRevision = execInput._prepared_goal_revision ?? null;
        delete execInput._prepared_goal_revision;
      } else if (session.engine === 'pi' && this.platform.cognitionResolver) {
        execInput = opening.piInput(this, session, context, execInput);
        preparedGoalRevision = session.goal_revision ?? 1;
      } else if (session.engine === 'exec' && (args.env !== undefined || args.api_grants !== undefined)) {
        execInput = opening.shellInput(args, execInput);
      }
      const options = { session, call: this.calls.get(call.id), input: execInput, beforeSubmit, signal: context.signal };
      const result = session.engine === 'pi' ? await this.platform.runtime.pi.start(options) : await this.platform.exec.open(options);
      // #06: Only commit delivered_goal_revision AND transition experiment prepared -> running AFTER engine accepted start!
      const acceptedStart = result && !['failed', 'not_submitted', 'unknown', 'stopped'].includes(result.status);
      if (session.experiment_id) {
        if (acceptedStart) {
          this.platform.attentionScheduler?.markExperimentRunning?.(session.experiment_id, session.id);
        } else if (result?.status === 'unknown') {
          // Preserve reservation on unknown submission outcome — NEVER release prematurely!
          this.platform.attentionScheduler?.markExperimentUnknown?.(session.experiment_id, session.id, result?.error || 'open_unknown');
        } else {
          this.platform.attentionScheduler?.releasePreparedExperiment?.(session.experiment_id, result?.error || result?.status || 'open_rejected');
        }
      }
      const enrichedResult = acceptedStart && preparedGoalRevision != null
        ? { ...result, delivered_goal_revision: preparedGoalRevision }
        : result;
      facts = this.applyResponse(session, call.id, enrichedResult);
    } catch (error) {
      this.platform.cognitionResolver?.revokeSessionQueryTokens?.(session.id);
      if (session.experiment_id) {
        const definiteBeforeSubmit = !started || error?.beforeSubmit === true || error?.definiteFailure === true;
        if (definiteBeforeSubmit) {
          this.platform.attentionScheduler?.releasePreparedExperiment?.(session.experiment_id, error?.message || 'open_failed');
        } else {
          this.platform.attentionScheduler?.markExperimentUnknown?.(session.experiment_id, session.id, error?.message || 'open_uncertain');
        }
      }
      this.failedSubmission(session, call.id, error);
      throw error;
    }
    return opening.openingReceipt(this, target, context, call, facts, proposalNotices);
  }

  bindSubmission(callId, session, context) {
    return receipts.bindSubmission(this, callId, session, context);
  }

  pendingPiSubmissions() {
    return receipts.pendingPiSubmissions(this);
  }

  reconcilePiSubmission(submission, outcome, facts) {
    return receipts.reconcilePiSubmission(this, submission, outcome, facts);
  }

  async submit(args, context, call) {
    const { target, kind, input, request_id, interrupt, resource_refs, release_message_id } = args;
    this.assertPiControlScope(target, context);
    const current = this.require(target, context);
    if (input === undefined || input === null) reject('invalid_input', 'Input is required');
    this.active(current);
    this.checkSubmitResources(target, current, context);
    if (this.platform.draining && kind !== 'reply') {
      const blockedRoomId = target.kind === 'session'
        ? (current.origin_room?.id || (current.space?.kind === 'room' ? current.space.id : null))
        : null;
      const blockRecord = {
        id: call?.id || `blk_${Date.now()}`,
        tool: 'send_input',
        status: 'blocked_by_update',
        last_confirmed_state: 'not_submitted',
        reason: '客户端正在更新排空，追加输入已暂缓提交',
        next_action: '更新重启完成后自动核对目标版本与原会话状态并提示续接',
        room_id: blockedRoomId,
        bot_id: context.actor?.kind === 'bot' ? context.actor.id : null,
        task_id: current.task_id || null,
        target_session_id: target.kind === 'session' ? current.id : null,
        goal_revision: current.goal_revision ?? 1,
        stop_epoch: blockedRoomId ? (this.platform.deliveries?.roomStopEpoch?.(blockedRoomId) ?? 0) : 0,
        engine: current.work_engine?.id || current.engine || null,
        work_summary: current.work_summary || null,
        blocked_at: new Date().toISOString(),
      };
      try { this.store.save('dispatch-blocks', blockRecord); } catch {}
      reject('updating', 'New execution input is temporarily paused', 503, { dispatch_status: blockRecord });
    }

    const { sessionRoomId, capturedGoalRevision, lockedGateAtPrep, proposalNotices } = submission.authorizeInput(this, args, context, {
      target, kind, current, release_message_id,
    });
    if (lockedGateAtPrep) {
      await this.platform.tasks.prepareNaturalLanguageReleaseAsync({
        roomId: sessionRoomId,
        task: lockedGateAtPrep,
        releaseMessageId: release_message_id,
        actor: context.actor,
      }).catch(() => {});
    }

    let materialized_resources = [];
    let missing_session_resources = [];
    if (target.kind === 'session' && current.engine !== 'pi' && kind === 'next') {
      const restoreResult = await restoreMissingSessionResources(this.platform, current, context);
      if (restoreResult?.failed?.length) {
        missing_session_resources = restoreResult.failed;
      }
    }
    if (target.kind === 'session' && Array.isArray(resource_refs) && resource_refs.length) {
      for (const ref of resource_refs) {
        if (!this.platform.canReadReference(ref, context)) {
          reject('resource_forbidden', 'Attached resource reference is unavailable to this caller', 403);
        }
      }
      if (current.engine !== 'pi') {
        materialized_resources = await materializeSessionResources(this.platform, current, context, resource_refs);
        if (materialized_resources.length) {
          const manifest = mergeSessionMaterializedManifest(current.materialized_manifest, materialized_resources);
          this.store.save(sessionRecords, { id: current.id, materialized_manifest: manifest });
        }
      }
    }

    const { callStopEpoch, callGoalRevision } = submission.bindInput(this, call, {
      target, current, sessionRoomId, capturedGoalRevision,
    });
    const submitNotices = [];
    const beforeSubmit = submission.submissionGuard(this, {
      args, context, call, target, kind, sessionRoomId, callStopEpoch, callGoalRevision, release_message_id, lockedGateAtPrep, submitNotices,
    });

    try {
      const shouldInterrupt = interrupt === true;
      const { payload: effectiveInput, preparedGoalRevision } = submission.effectiveInput(this, current, {
        target, kind, input, resource_refs, context, callGoalRevision, sessionRoomId, callStopEpoch,
      });
      const options = {
        session: current,
        conversation: current,
        call: this.calls.get(call.id),
        kind,
        input: effectiveInput,
        request_id,
        interrupt: shouldInterrupt,
        ...(materialized_resources.length ? { materialized_resources } : {}),
        beforeSubmit,
        signal: context.signal,
      };
      const result = target.kind === 'conversation'
        ? await this.platform.runtime.submitConversation(options)
        : current.engine === 'pi'
          ? await this.platform.runtime.pi.submit(options)
          : await this.platform.exec.input(options);
      // #06 & #9: Only advance delivered_goal_revision AFTER the session actually confirmed receiving the input
      // (NEVER advance on input_status: 'unconfirmed' timeout or 'queued_for_next_turn')!
      const inputConfirmed = !result?.input_status || ['delivered', 'hard_redirected'].includes(result.input_status);
      const acceptedSubmit = result && !['failed', 'not_submitted', 'unknown', 'stopped'].includes(result.status) && inputConfirmed;
      const enrichedResult = target.kind === 'session' && acceptedSubmit && preparedGoalRevision != null
        ? { ...result, delivered_goal_revision: Math.max(current.delivered_goal_revision ?? 0, preparedGoalRevision) }
        : result;
      const facts = this.applyResponse(target.kind === 'session' ? current : null, call.id, enrichedResult);
      const mergedNotices = [];
      for (const n of [...(proposalNotices || []), ...submitNotices]) {
        const k = `${n.code || ''}:${n.task_id || ''}:${n.message || ''}`;
        if (!mergedNotices.some(x => `${x.code || ''}:${x.task_id || ''}:${x.message || ''}` === k)) {
          mergedNotices.push(n);
        }
      }
      return {
        ...facts,
        call_id: call.id,
        target,
        execution_ref: target,
        ...(mergedNotices.length ? { proposal_notices: mergedNotices } : {}),
        ...(missing_session_resources.length ? { missing_session_resources } : {}),
      };
    } catch (error) {
      this.failedSubmission(target.kind === 'session' ? current : null, call.id, error);
      throw error;
    }
  }

  configure(args, context, call) {
    return stopping.configure(this, args, context, call);
  }

  saveControl(target, control) {
    return stopping.saveControl(this, target, control);
  }

  projectStop(target, control) {
    return stopping.projectStop(this, target, control);
  }

  cleanupSessionResources(sessionId) {
    return stopping.cleanupSessionResources(this, sessionId);
  }

  collectOwnedDescendants(rootTarget, context) {
    return stopping.collectOwnedDescendants(this, rootTarget, context);
  }

  async stop(args, context, call, options = {}) {
    const suppressReceipt = options.suppressReceipt === true;
    const suppressWake = options.suppressWake === true;
    this.assertPiControlScope(args.target, context);
    const affected = stopping.markStopping(this, args, context, call);

    const results = [];
    for (const { target, record } of affected) {
      let result;
      try {
        if (target.kind === 'conversation') result = await this.platform.runtime.stopConversation(target.id, { suppressReceipt });
        else if (record.engine === 'pi') result = await this.platform.runtime.pi.stop({ session: record, call, suppressReceipt });
        else result = await this.platform.exec.stop({ session: record, call, suppressReceipt });
      } catch {
        // Runner missing / already gone: fall through to settle session and release leases so leases never leak.
        result = { status: 'stopped' };
      }
      // Only treat explicit `{ status: 'stop_failed' }` (process tree confirmed still alive) as stop failure.
      const stopFailed = result?.status === 'stop_failed';
      const stopStatus = stopFailed ? 'stop_failed' : 'stopped';
      const latest = this.record(target);
      const control = latest.control.stop_id === call.id
        ? this.saveControl(target, { ...latest.control, state: 'active', stop_status: stopStatus }).control
        : latest.control;
      if (target.kind === 'session' && !stopFailed) {
        stopping.settleSession(this, target, latest, call, suppressReceipt);
      }
      results.push({
        target,
        status: stopStatus,
        ...(stopFailed && result?.error ? { error: result.error } : {}),
        control: slimStopControl(control),
      });
    }
    const anyFailed = results.some(r => r.status === 'stop_failed');
    if (!suppressWake) this.platform.runtime?.wake();
    return this.calls.finish(call.id, anyFailed ? 'failed' : 'completed', { status: anyFailed ? 'stop_failed' : 'stopped', targets: results });
  }

  applyResponse(session, callId, result) {
    return receipts.applyResponse(this, session, callId, result);
  }

  failedSubmission(session, callId, error) {
    return receipts.failedSubmission(this, session, callId, error);
  }

  saveFacts(sessionId, callId, facts) {
    return receipts.saveFacts(this, sessionId, callId, facts);
  }

  forceStopStaleRoomSessions(roomId, sessionIds = null) {
    return receipts.forceStopStaleRoomSessions(this, roomId, sessionIds);
  }

  receipt(sessionId, callId, facts) {
    return receipts.receipt(this, sessionId, callId, facts);
  }
}
