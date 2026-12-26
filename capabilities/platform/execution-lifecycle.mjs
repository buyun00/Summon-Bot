import { randomUUID } from 'node:crypto';
import { eggbotRole, groupLeadRole } from '../bot-management/roles.mjs';
import { botRecords } from '../bot-management/service.mjs';
import { idOf, keyOf, reject, sameIdentity, sameRef, user } from './contract.mjs';
import { activeSessionRecords, isActiveSession, sessionRecords } from './execution-records.mjs';

const revokedAuthority = new Set(['session_authority_revoked', 'workspace_changed', 'model_binding_changed']);

export class ExecutionLifecycle {
  botStops;

  constructor({
    store, emit, manager, calls, executions, deliveries, tasks, cognitionResolver, cognitionStore, attentionSurface,
    tensionSupervisor = null, getRoom, getRuntime, getNerves, getFiles, getExec, assertSessionAuthority,
  }) {
    Object.assign(this, {
      store, emit, manager, calls, executions, deliveries, tasks, cognitionResolver, cognitionStore, attentionSurface,
      tensionSupervisor, getRoom, getRuntime, getNerves, getFiles, getExec, assertSessionAuthority,
    });
  }

  async #stopBotExternalSessions(botId, actor = user) {
    const owned = activeSessionRecords(this.store.db).filter(session =>
      !session.sharing && !session.authority_revoked &&
      (session.execution_actor?.id === botId || session.owner?.id === botId));
    const stopped = [];
    for (const session of owned) {
      const target = { kind: 'session', id: session.id };
      const { record } = this.calls.begin('stop_session', { actor });
      try {
        const res = await this.executions.stop({ target, scope: 'target_and_owned_calls' }, { actor }, record);
        stopped.push({ target, ...res });
      } catch (error) {
        this.calls.fail(record.id, error);
      }
    }
    return stopped;
  }

  stripRemovedFromSharedSessions(roomId, removedIds) {
    const removedSet = new Set(removedIds);
    const rows = this.store.db.prepare(`SELECT data FROM records INDEXED BY session_shared_room
      WHERE kind='platform-sessions' AND json_extract(data,'$.sharing') IS NOT NULL
        AND json_extract(data,'$.space.kind')='room' AND json_extract(data,'$.space.id')=?`).all(roomId);
    for (const row of rows) {
      const session = JSON.parse(row.data);
      if (!session.sharing || session.space?.kind !== 'room' || session.space.id !== roomId) continue;
      const filterPrincipals = list => (list || []).filter(p => {
        if (!p || typeof p !== 'object') return false;
        if (p.kind === 'room_members') return true;
        return !removedSet.has(p.id);
      });
      const nextSharing = {
        readers: filterPrincipals(session.sharing.readers),
        submitters: filterPrincipals(session.sharing.submitters),
        controllers: filterPrincipals(session.sharing.controllers),
      };
      this.store.save(sessionRecords, { id: session.id, sharing: nextSharing });
    }
  }

  #removeBotFromRooms(id) {
    for (const room of this.store.list('rooms')) {
      if (!room.members.includes(id)) continue;
      this.store.save('rooms', { id: room.id, members: room.members.filter(m => m !== id), revision: room.revision + 1 });
      this.deliveries.removeBase(id, room.id);
      this.stripRemovedFromSharedSessions(room.id, [id]);
    }
  }

  async archiveBot(id, revision, actor = user) {
    const bot = this.manager.archive(id, revision, actor, randomUUID());
    this.deliveries.purgePausedDeliveries(id);
    this.#removeBotFromRooms(id);
    await this.getRuntime().stopBot(id);
    await this.#stopBotExternalSessions(id, actor);
    this.manager.settleStop(id, bot.control.stop_id, 'stopped');
    const result = this.manager.view(this.manager.get(id), actor);
    this.emit('bot', result);
    this.emit('room');
    return result;
  }

  async restoreBot(id, revision, actor = user) {
    const bot = this.manager.restore(id, revision, actor);
    this.deliveries.purgePausedDeliveries(id);
    await this.getRuntime().alignBotOnEnable(id);
    const result = this.manager.view(bot, actor);
    this.emit('bot', result);
    this.getRuntime().wake();
    return result;
  }

  async deleteBot(id, revision, actor = user) {
    const before = this.manager.assertRemovable(id, revision, actor);
    await this.getRuntime().stopBot(id);
    await this.#stopBotExternalSessions(id, actor);
    this.#removeBotFromRooms(id);
    this.deliveries.removeAllForBot(id);
    const result = this.manager.remove(id, before.revision, actor);
    await this.getRuntime().disposeBot(id);
    this.emit('bot');
    this.emit('room');
    return result;
  }

  async archiveRoom(roomId, revision, actor = user) {
    const result = this.getRoom().archiveRoom(roomId, revision, actor);
    this.deliveries.purgeArchivedRoomDeliveries(result.id);
    await this.stopRoom(result.id, actor);
    await this.getRuntime()?.purgeArchivedRoom?.(result.id, result.members || []);
    this.emit('room', result);
    this.emit('webhooks', { room_id: result.id, action: 'room_archived' });
    return result;
  }

  async restoreRoom(roomId, revision, actor = user) {
    const saved = this.getRoom().restoreRoom(roomId, revision, actor, { publish: false });
    try {
      this.attentionSurface?.recordRoomEvidence?.(saved.id, {
        kind: 'user_action',
        evidenceId: `restore:${saved.id}:${saved.revision}`,
        energy: 0.85,
      });
    } catch {}
    const result = this.getRoom().publishRoom(saved);
    this.emit('webhooks', { room_id: result.id, action: 'room_restored' });
    return result;
  }

  promoteRoom(roomId, revision, actor = user, options = {}) {
    const { title, add_members, attached_workspaces, shelf_policy, deferEmit = false } = options || {};
    const saved = this.getRoom().promoteRoom(roomId, revision, actor, {
      publish: false,
      title,
      add_members,
      attached_workspaces,
      shelf_policy,
    });
    let lifecycleTension = null;
    try {
      this.attentionSurface?.syncLifecycleHalfLife?.(saved.id, 'project');
      lifecycleTension = this.attentionSurface?.recordRoomEvidence?.(saved.id, {
        kind: 'user_action',
        evidenceId: `promote:${saved.id}:${saved.revision}`,
        energy: 0.9,
        halfLifeHours: 168,
      }) || null;
    } catch {}
    const triggerPromotedWake = () => {
      try {
        const isUserActor = actor === 'user' || actor?.kind === 'user';
        if (!isUserActor) return;
        const latestRoom = this.store.get('rooms', saved.id) || saved;
        if (!latestRoom || latestRoom.archivedAt || (latestRoom.room_lifecycle || 'project') !== 'project') return;
        const memberIds = latestRoom.members || [];
        const hasSpecialist = memberIds.some(memberId => {
          if (memberId === 'user') return false;
          const bot = this.store.get('platform-bots', memberId);
          const role = bot?.built_in_role?.id || 'default';
          return role !== groupLeadRole && role !== eggbotRole;
        });
        if (hasSpecialist) return;
        const targetBotId = latestRoom.lead_bot_id
          || memberIds.find(memberId => memberId !== 'user' && this.store.get('platform-bots', memberId)?.built_in_role?.id === groupLeadRole)
          || null;
        const nerves = this.getNerves?.();
        if (!targetBotId || !nerves?.triggerFieldActivate || !lifecycleTension) return;
        nerves.triggerFieldActivate(targetBotId, lifecycleTension, {
          sourceKey: `room_promoted:${latestRoom.id}`,
          fingerprint: `promote:${latestRoom.revision}`,
          triggerType: 'room_promoted',
          bypassGuard: true,
          extraEventFields: {
            promoted_revision: latestRoom.revision,
            promoted_at: latestRoom.promoted_at || new Date().toISOString(),
          },
        });
      } catch {}
    };
    if (deferEmit) {
      return {
        room: this.getRoom().projectRoom(saved),
        emitEvents: () => {
          const out = this.getRoom().publishRoom(this.store.get('rooms', saved.id) || saved);
          triggerPromotedWake();
          return out;
        },
      };
    }
    const published = this.getRoom().publishRoom(saved);
    triggerPromotedWake();
    return published;
  }

  shelveRoom(roomId, revision, actor = user) {
    const saved = this.getRoom().shelveRoom(roomId, revision, actor, { publish: false });
    if (saved.room_lifecycle === 'focus') {
      try { this.attentionSurface?.resolveRoomLifecycleTension?.(saved.id, '用户已收下并收纳进群助手'); } catch {}
    }
    return this.getRoom().publishRoom(saved);
  }

  unshelveRoom(roomId, revision, actor = user) {
    const saved = this.getRoom().unshelveRoom(roomId, revision, actor, { publish: false });
    try {
      this.attentionSurface?.recordRoomEvidence?.(saved.id, {
        kind: 'user_action',
        evidenceId: `unshelve:${saved.id}:${saved.revision}`,
        energy: 0.85,
      });
      this.attentionSurface?.reconcile?.(Date.now(), { force: true, protectRoomIds: [saved.id] });
    } catch {}
    return this.getRoom().publishRoom(this.store.get('rooms', saved.id) || saved);
  }

  setRoomShelfPolicy(roomId, policy, revision, actor = user) {
    const saved = this.getRoom().setShelfPolicy(roomId, policy, revision, actor, { publish: false });
    if (policy === 'pinned') {
      try {
        this.attentionSurface?.recordRoomEvidence?.(saved.id, {
          kind: 'user_action',
          evidenceId: `pin:${saved.id}:${saved.revision}`,
          energy: 0.9,
        });
      } catch {}
    }
    return this.getRoom().publishRoom(saved);
  }

  dismissPromoteSuggestion(roomId, actor = user) {
    return this.getRoom().dismissPromoteSuggestion(roomId, actor);
  }

  async #stopRoomTarget(kind, item, actor, results) {
    const target = { kind, id: item.id };
    const { record } = this.calls.begin('stop_session', { actor });
    try {
      const result = await this.executions.stop({ target, scope: 'target_and_owned_calls' }, { actor }, record, {
        suppressReceipt: true,
        suppressWake: true,
      });
      const details = kind === 'conversation'
        ? { bot_id: item.bot_id, conversation_id: item.id }
        : { session_id: item.id, engine: item.engine };
      results.push({ ...details, ...result });
    } catch (error) {
      this.calls.fail(record.id, error);
    }
  }

  async stopRoom(roomId, actor = user, options = {}) {
    const room = this.getRoom().room(roomId, actor.id);
    const pauseWakeups = options.pauseWakeups !== false;

    // Stop new work and clear stale deliveries synchronously before the first await.
    const stopEpoch = this.deliveries.bumpRoomStopEpoch(room.id);
    try { this.tensionSupervisor?.onRoomStopped?.(room.id, stopEpoch); } catch {}
    try { this.cognitionResolver?.revokeTokensForRoom?.(room.id); } catch {}
    try { this.cognitionStore?.cancelFollowUpActionsFor?.({ room_id: room.id, reason: 'room_stopped_by_user' }); } catch {}
    // Cancel any update-blocked pending dispatches for this room so stopped work never revives later (P0.5)
    try {
      const nowIso = new Date().toISOString();
      for (const blk of this.store.list('dispatch-blocks')) {
        if (blk?.room_id === room.id && ['blocked_by_update', 'ready_to_resume'].includes(blk.status)) {
          this.store.save('dispatch-blocks', {
            id: blk.id,
            status: 'cancelled_stopped',
            resolved_at: nowIso,
            resolution_reason: '房间已执行停止指令，取消暂缓派工',
          });
        }
      }
    } catch {}
    const pausedWakeups = pauseWakeups
      ? this.deliveries.pauseRoomTimeWakeups(room.id, { reason: 'room_stopped_by_user' })
      : [];
    this.tasks.cancelAllForRoomSync(room.id, actor, { pauseWakeups });
    this.deliveries.purgeStoppedRoomDeliveries(room.id);
    this.deliveries.resumeRoomChain?.(room.id);
    this.emit('room', { id: room.id });
    this.emit('execution', { room_id: room.id });

    // Stop fast reads and internal deep-discuss engine runs before taking a snapshot.
    await this.getRuntime()?.fastRead?.stopRoom?.(room.id);
    await this.getRuntime()?.deepEngineRunner?.stopRoom?.(room.id);

    const conversations = this.store.db.prepare(`SELECT data FROM records WHERE kind='platform-conversations'
      AND json_extract(data,'$.space.kind')='room' AND json_extract(data,'$.space.id')=? ORDER BY created_at,rowid`)
      .all(room.id).map(row => JSON.parse(row.data));
    const sessions = activeSessionRecords(this.store.db).filter(s =>
      !s.authority_revoked &&
      (s.origin_room?.id === room.id || (s.space?.kind === 'room' && s.space.id === room.id)));

    const convResults = [];
    await Promise.allSettled(conversations.map(conv => this.#stopRoomTarget('conversation', conv, actor, convResults)));
    const covered = new Set(convResults.flatMap(r => (r.targets || []).map(t => keyOf(t.target.kind, t.target.id))));
    const sessionResults = [];
    const remaining = sessions.filter(session => !covered.has(keyOf('session', session.id)));
    await Promise.allSettled(remaining.map(session => this.#stopRoomTarget('session', session, actor, sessionResults)));

    // Stop residual runs before reconciling late deliveries and stale sessions.
    await this.getRuntime()?.stopRoom?.(room.id, room.members || []);
    this.deliveries.purgeStoppedRoomDeliveries(room.id);
    this.executions.forceStopStaleRoomSessions(room.id);
    this.emit('room', { id: room.id });
    this.emit('execution', { room_id: room.id });
    return {
      room_id: room.id,
      stop_epoch: stopEpoch,
      conversations: convResults,
      sessions: sessionResults,
      paused_wakeups: pausedWakeups,
      work_state: this.tasks.buildWorkState(room.id, { actor }),
    };
  }

  retryExecution({ target, run_id }, actor = user) {
    const ref = target?.kind ? target : { kind: 'conversation', id: idOf(target, 'conversation') };
    const record = this.executions.require(ref, { actor }, 'control');
    const roomId = record.origin_room?.id || (record.space?.kind === 'room' ? record.space.id : null);
    if (roomId && record.stop_epoch !== undefined) {
      const liveEpoch = this.deliveries?.roomStopEpoch?.(roomId) ?? 0;
      if (record.stop_epoch < liveEpoch) {
        reject('stop_epoch_stale', 'Cannot retry an execution that predates a Room stop', 409);
      }
    }
    if (record.task_id) {
      const task = this.tasks?.get?.(record.task_id);
      if (task?.gate?.locked) {
        this.tasks?.enqueueGovernanceNotice?.(roomId, {
          kind: 'soft_gate_bypass',
          task_id: task.id,
          task_title: task.title,
          actor_id: actor?.id || null,
          summary: `目标「${task.title}」在标记等待确认时被重试执行，请任务管理核对状态。`,
        });
      }
      if (task?.mandate_id) {
        const check = this.cognitionStore?.checkMandateAuthority?.(task.mandate_id, {
          action: null,
          expectedVersion: task.mandate_version ?? null,
          roomId: task.room_id || roomId || null,
        });
        if (check && !check.allowed) reject(check.code || 'mandate_inactive', check.reason, 409);
      }
    }
    const conversationId = ref.kind === 'conversation' ? record.id : (record.conversation_id || record.id);
    const retried = this.getRuntime().retrySuspended(conversationId, run_id);
    if (!retried) reject('run_not_suspended', 'No suspended run found to retry', 409);
    this.emit('execution');
    return retried;
  }

  async settleBot(id, control) {
    const task = (async () => {
      let status;
      try {
        status = (await this.getRuntime().stopBot(id)).status;
        await this.#stopBotExternalSessions(id, control.requested_by || user);
        this.deliveries.purgePausedDeliveries(id);
      } catch { status = 'unknown'; }
      this.manager.settleStop(id, control.stop_id, status === 'stopped' ? 'stopped' : 'unknown');
      this.emit('bot');
    })();
    this.botStops ??= new Set();
    this.botStops.add(task);
    try { await task; }
    catch (error) { console.error(`Summon Bot stop state could not be saved (${error.code || error.name})`); }
    finally { this.botStops.delete(task); }
  }

  #sessionDependsOn(session, ref) {
    const resources = session.resource_refs ?? [];
    const mounted = Array.isArray(session.mounted_workspaces) ? session.mounted_workspaces : [];
    if (ref.kind === 'bot') return sameIdentity(session.execution_actor, ref) &&
      (ref.model_ids.includes(session.model_binding?.connection_id ?? session.model?.connection_id) ||
        ref.workspace_ids.includes(session.workspace_ref?.id) ||
        mounted.some(item => item?.id && ref.workspace_ids.includes(item.id)) ||
        resources.some(item => item.kind === 'workspace' && ref.workspace_ids.includes(item.id)));
    if (ref.kind === 'model') return session.model_binding?.connection_id === ref.id || session.model?.connection_id === ref.id;
    if (ref.kind === 'workspace') return sameRef(session.workspace_ref, ref) || mounted.some(item => item?.id === ref.id) || resources.some(item => sameRef(item, ref));
    if (ref.kind !== 'room') return false;
    if (sameRef(session.space, ref) || sameRef(session.project_room, ref) || (!session.sharing && sameRef(session.origin_room, ref))) return true;
    return resources.some(item => {
      if (item.kind === 'file') {
        const file = this.getFiles().get(item.id);
        return file ? sameRef(file.space, ref) : this.getRoom().attachmentRooms(item.id).some(room => room.id === ref.id);
      }
      if (item.kind !== 'event') return false;
      const event = this.store.get('platform-events', item.id) ?? this.store.get('messages', item.id);
      const target = event?.target;
      return sameRef(event?.space, ref) || event?.roomId === ref.id ||
        ['session', 'conversation'].includes(target?.kind) && sameRef(this.executions.record(target)?.space, ref);
    });
  }

  #notifyRevocation(session, call, error, affected) {
    if (!session.owner_conversation_id || session.owner?.kind !== 'bot') return;
    const ownerBot = this.store.get(botRecords, session.owner.id);
    if (!ownerBot?.enabled || ownerBot.archivedAt) return;
    const event = {
      id: keyOf('execution.revoked', session.id, call.id),
      kind: 'event',
      type: 'execution.revoked',
      author: { kind: 'platform', id: 'platform' },
      bot_id: ownerBot.id,
      space: session.origin_room || { kind: 'bot', id: ownerBot.id },
      ref: { kind: 'conversation', id: session.owner_conversation_id },
      target: { kind: 'session', id: session.id },
      session_id: session.id,
      origin_room: session.origin_room || null,
      origin_message_id: session.origin_message_id || null,
      reason: error.code || 'session_authority_revoked',
      affected,
      time: new Date().toISOString(),
    };
    this.deliveries.queueEvent(event, [], false);
    this.deliveries.enqueue(ownerBot.id, event, [{ id: keyOf('revoke_notice', session.id), revision: 1, kind: 'execution_revoked' }], []);
  }

  async revokeSessions(affected) {
    const releases = [];
    for (const session of this.store.list(sessionRecords)) {
      if (session.authority_revoked) continue;
      try {
        if (!this.#sessionDependsOn(session, affected)) continue;
        this.assertSessionAuthority(session);
      } catch (error) {
        if (!revokedAuthority.has(error.code)) {
          this.emit('execution.authority_unavailable', { session_id: session.id });
          continue;
        }
        const active = isActiveSession(session);
        const call = this.store.transaction(() => {
          const record = active ? this.calls.begin('revoke_session', { actor: user }).record : null;
          this.store.save(sessionRecords, { id: session.id, authority_revoked: true, revocation_call_id: record?.id ?? null,
            revocation_stop: active ? 'pending' : null });
          if (record) this.calls.bind(record.id, { target: { kind: 'session', id: session.id }, status: 'submitted', execution_actor: session.execution_actor });
          return record;
        });
        try { this.cognitionResolver?.revokeSessionQueryTokens?.(session.id); } catch {}
        if (call) {
          releases.push(this.#stopRevoked(session, call));
          this.#notifyRevocation(session, call, error, affected);
        }
      }
    }
    await Promise.all(releases);
  }

  async #stopRevoked(session, call) {
    let outcome;
    try {
      outcome = await (session.engine === 'pi' ? this.getRuntime().pi.stop({ session, call }) : this.getExec().stop({ session, call }));
    } catch { outcome = { status: 'unknown' }; }
    const terminalStatuses = new Set(['completed', 'failed', 'stopped', 'cancelled', 'not_submitted']);
    let latestCallId = null;
    let shouldEmitStoppedReceipt = false;
    this.store.transaction(() => {
      const current = this.store.get(sessionRecords, session.id);
      if (current) {
        const patch = {};
        if (current.revocation_stop !== 'stopped') patch.revocation_stop = outcome.status;
        if (outcome.status === 'stopped' && current.status !== 'stopped') {
          patch.status = 'stopped';
          patch.safe_to_disconnect = true;
          patch.updated_at = new Date().toISOString();
        }
        if (Object.keys(patch).length) this.store.save(sessionRecords, { id: session.id, ...patch });
        latestCallId = current.latest_call_id || null;
        if (outcome.status === 'stopped' && latestCallId) {
          const latestCall = this.store.get('platform-calls', latestCallId);
          if (latestCall && !terminalStatuses.has(latestCall.status)) shouldEmitStoppedReceipt = true;
        }
      }
      this.calls.finish(call.id, 'completed', outcome);
    });
    if (shouldEmitStoppedReceipt && latestCallId) {
      try {
        this.executions.receipt(session.id, latestCallId, {
          status: 'stopped',
          position: keyOf('revoke_stop', call.id),
          safe_to_disconnect: true,
          ...(outcome.partial_snapshot ? { output: { text: outcome.partial_snapshot } } : {}),
        });
      } catch {}
    }
  }
}
