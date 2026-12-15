import {
  activeRunStates, now, runtimeFailure, runtimeRecords as R, terminalCallStates,
} from '../storage/runtime-records.mjs';

export async function stopConversation(runtime, id, { suppressReceipt = false } = {}) {
  const job = runtime.active.get(id);
  if (job) {
    const reason = runtimeFailure('execution_interrupted', 'Execution was explicitly interrupted');
    if (suppressReceipt) reason.suppressReceipt = true;
    job.controller.abort(reason);
  }
  const item = runtime.locate(id);
  if (item) {
    const { inbox, conversation } = item;
    runtime.syncConversationControl(inbox, conversation);
    inbox.store.transaction(() => {
      for (const run of inbox.runs(id).filter(run => activeRunStates.has(run.state))) {
        const pending = inbox.pending().filter(route => route.run_id === run.id && inbox.event(route.event_id)?.type === 'pi.input' &&
          !run.injected_event_ids.includes(route.event_id));
        for (const { event, ...route } of pending) {
          inbox.store.putRecord(R.route, { ...route, state: 'cancelled' });
          const input = inbox.store.getRecord(R.input, event.call_id);
          if (input && !terminalCallStates.has(input.status)) {
            if (suppressReceipt) inbox.store.putRecord(R.input, { ...input, status: 'stopped', receipt_pending: 'saved', queued_receipts: undefined });
            else runtime.stageInput(inbox, conversation, input, 'stopped');
          }
        }
        if (!job && (run.state === 'waiting' || run.state === 'pending' || run.state === 'retry')) {
          inbox.putRun({ id: run.id, state: 'stopped', error: { code: 'execution_interrupted', message: 'Execution was explicitly interrupted' } });
          if (suppressReceipt) {
            for (const input of inbox.list(R.input, 'run_id', run.id)) {
              if (!terminalCallStates.has(input.status)) {
                inbox.store.putRecord(R.input, { ...input, status: 'stopped', receipt_pending: 'saved', queued_receipts: undefined });
              }
            }
          } else {
            runtime.stageInputs(inbox, conversation, run.id, 'stopped');
          }
        } else if (pending.length && !inbox.pending().some(route => route.run_id === run.id) && !run.injected_event_ids.length) {
          inbox.putRun({ id: run.id, state: 'cancelled' });
          if (!suppressReceipt) runtime.stageInputs(inbox, conversation, run.id, 'stopped');
        }
      }
    });
    if (!job && !suppressReceipt) runtime.flushInputs(inbox);
  }
  if (job) await Promise.race([job.done, new Promise(done => setTimeout(done, 1500))]).catch(() => {});
  return { status: 'stopped' };
}

export async function stopRoomBots(runtime, roomId, botIds = []) {
  if (!roomId || !Array.isArray(botIds) || !botIds.length) return;
  const uniqueBots = [...new Set(botIds.filter(id => id && id !== 'user'))];
  if (!uniqueBots.length) return;
  await Promise.allSettled(uniqueBots.map(async botId => {
    await runtime.fastRead?.stopBotInRoom?.(botId, roomId).catch(() => {});
    const inbox = await runtime.inbox(botId, { create: false }).catch(() => null);
    if (!inbox) return;
    const roomConvIds = new Set(
      inbox.list(R.conversation, 'space.id', roomId)
        .filter(conv => conv.kind === 'room' && conv.space?.id === roomId)
        .map(conv => conv.id),
    );
    const activeJobs = [];
    for (const convId of roomConvIds) {
      const job = runtime.active.get(convId);
      if (job) {
        const reason = runtimeFailure('execution_interrupted', 'Task was explicitly cancelled');
        reason.suppressReceipt = true;
        job.controller.abort(reason);
        activeJobs.push(job);
      }
    }
    if (activeJobs.length) {
      await Promise.allSettled(activeJobs.map(job => Promise.race([job.done, new Promise(done => setTimeout(done, 1200))])));
    }
    inbox.store.transaction(() => {
      for (const convId of roomConvIds) {
        for (const run of inbox.runs(convId)) {
          if (activeRunStates.has(run.state) || run.state === 'suspended') {
            inbox.putRun({
              id: run.id,
              state: 'stopped',
              retry_at: null,
              error: { code: 'execution_interrupted', message: 'Task was explicitly cancelled' },
            });
          }
        }
      }
    });
  }));
}

export async function stopRoom(runtime, roomId, memberIds = []) {
  if (!roomId) return;
  await runtime.fastRead?.stopRoom?.(roomId);
  await runtime.reflection?.stopRoom?.(roomId);
  const botIds = new Set([...runtime.inboxes.keys(), ...memberIds.filter(id => id && id !== 'user')]);
  const latestMsg = runtime.platform.room?.lastSavedMessage?.get(roomId) ?? null;
  const ts = now();
  for (const botId of botIds) {
    const inbox = await runtime.inbox(botId, { create: false }).catch(() => null);
    if (!inbox) continue;
    const roomConvIds = new Set(
      inbox.list(R.conversation, 'space.id', roomId)
        .filter(conv => conv.kind === 'room' && conv.space?.id === roomId)
        .map(conv => conv.id)
    );
    const activeJobs = [];
    for (const convId of roomConvIds) {
      const job = runtime.active.get(convId);
      if (job) {
        const reason = runtimeFailure('execution_interrupted', 'Room was explicitly stopped');
        reason.suppressReceipt = true;
        job.controller.abort(reason);
        activeJobs.push(job);
      }
    }
    if (activeJobs.length) {
      await Promise.allSettled(activeJobs.map(job => Promise.race([job.done, new Promise(done => setTimeout(done, 1500))])));
    }
    const cancelledEventIds = [];
    inbox.store.transaction(() => {
      for (const convId of roomConvIds) {
        for (const run of inbox.runs(convId)) {
          if (activeRunStates.has(run.state) || run.state === 'suspended') {
            inbox.putRun({
              id: run.id,
              state: 'stopped',
              retry_at: null,
              error: { code: 'execution_interrupted', message: 'Room was explicitly stopped' },
            });
          }
        }
      }
      for (const route of inbox.pending()) {
        const event = inbox.event(route.event_id);
        const inRoom = (route.conversation_id && roomConvIds.has(route.conversation_id))
          || (event?.space?.kind === 'room' && event.space.id === roomId)
          || event?.roomId === roomId
          || event?.origin_room?.id === roomId;
        if (!inRoom) continue;
        const { event: _e, ...stored } = route;
        inbox.store.putRecord(R.route, { ...stored, state: 'cancelled', processed_at: ts });
        cancelledEventIds.push(route.event_id);
      }
      // Advance fast-read watermark to the room's latest message so late pre-stop messages cannot resurrect bots
      if (latestMsg) {
        const prior = inbox.store.getRecord(R.fastRead, roomId);
        if ((prior?.read_through_sequence ?? 0) < latestMsg.sequence) {
          inbox.store.putRecord(R.fastRead, {
            ...prior,
            id: roomId,
            bot_id: botId,
            room_id: roomId,
            read_through_id: latestMsg.id,
            read_through_sequence: latestMsg.sequence,
            updated_at: ts,
          });
        }
      }
    });
    if (cancelledEventIds.length) runtime.consumeDeliveries(inbox, cancelledEventIds);
  }
}

export async function dismissSuspendedRuns(runtime, roomId, { runId = null, botId = null } = {}) {
  if (!roomId) return 0;
  const room = runtime.platform.store.get('rooms', roomId);
  const botIds = new Set(botId ? [botId] : [...runtime.inboxes.keys(), ...(room?.members || []).filter(id => id && id !== 'user')]);
  let dismissed = 0;
  const ts = now();
  for (const id of botIds) {
    const inbox = await runtime.inbox(id, { create: false }).catch(() => null);
    if (!inbox) continue;
    const roomConvIds = new Set(
      inbox.list(R.conversation, 'space.id', roomId)
        .filter(conv => conv.kind === 'room' && conv.space?.id === roomId)
        .map(conv => conv.id)
    );
    const cancelledEventIds = [];
    inbox.store.transaction(() => {
      for (const convId of roomConvIds) {
        for (const run of inbox.runs(convId)) {
          if (run.state !== 'suspended') continue;
          if (runId && run.id !== runId) continue;
          inbox.putRun({ id: run.id, state: 'cancelled', retry_at: null });
          dismissed++;
          for (const routeId of run.route_ids || []) {
            const route = inbox.store.getRecord(R.route, routeId);
            if (route && route.state === 'pending') {
              inbox.store.putRecord(R.route, { ...route, state: 'cancelled', processed_at: ts });
              cancelledEventIds.push(route.event_id);
            }
          }
        }
      }
    });
    if (cancelledEventIds.length) runtime.consumeDeliveries(inbox, cancelledEventIds);
  }
  if (dismissed) {
    runtime.platform.emit('room', { id: roomId });
    runtime.platform.emit('execution', { room_id: roomId });
  }
  return dismissed;
}

export async function purgeArchivedRoom(runtime, roomId, memberIds = []) {
  if (!roomId) return;
  await runtime.fastRead?.stopRoom?.(roomId);
  await runtime.reflection?.stopRoom?.(roomId);
  const botIds = new Set([...runtime.inboxes.keys(), ...memberIds.filter(id => id && id !== 'user')]);
  for (const botId of botIds) {
    const inbox = await runtime.inbox(botId, { create: false }).catch(() => null);
    if (!inbox) continue;
    const roomConvIds = new Set(
      inbox.list(R.conversation, 'space.id', roomId)
        .filter(conv => conv.kind === 'room' && conv.space?.id === roomId)
        .map(conv => conv.id)
    );
    const cancelledEventIds = [];
    inbox.store.transaction(() => {
      for (const convId of roomConvIds) {
        for (const run of inbox.runs(convId).filter(r => activeRunStates.has(r.state))) {
          inbox.putRun({ id: run.id, state: 'stopped', error: { code: 'room_archived', message: 'Room is archived' } });
        }
      }
      for (const route of inbox.pending()) {
        const event = inbox.event(route.event_id);
        const inRoom = (route.conversation_id && roomConvIds.has(route.conversation_id))
          || (event?.space?.kind === 'room' && event.space.id === roomId)
          || event?.roomId === roomId;
        if (!inRoom) continue;
        const { event: _e, ...stored } = route;
        inbox.store.putRecord(R.route, { ...stored, state: 'cancelled', processed_at: now() });
        cancelledEventIds.push(route.event_id);
      }
    });
    if (cancelledEventIds.length) runtime.consumeDeliveries(inbox, cancelledEventIds);
  }
}
