import { keyOf } from './contract.mjs';
import { receiptOutcomes } from './calls.mjs';

export const wakeupRecords = 'platform-wakeups';
export const wakeupRunRecords = 'platform-wakeup-runs';
export const deliveryRecords = 'platform-deliveries';
export const roomChainRecords = 'room-chain-state';
export const roomControlRecords = 'room-control';
export const autonomousWakeGuardRecords = 'autonomous-wake-guard';

export const roomBaseId = (botId, roomId) => keyOf('room_base', botId, roomId);
export const unique = (values, key) => [...new Map(values.map(value => [key(value), value])).values()];
export const handledWaitStates = new Set(['processed', 'cancelled', 'access_revoked']);
export const platformAuthor = { kind: 'platform', id: 'platform' };
export const positionOf = ({ id, sequence }) => ({ id, sequence });
export const MAX_DELIVERY_RETRIES = 8;
export const MAX_DELIVERY_BACKOFF_MS = 60000;
export const BOT_TEXT_CHAIN_FUSE = 16;
export const TRANSIENT_EVENT_TYPES = new Set(['call.receipt', 'task.alert', 'field.activate', 'wakeup.time', 'session.alert']);

export function roomMembers(store, roomId) {
  return store.get('rooms', roomId)?.members ?? [];
}

export function publicWakeup({ observation, ...wakeup }, recentRuns = undefined) {
  return { ...wakeup, kind: 'wakeup', ...(recentRuns ? { recent_runs: recentRuns } : {}) };
}

export function dedupeKeyFor(botId, rule, at = null) {
  if (rule.kind === 'room_base') return roomBaseId(botId, rule.room);
  if (rule.kind === 'time') {
    const scopeKey = rule.scope ? keyOf(rule.scope.kind, rule.scope.id) : null;
    return keyOf('time', botId, scopeKey, at, rule.interval_ms ?? null);
  }
  const authorKey = rule.author ? keyOf(rule.author.kind, rule.author.id) : null;
  const refKey = rule.ref ? keyOf(rule.ref.kind, rule.ref.id) : null;
  return keyOf('event', botId, rule.type, rule.room ?? null, authorKey, refKey);
}

export function hasTerminalReturn(delivery) {
  return delivery.event_type === 'call.receipt' && receiptOutcomes.has(delivery.event_status) && delivery.wait_refs?.length > 0;
}

export function deliveryRoomId(event) {
  if (!event) return null;
  return event.space?.kind === 'room' ? event.space.id : (event.roomId || null);
}

export function deliveryBackoffMs(attempts) {
  return Math.min(MAX_DELIVERY_BACKOFF_MS, 1000 * (2 ** Math.min(Math.max(0, attempts - 1), 6)));
}

export const samePosition = (left, right) => (left?.sequence ?? 0) === (right?.sequence ?? 0) && left?.id === right?.id;
