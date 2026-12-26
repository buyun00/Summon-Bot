import { Calls } from './calls.mjs';
import { Deliveries } from './delivery.mjs';

// Delivery acknowledgements and call receipts point at each other. Keep that cycle here.
// Execution, chat and runtime callbacks become available after the queues are constructed.
export function createCallRouting({
  store, manager, emit, getRoom, getRuntime, record, retainUndelivered,
  canReadEvent, canReadWait, canReadReference, canReadTarget, canReadRoomHistory = null, canReadSession = null,
}) {
  let flushScheduled = false;
  function scheduleFlush() {
    if (flushScheduled || !getRuntime()) return;
    flushScheduled = true;
    setImmediate(() => {
      flushScheduled = false;
      const runtime = getRuntime();
      if (runtime && !runtime.closed) deliveries.flush(runtime).catch(() => {});
    });
  }

  const deliveries = new Deliveries({
    store, manager, emit, chatroom: getRoom, onEnqueue: scheduleFlush,
    onWaitSettled: (wait, status, pos, availability) => calls.recordSettledWait(wait, status, pos, availability),
    onPurgeAffected: info => {
      const runtime = getRuntime();
      if (runtime && !runtime.closed) runtime.reconcilePurgedDeliveries?.(info);
    },
    canReadEvent: (botId, event) => canReadEvent(event, { actor: { kind: 'bot', id: botId } }),
    canReadWait: (wait, event) => canReadWait(wait, event.target),
    canReadReference,
  });
  const calls = new Calls({
    store,
    dataRoot: manager?.dataRoot || null,
    deliver(event, waits, matchWakeups) {
      for (const botId of new Set(waits.map(wait => wait.bot_id))) retainUndelivered(event, botId);
      deliveries.queueEvent(event, waits, matchWakeups);
    },
    canReadTarget: (actor, ref, context, call) => canReadTarget(call, ref, { ...context, actor }),
    inSharedRoom: (actor, rooms) => actor?.kind === 'user' || rooms.some(id => deliveries.roomMembers(id).includes(actor.id)),
    canReadRoomHistory,
    canReadSession,
    resolveTargetOwner(target) {
      if (target?.kind === 'session') return record(target)?.execution_actor?.id ?? null;
      if (target?.kind === 'conversation') return record(target)?.bot_id ?? null;
      return null;
    },
    spaceFor: ref => ['session', 'conversation'].includes(ref?.kind) ? record(ref)?.space : ref,
    sessionMeta(ref) {
      if (ref?.kind !== 'session') return null;
      const session = record(ref);
      if (!session) return null;
      return {
        origin_room: session.origin_room ?? null,
        origin_message_id: session.origin_message_id ?? null,
        owner_conversation_id: session.owner_conversation_id ?? null,
      };
    },
    resolveMessage(id) {
      const room = getRoom();
      return room?.projectMessage?.(room.messageRow.get(id)) || null;
    },
    onSilentSettle(botIds) {
      const runtime = getRuntime();
      if (runtime && !runtime.closed) runtime.reconcileBotWaits?.(botIds);
    },
  });
  return { calls, deliveries };
}
