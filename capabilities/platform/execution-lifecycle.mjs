import { randomUUID } from 'node:crypto';
import { botRecords } from '../bot-management/service.mjs';
import { idOf, keyOf, reject, sameIdentity, sameRef, user } from './contract.mjs';
import { sessionRecords } from './executions.mjs';

const revokedAuthority = new Set(['session_authority_revoked', 'workspace_changed', 'model_binding_changed']);

export async function stopBotExternalSessions(platform, botId, actor = user) {
  const owned = platform.activeSessionRecords().filter(session =>
    !session.sharing && !session.authority_revoked &&
    (session.execution_actor?.id === botId || session.owner?.id === botId));
  const stopped = [];
  for (const session of owned) {
    const target = { kind: 'session', id: session.id };
    const { record } = platform.calls.begin('stop_session', { actor });
    try {
      const res = await platform.executions.stop({ target, scope: 'target_and_owned_calls' }, { actor }, record);
      stopped.push({ target, ...res });
    } catch (error) {
      platform.calls.fail(record.id, error);
    }
  }
  return stopped;
}

export function stripRemovedFromSharedSessions(platform, roomId, removedIds) {
  const removedSet = new Set(removedIds);
  const rows = platform.store.db.prepare(`SELECT data FROM records INDEXED BY session_shared_room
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
    platform.store.save(sessionRecords, { id: session.id, sharing: nextSharing });
  }
}

export async function archiveBot(platform, id, revision, actor = user) {
  const bot = platform.manager.archive(id, revision, actor, randomUUID());
  platform.deliveries.purgePausedDeliveries(id);
  for (const room of platform.store.list('rooms')) {
    if (!room.members.includes(id)) continue;
    platform.store.save('rooms', { id: room.id, members: room.members.filter(m => m !== id), revision: room.revision + 1 });
    platform.removeRoomBase(id, room.id);
    platform.stripRemovedFromSharedSessions(room.id, [id]);
  }
  await platform.runtime.stopBot(id);
  await platform.stopBotExternalSessions(id, actor);
  platform.manager.settleStop(id, bot.control.stop_id, 'stopped');
  const result = platform.manager.view(platform.getBot(id), actor);
  platform.emit('bot', result);
  platform.emit('room');
  return result;
}

export async function restoreBot(platform, id, revision, actor = user) {
  const bot = platform.manager.restore(id, revision, actor);
  platform.deliveries.purgePausedDeliveries(id);
  await platform.runtime.alignBotOnEnable(id);
  const result = platform.manager.view(bot, actor);
  platform.emit('bot', result);
  platform.runtime.wake();
  return result;
}

export async function deleteBot(platform, id, revision, actor = user) {
  const before = platform.manager.assertRemovable(id, revision, actor);
  await platform.runtime.stopBot(id);
  await platform.stopBotExternalSessions(id, actor);
  for (const room of platform.store.list('rooms')) {
    if (!room.members.includes(id)) continue;
    platform.store.save('rooms', { id: room.id, members: room.members.filter(m => m !== id), revision: room.revision + 1 });
    platform.removeRoomBase(id, room.id);
    platform.stripRemovedFromSharedSessions(room.id, [id]);
  }
  platform.deliveries.removeAllForBot(id);
  const result = platform.manager.remove(id, before.revision, actor);
  await platform.runtime.disposeBot(id);
  platform.emit('bot');
  platform.emit('room');
  return result;
}

export async function archiveRoom(platform, roomId, revision, actor = user) {
  const result = platform.room.archiveRoom(roomId, revision, actor);
  platform.deliveries.purgeArchivedRoomDeliveries(result.id);
  await platform.stopRoom(result.id, actor);
  await platform.runtime?.purgeArchivedRoom?.(result.id, result.members || []);
  platform.emit('room', result);
  platform.emit('webhooks', { room_id: result.id, action: 'room_archived' });
  return result;
}

export async function restoreRoom(platform, roomId, revision, actor = user) {
  const result = platform.room.restoreRoom(roomId, revision, actor);
  platform.emit('room', result);
  platform.emit('webhooks', { room_id: result.id, action: 'room_restored' });
  return result;
}

export async function stopRoom(platform, roomId, actor = user, options = {}) {
  const room = platform.room.room(roomId, actor.id);
  const pauseWakeups = options.pauseWakeups !== false;

  // 0. Synchronous fence & immediate state wipe (<10ms): bump stop_epoch, pause time wakeups,
  // revoke room cognition query tokens, clear active tasks & pending deliveries.
  const stopEpoch = platform.deliveries.bumpRoomStopEpoch(room.id);
  try { platform.cognitionResolver?.revokeTokensForRoom?.(room.id); } catch {}
  const pausedWakeups = pauseWakeups
    ? platform.deliveries.pauseRoomTimeWakeups(room.id, { reason: 'room_stopped_by_user' })
    : [];
  platform.tasks.cancelAllForRoomSync(room.id, actor, { pauseWakeups });
  platform.deliveries.purgeStoppedRoomDeliveries(room.id);
  platform.deliveries.resumeRoomChain?.(room.id);
  platform.emit('room', { id: room.id });
  platform.emit('execution', { room_id: room.id });

  // 1. Parallel shutdown of fast-read, all room conversations, and all active room sessions (~1.5s bounded)
  await platform.runtime?.fastRead?.stopRoom?.(room.id);

  const conversations = platform.store.db.prepare(`SELECT data FROM records WHERE kind='platform-conversations'
    AND json_extract(data,'$.space.kind')='room' AND json_extract(data,'$.space.id')=? ORDER BY created_at,rowid`)
    .all(room.id).map(row => JSON.parse(row.data));
  const sessions = platform.activeSessionRecords().filter(s =>
    !s.authority_revoked &&
    (s.origin_room?.id === room.id || (s.space?.kind === 'room' && s.space.id === room.id)));

  const convResults = [];
  await Promise.allSettled(conversations.map(async conv => {
    const target = { kind: 'conversation', id: conv.id };
    const { record } = platform.calls.begin('stop_session', { actor });
    try {
      const res = await platform.executions.stop({ target, scope: 'target_and_owned_calls' }, { actor }, record, {
        suppressReceipt: true,
        suppressWake: true,
      });
      convResults.push({ bot_id: conv.bot_id, conversation_id: conv.id, ...res });
    } catch (error) {
      platform.calls.fail(record.id, error);
    }
  }));

  const covered = new Set(convResults.flatMap(r => (r.targets || []).map(t => keyOf(t.target.kind, t.target.id))));
  const sessionResults = [];
  await Promise.allSettled(sessions.map(async session => {
    const target = { kind: 'session', id: session.id };
    if (covered.has(keyOf(target.kind, target.id))) return;
    const { record } = platform.calls.begin('stop_session', { actor });
    try {
      const res = await platform.executions.stop({ target, scope: 'target_and_owned_calls' }, { actor }, record, {
        suppressReceipt: true,
        suppressWake: true,
      });
      sessionResults.push({ session_id: session.id, engine: session.engine, ...res });
    } catch (error) {
      platform.calls.fail(record.id, error);
    }
  }));

  // 2. Atomically stop any residual runs/suspended states, cancel inbox routes, and advance stop watermark
  await platform.runtime?.stopRoom?.(room.id, room.members || []);
  // 3. Final sweep + unconditional session reconciliation (double guard against BUG-14)
  platform.deliveries.purgeStoppedRoomDeliveries(room.id);
  platform.executions.forceStopStaleRoomSessions(room.id);
  platform.emit('room', { id: room.id });
  platform.emit('execution', { room_id: room.id });
  return {
    room_id: room.id,
    stop_epoch: stopEpoch,
    conversations: convResults,
    sessions: sessionResults,
    paused_wakeups: pausedWakeups,
    work_state: platform.tasks.buildWorkState(room.id, { actor }),
  };
}

export function retryExecution(platform, { target, run_id }, actor = user) {
  const ref = target?.kind ? target : { kind: 'conversation', id: idOf(target, 'conversation') };
  const record = platform.executions.require(ref, { actor }, 'control');
  const roomId = record.origin_room?.id || (record.space?.kind === 'room' ? record.space.id : null);
  if (roomId && record.stop_epoch !== undefined) {
    const liveEpoch = platform.deliveries?.roomStopEpoch?.(roomId) ?? 0;
    if (record.stop_epoch < liveEpoch) {
      reject('stop_epoch_stale', 'Cannot retry an execution that predates a Room stop', 409);
    }
  }
  if (record.task_id) {
    const task = platform.tasks?.get?.(record.task_id);
    if (task?.gate?.locked) {
      reject('gate_locked', `目标「${task.title}」已命中用户确认门禁，不可直接重试，请先确认放行。`, 409, { gate_id: task.gate.gate_id });
    }
    if (task?.mandate_id) {
      const check = platform.cognitionStore?.checkMandateAuthority?.(task.mandate_id, { expectedVersion: task.mandate_version ?? null });
      if (check && !check.allowed) reject(check.code || 'mandate_inactive', check.reason, 409);
    }
  }
  const conversationId = ref.kind === 'conversation' ? record.id : (record.conversation_id || record.id);
  const retried = platform.runtime.retrySuspended(conversationId, run_id);
  if (!retried) reject('run_not_suspended', 'No suspended run found to retry', 409);
  platform.emit('execution');
  return retried;
}

export async function settleBot(platform, id, control) {
  const task = (async () => {
    let status;
    try {
      status = (await platform.runtime.stopBot(id)).status;
      await platform.stopBotExternalSessions(id, control.requested_by || user);
      platform.deliveries.purgePausedDeliveries(id);
    } catch { status = 'unknown'; }
    platform.manager.settleStop(id, control.stop_id, status === 'stopped' ? 'stopped' : 'unknown');
    platform.emit('bot');
  })();
  platform.botStops ??= new Set();
  platform.botStops.add(task);
  try { await task; }
  catch (error) { console.error(`Summon Bot stop state could not be saved (${error.code || error.name})`); }
  finally { platform.botStops.delete(task); }
}

export function sessionDependsOn(platform, session, ref) {
  const resources = session.resource_refs ?? [];
  if (ref.kind === 'bot') return sameIdentity(session.execution_actor, ref) &&
    (ref.model_ids.includes(session.model_binding?.connection_id ?? session.model?.connection_id) ||
      ref.workspace_ids.includes(session.workspace_ref?.id) ||
      resources.some(item => item.kind === 'workspace' && ref.workspace_ids.includes(item.id)));
  if (ref.kind === 'model') return session.model_binding?.connection_id === ref.id || session.model?.connection_id === ref.id;
  if (ref.kind === 'workspace') return sameRef(session.workspace_ref, ref) || resources.some(item => sameRef(item, ref));
  if (ref.kind !== 'room') return false;
  if (sameRef(session.space, ref) || sameRef(session.project_room, ref) || (!session.sharing && sameRef(session.origin_room, ref))) return true;
  return resources.some(item => {
    if (item.kind === 'file') {
      const file = platform.files.get(item.id);
      return file ? sameRef(file.space, ref) : platform.room.attachmentRooms(item.id).some(room => room.id === ref.id);
    }
    if (item.kind !== 'event') return false;
    const event = platform.store.get('platform-events', item.id) ?? platform.store.get('messages', item.id);
    const target = event?.target;
    return sameRef(event?.space, ref) || event?.roomId === ref.id ||
      ['session', 'conversation'].includes(target?.kind) && sameRef(platform.executions.record(target)?.space, ref);
  });
}

export async function revokeSessions(platform, affected) {
  const releases = [];
  for (const session of platform.store.list(sessionRecords)) {
    if (session.authority_revoked) continue;
    try {
      if (!platform.sessionDependsOn(session, affected)) continue;
      platform.assertSessionAuthority(session);
    } catch (error) {
      if (!revokedAuthority.has(error.code)) {
        platform.emit('execution.authority_unavailable', { session_id: session.id });
        continue;
      }
      const active = platform.isActiveSession(session);
      const call = platform.store.transaction(() => {
        const record = active ? platform.calls.begin('revoke_session', { actor: user }).record : null;
        platform.store.save(sessionRecords, { id: session.id, authority_revoked: true, revocation_call_id: record?.id ?? null,
          revocation_stop: active ? 'pending' : null });
        if (record) platform.calls.bind(record.id, { target: { kind: 'session', id: session.id }, status: 'submitted', execution_actor: session.execution_actor });
        return record;
      });
      try { platform.cognitionResolver?.revokeSessionQueryTokens?.(session.id); } catch {}
      if (call) {
        releases.push(platform.stopRevoked(session, call));
        if (session.owner_conversation_id && session.owner?.kind === 'bot') {
          const ownerBot = platform.store.get(botRecords, session.owner.id);
          if (ownerBot?.enabled && !ownerBot.archivedAt) {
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
            platform.deliveries.queueEvent(event, [], false);
            platform.deliveries.enqueue(ownerBot.id, event, [{ id: keyOf('revoke_notice', session.id), revision: 1, kind: 'execution_revoked' }], []);
          }
        }
      }
    }
  }
  await Promise.all(releases);
}

export async function stopRevoked(platform, session, call) {
  let outcome;
  try {
    outcome = await (session.engine === 'pi' ? platform.runtime.pi.stop({ session, call }) : platform.exec.stop({ session, call }));
  } catch { outcome = { status: 'unknown' }; }
  const terminalStatuses = new Set(['completed', 'failed', 'stopped', 'cancelled', 'not_submitted']);
  let latestCallId = null;
  let shouldEmitStoppedReceipt = false;
  platform.store.transaction(() => {
    const current = platform.store.get(sessionRecords, session.id);
    if (current) {
      const patch = {};
      if (current.revocation_stop !== 'stopped') patch.revocation_stop = outcome.status;
      if (outcome.status === 'stopped' && current.status !== 'stopped') {
        patch.status = 'stopped';
        patch.safe_to_disconnect = true;
        patch.updated_at = new Date().toISOString();
      }
      if (Object.keys(patch).length) platform.store.save(sessionRecords, { id: session.id, ...patch });
      latestCallId = current.latest_call_id || null;
      if (outcome.status === 'stopped' && latestCallId) {
        const latestCall = platform.store.get('platform-calls', latestCallId);
        if (latestCall && !terminalStatuses.has(latestCall.status)) shouldEmitStoppedReceipt = true;
      }
    }
    platform.calls.finish(call.id, 'completed', outcome);
  });
  if (shouldEmitStoppedReceipt && latestCallId) {
    try {
      platform.executions.receipt(session.id, latestCallId, {
        status: 'stopped',
        position: keyOf('revoke_stop', call.id),
        safe_to_disconnect: true,
        ...(outcome.partial_snapshot ? { output: { text: outcome.partial_snapshot } } : {}),
      });
    } catch {}
  }
}
