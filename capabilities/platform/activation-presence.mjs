import { reject } from './contract.mjs';

const PRESENCE_EVAL_MIN_GAP_MS = 20 * 60_000;
const ACTIVE_DEVICE_TTL_MS = 60_000;
const COMPOSING_TTL_MS = 12_000;

export function isUserActivelyViewingRoom(activeDevices, roomId, nowMs = Date.now()) {
  if (!roomId) return false;
  for (const [id, entry] of activeDevices.entries()) {
    if (nowMs - entry.last_seen_at_ms > ACTIVE_DEVICE_TTL_MS) {
      activeDevices.delete(id);
      continue;
    }
    if (entry.visible && entry.active_room_id === roomId) return true;
  }
  return false;
}

export function isUserComposing(activeDevices, roomId = null, nowMs = Date.now()) {
  for (const [id, entry] of activeDevices.entries()) {
    if (nowMs - entry.last_seen_at_ms > ACTIVE_DEVICE_TTL_MS) {
      activeDevices.delete(id);
      continue;
    }
    if (!entry.composing || !entry.composing_until_ms || entry.composing_until_ms <= nowMs) continue;
    if (!roomId || entry.composing_room_id === roomId || entry.active_room_id === roomId) return true;
  }
  return false;
}

export function activeDeviceSummary(activeDevices, nowMs = Date.now()) {
  const list = [];
  for (const [id, entry] of activeDevices.entries()) {
    if (nowMs - entry.last_seen_at_ms > ACTIVE_DEVICE_TTL_MS) {
      activeDevices.delete(id);
      continue;
    }
    const composingActive = Boolean(entry.composing && entry.composing_until_ms && entry.composing_until_ms > nowMs);
    list.push({
      device_id: entry.device_id,
      active_room_id: entry.active_room_id,
      visible: entry.visible,
      composing: composingActive,
      ...(composingActive && entry.composing_room_id ? { composing_room_id: entry.composing_room_id } : {}),
      last_seen_at: entry.last_seen_at,
    });
  }
  return list;
}

export function recordPresenceTransition(nerves, input = {}) {
  const { type, eventRoomId, nowMs, activeRoomId, composingState } = updatePresence(nerves.activeDevices, input);

  if (!['focus_return', 'idle_gap', 'room_entered'].includes(type)) {
    return { ok: true, evaluated: false, composing: composingState.composing, active_devices: nerves.activeDevices.size };
  }
  if (nerves.closed || nerves.platform.draining || !nerves.platform.field) {
    return { ok: true, evaluated: false };
  }
  // Typing-yield & foreground conversation yield (Section 6.3 / R10): never interrupt while user is typing or foreground is answering!
  if (nerves.isUserComposing(eventRoomId, nowMs)) {
    return { ok: true, evaluated: false, yielded: true, reason: 'user_composing' };
  }
  const foregroundBusy = eventRoomId
    ? (nerves.platform.runtime?.roomActivities?.(eventRoomId) || []).length > 0
    : (nerves.platform.runtime?.activeRuns?.() || []).length > 0;
  if (foregroundBusy) {
    return { ok: true, evaluated: false, yielded: true, reason: 'foreground_active' };
  }
  const settings = nerves.readProactiveSettings();
  if (!settings.implicit_proactive_enabled || nerves.isQuietHours(nowMs)) {
    return { ok: true, evaluated: false, reason: !settings.implicit_proactive_enabled ? 'disabled' : 'quiet_hours' };
  }

  if (type === 'room_entered' && eventRoomId) {
    const lastRoomEval = nerves.lastRoomPresenceEvalAtMs.get(eventRoomId) || 0;
    if (nowMs - lastRoomEval < PRESENCE_EVAL_MIN_GAP_MS) {
      return { ok: true, evaluated: false, reason: 'room_throttled' };
    }
  } else if (nowMs - nerves.lastPresenceEvalAtMs < PRESENCE_EVAL_MIN_GAP_MS) {
    return { ok: true, evaluated: false, reason: 'throttled' };
  }

  // On focus_return: first produce ONE deduplicated Hub digest for undisplayed key results instead of waking 3 separate bots!
  const digest = surfaceReturnDigest({ nerves, type, eventRoomId, nowMs });
  if (digest) return digest;

  return wakeForPresence({ nerves, type, activeRoomId, nowMs, eventRoomId });
}

function updatePresence(activeDevices, input) {
  const type = typeof input.type === 'string' ? input.type.trim() : 'heartbeat';
  const allowedTypes = new Set(['focus_return', 'idle_gap', 'room_entered', 'heartbeat', 'hidden']);
  if (!allowedTypes.has(type)) {
    reject('invalid_arguments', 'Unsupported presence transition type');
  }
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const deviceId = typeof input.device_id === 'string' && input.device_id.trim()
    ? input.device_id.trim().slice(0, 128)
    : 'web-default';
  // Preserve explicit active_room_id: null (e.g. user is on settings/panel view, NOT viewing the previous room).
  const rawActiveRoom = Object.hasOwn(input, 'active_room_id') ? input.active_room_id : input.room_id;
  const activeRoomId = typeof rawActiveRoom === 'string' && rawActiveRoom.trim()
    ? rawActiveRoom.trim()
    : null;
  const eventRoomId = typeof input.room_id === 'string' && input.room_id.trim()
    ? input.room_id.trim()
    : activeRoomId;
  const visible = type === 'hidden' ? false : input.visible !== false;
  const prevDevice = activeDevices.get(deviceId);
  // Ephemeral composing signal (Section 6.3 / R10): never stores drafts, auto-expires if stop signal is lost!
  const composingInput = input.composing;
  const composing = visible && composingInput === true;
  const composingCleared = !visible || composingInput === false || (prevDevice && prevDevice.active_room_id !== activeRoomId);
  const composingState = composing
    ? { composing: true, composing_room_id: activeRoomId, composing_until_ms: nowMs + COMPOSING_TTL_MS }
    : composingCleared
      ? { composing: false, composing_room_id: null, composing_until_ms: 0 }
      : {
          composing: Boolean(prevDevice?.composing && prevDevice.composing_until_ms > nowMs),
          composing_room_id: prevDevice?.composing_room_id || null,
          composing_until_ms: prevDevice?.composing_until_ms || 0,
        };

  activeDevices.set(deviceId, {
    device_id: deviceId,
    active_room_id: visible ? activeRoomId : null,
    visible,
    ...composingState,
    last_seen_at_ms: nowMs,
    last_seen_at: nowIso,
  });
  return { type, eventRoomId, nowMs, activeRoomId, composingState };
}

function surfaceReturnDigest({ nerves, type, eventRoomId, nowMs }) {
  if (type === 'focus_return' && nerves.platform.cognitionStore?.listUndisplayedResults) {
    const undisplayed = nerves.platform.cognitionStore.listUndisplayedResults({ user_id: 'user' })
      .filter(item => {
        if (!item || !item.result_id) return false;
        if (String(item.result_id).startsWith('digest:')) return false;
        if (eventRoomId && item.room_id === eventRoomId) return false;
        return !nerves.platform.cognitionStore.hasDeliveredOrDisplayed({
          user_id: 'user',
          result_id: item.result_id,
          result_revision: item.result_revision || 1,
          channel: 'summon_hub',
        });
      })
      .slice(0, 6);
    if (undisplayed.length) {
      nerves.lastPresenceEvalAtMs = nowMs;
      const lines = undisplayed.map((item, idx) => {
        const roomName = item.room_id ? (nerves.platform.store.get('rooms', item.room_id)?.name || item.room_id.slice(0, 8)) : 'Summon';
        return `${idx + 1}. [${roomName}] ${item.title || item.result_id}`;
      });
      const bundledResults = undisplayed.map(i => ({
        result_id: i.result_id,
        result_revision: i.result_revision || 1,
        room_id: i.room_id || null,
      }));
      const digestKey = bundledResults.map(i => `${i.result_id}:v${i.result_revision}`).join('|');
      const digestId = `digest:${digestKey.slice(0, 80)}`;
      const surfaced = nerves.platform.surfaceToSummon?.({
        kind: 'relay',
        title: `离开期间的关键进展（${undisplayed.length} 项）`,
        summary: lines.join('\n'),
        badge: '回归简报',
        sourceKey: `focus_return:${digestKey.slice(0, 64)}`,
        resultId: digestId,
        resultRevision: 1,
        bundledResults,
        respectPresence: false,
      });
      const digestMessageId = surfaced?.message?.id || null;
      if (surfaced?.surfaced && digestMessageId) {
        for (const item of undisplayed) {
          try {
            nerves.platform.cognitionStore.registerDeliveryResult({
              user_id: 'user',
              result_id: item.result_id,
              result_revision: item.result_revision || 1,
              room_id: item.room_id || null,
              title: item.title || '',
              channel: 'summon_hub',
              status: 'delivered',
              message_id: digestMessageId,
            });
          } catch {}
        }
        return { ok: true, evaluated: true, digest_count: undisplayed.length, message_id: digestMessageId, triggered: 0 };
      }
    }
  }
}

function wakeForPresence({ nerves, type, activeRoomId, nowMs, eventRoomId }) {
  const maxWake = type === 'focus_return' ? 1 : 2;
  const candidates = nerves.platform.field.listTensions({
    actor: { kind: 'user', id: 'user' },
    platform: nerves.platform,
  }).filter(t => {
    if (t.meta?.dream_mode || String(t.subject || '').startsWith('dream:')) return false;
    if (t.meta?.attention_surface === true || String(t.subject || '').startsWith('room:lifecycle:')) return false;
    const hasFreshEvidence = (t.evidence_version || 1) > (t.processed_evidence_version || 0);
    const hasReactivation = Array.isArray(t.pending_reactivation_signals) && t.pending_reactivation_signals.length > 0;
    const rawNext = t.next_check_at || t.check_state?.next_check_at || null;
    const nextMs = rawNext ? Date.parse(rawNext) : 0;
    const deferredUntilFuture = Number.isFinite(nextMs) && nextMs > nowMs;
    // Unified attention admission gate: never shatter an active next_check_at unless genuinely newer evidence or a reactivation signal arrived.
    if (deferredUntilFuture && !hasFreshEvidence && !hasReactivation) return false;
    const dueCheck = Number.isFinite(nextMs) && nextMs > 0 && nextMs <= nowMs;
    // Only let low-energy quiet items sleep when they have NO new evidence, NO reactivation signal, and are NOT due
    if (t.effective_energy < 0.25 && !hasFreshEvidence && !hasReactivation && !dueCheck) return false;
    if (type === 'room_entered' && eventRoomId) {
      return t.room_id === eventRoomId;
    }
    return ['host.onboarding', 'personal.rhythm', 'team.reflect', 'room.work', 'capability', 'external.watch'].includes(t.domain);
  }).sort((a, b) => {
    const aUrg = ((a.pending_reactivation_signals?.length || 0) > 0 || (a.evidence_version || 1) > (a.processed_evidence_version || 0)) ? 1 : 0;
    const bUrg = ((b.pending_reactivation_signals?.length || 0) > 0 || (b.evidence_version || 1) > (b.processed_evidence_version || 0)) ? 1 : 0;
    return (bUrg - aUrg) || ((b.effective_energy || 0) - (a.effective_energy || 0));
  }).slice(0, maxWake);

  if (!candidates.length) {
    return { ok: true, evaluated: true, triggered: 0 };
  }

  if (type === 'room_entered' && activeRoomId) {
    nerves.lastRoomPresenceEvalAtMs.set(activeRoomId, nowMs);
  } else {
    nerves.lastPresenceEvalAtMs = nowMs;
  }

  let triggered = 0;
  for (const tension of candidates) {
    const targetBotId = nerves.resolveTargetBotForTension(tension);
    if (!targetBotId) continue;
    const queued = nerves.triggerFieldActivate(targetBotId, tension, {
      sourceKey: `presence:${type}:${tension.id}`,
      fingerprint: `${tension.revision}:${type}`,
      triggerType: type,
    });
    if (queued) triggered++;
  }
  return { ok: true, evaluated: true, triggered };
}
