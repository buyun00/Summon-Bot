import {
  activeRunStates, now, runtimeFailure, runtimeRecords as R, terminalCallStates,
} from '../storage/runtime-records.mjs';
import { stageInput } from './session-input.mjs';

function roomConversationIds(inbox, roomId) {
  return new Set(
    inbox.list(R.conversation, 'space.id', roomId)
      .filter(conv => conv.kind === 'room' && conv.space?.id === roomId)
      .map(conv => conv.id),
  );
}

function interruptRoomJobs(active, roomConvIds, message, timeoutMs) {
  const activeJobs = [];
  for (const convId of roomConvIds) {
    const job = active.get(convId);
    if (job) {
      const reason = runtimeFailure('execution_interrupted', message);
      reason.suppressReceipt = true;
      job.controller.abort(reason);
      activeJobs.push(job);
    }
  }
  if (!activeJobs.length) return null;
  return Promise.allSettled(activeJobs.map(job =>
    Promise.race([job.done, new Promise(done => setTimeout(done, timeoutMs))])));
}

function stopRoomRuns(inbox, roomConvIds, message) {
  for (const convId of roomConvIds) {
    for (const run of inbox.runs(convId)) {
      if (activeRunStates.has(run.state) || run.state === 'suspended') {
        inbox.putRun({
          id: run.id,
          state: 'stopped',
          retry_at: null,
          error: { code: 'execution_interrupted', message },
        });
      }
    }
  }
}

export class RoomShutdown {
  constructor({ platform, directory, active, inspection, controls, receipts, ledger, fastRead, reflection, tensionSupervisor = null, deepEngineRunner = null, deepTrack = null }) {
    this.platform = platform;
    this.directory = directory;
    this.active = active;
    this.inspection = inspection;
    this.controls = controls;
    this.receipts = receipts;
    this.ledger = ledger;
    this.fastRead = fastRead;
    this.reflection = reflection;
    this.tensionSupervisor = tensionSupervisor;
    this.deepEngineRunner = deepEngineRunner;
    this.deepTrack = deepTrack;
  }

  async stopConversation(id, { suppressReceipt = false } = {}) {
    const job = this.active.get(id);
    if (job) {
      const reason = runtimeFailure('execution_interrupted', 'Execution was explicitly interrupted');
      if (suppressReceipt) reason.suppressReceipt = true;
      job.controller.abort(reason);
    }
    const item = this.inspection.locate(id);
    if (item) {
      const { inbox, conversation } = item;
      this.controls.syncConversationControl(inbox, conversation);
      inbox.store.transaction(() => {
        for (const run of inbox.runs(id).filter(run => activeRunStates.has(run.state))) {
          const pending = inbox.pending().filter(route => route.run_id === run.id && inbox.event(route.event_id)?.type === 'pi.input' &&
            !run.injected_event_ids.includes(route.event_id));
          for (const { event, ...route } of pending) {
            inbox.store.putRecord(R.route, { ...route, state: 'cancelled' });
            const input = inbox.store.getRecord(R.input, event.call_id);
            if (input && !terminalCallStates.has(input.status)) {
              if (suppressReceipt) inbox.store.putRecord(R.input, { ...input, status: 'stopped', receipt_pending: 'saved', queued_receipts: undefined });
              else stageInput(inbox, conversation, input, 'stopped');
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
              this.receipts.stageInputs(inbox, conversation, run.id, 'stopped');
            }
          } else if (pending.length && !inbox.pending().some(route => route.run_id === run.id) && !run.injected_event_ids.length) {
            inbox.putRun({ id: run.id, state: 'cancelled' });
            if (!suppressReceipt) this.receipts.stageInputs(inbox, conversation, run.id, 'stopped');
          }
        }
      });
      if (!job && !suppressReceipt) this.receipts.flushInputs(inbox);
    }
    if (job) await Promise.race([job.done, new Promise(done => setTimeout(done, 1500))]).catch(() => {});
    return { status: 'stopped' };
  }

  async stopRoomBots(roomId, botIds = []) {
    if (!roomId || !Array.isArray(botIds) || !botIds.length) return;
    const uniqueBots = [...new Set(botIds.filter(id => id && id !== 'user'))];
    if (!uniqueBots.length) return;
    await Promise.allSettled(uniqueBots.map(async botId => {
      await this.fastRead()?.stopBotInRoom?.(botId, roomId).catch(() => {});
      const inbox = await this.directory.inbox(botId, { create: false }).catch(() => null);
      if (!inbox) return;
      const roomConvIds = roomConversationIds(inbox, roomId);
      const message = 'Task was explicitly cancelled';
      const settling = interruptRoomJobs(this.active, roomConvIds, message, 1200);
      if (settling) await settling;
      inbox.store.transaction(() => stopRoomRuns(inbox, roomConvIds, message));
    }));
  }

  async stopRoom(roomId, memberIds = []) {
    if (!roomId) return;
    await this.fastRead()?.stopRoom?.(roomId);
    await this.reflection()?.stopRoom?.(roomId);
    this.tensionSupervisor?.()?.stopRoom?.(roomId);
    await this.deepEngineRunner?.()?.stopRoom?.(roomId);
    this.deepTrack?.clearRoom?.(roomId);
    const botIds = new Set([...this.directory.inboxes.keys(), ...memberIds.filter(id => id && id !== 'user')]);
    const latestMsg = this.platform.room?.lastSavedMessage?.get(roomId) ?? null;
    const ts = now();
    for (const botId of botIds) {
      const inbox = await this.directory.inbox(botId, { create: false }).catch(() => null);
      if (!inbox) continue;
      const roomConvIds = roomConversationIds(inbox, roomId);
      const message = 'Room was explicitly stopped';
      const settling = interruptRoomJobs(this.active, roomConvIds, message, 1500);
      if (settling) await settling;
      const cancelledEventIds = [];
      inbox.store.transaction(() => {
        stopRoomRuns(inbox, roomConvIds, message);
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
      if (cancelledEventIds.length) this.ledger.consumeDeliveries(inbox, cancelledEventIds);
    }
  }

  async dismissSuspendedRuns(roomId, { runId = null, botId = null } = {}) {
    if (!roomId) return 0;
    const room = this.platform.store.get('rooms', roomId);
    const botIds = new Set(botId ? [botId] : [...this.directory.inboxes.keys(), ...(room?.members || []).filter(id => id && id !== 'user')]);
    let dismissed = 0;
    const ts = now();
    for (const id of botIds) {
      const inbox = await this.directory.inbox(id, { create: false }).catch(() => null);
      if (!inbox) continue;
      const roomConvIds = roomConversationIds(inbox, roomId);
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
      if (cancelledEventIds.length) this.ledger.consumeDeliveries(inbox, cancelledEventIds);
    }
    if (dismissed) {
      this.platform.emit('room', { id: roomId });
      this.platform.emit('execution', { room_id: roomId });
    }
    return dismissed;
  }

  async purgeArchivedRoom(roomId, memberIds = []) {
    if (!roomId) return;
    await this.fastRead()?.stopRoom?.(roomId);
    await this.reflection()?.stopRoom?.(roomId);
    this.tensionSupervisor?.()?.stopRoom?.(roomId);
    const botIds = new Set([...this.directory.inboxes.keys(), ...memberIds.filter(id => id && id !== 'user')]);
    for (const botId of botIds) {
      const inbox = await this.directory.inbox(botId, { create: false }).catch(() => null);
      if (!inbox) continue;
      const roomConvIds = roomConversationIds(inbox, roomId);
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
      if (cancelledEventIds.length) this.ledger.consumeDeliveries(inbox, cancelledEventIds);
    }
  }
}
