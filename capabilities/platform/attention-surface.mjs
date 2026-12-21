import { isBuiltinSystemRoom, summonHubRoomId } from '../bot-management/roles.mjs';
import { defaultRoomLifecycle, defaultShelfPolicy, visibleToUserMessage } from '../chatroom/message-data.mjs';
import { effectiveEnergy, tensionRecords } from './attention-field.mjs';
import { keyOf } from './contract.mjs';
import { isActiveSession } from './execution-records.mjs';

export const FOCUS_HALF_LIFE_HOURS = 24;
export const PROJECT_HALF_LIFE_HOURS = 168;
export const SURFACE_COOL_THRESHOLD = 0.25;
export const MAX_ACTIVE_FOCUS_ITEMS = 5;
export const PROMOTE_MIN_DISTINCT_DAYS = 3;
export const SURFACE_TENSION_PREFIX = 'room:lifecycle:';

const LEGACY_UNREAD_GRACE_MS = 7 * 24 * 3_600_000;

export function isSurfaceLifecycleTension(tension) {
  return Boolean(
    tension?.meta?.attention_surface === true
    || String(tension?.subject || '').startsWith(SURFACE_TENSION_PREFIX),
  );
}

export function halfLifeForLifecycle(lifecycle) {
  return lifecycle === 'focus' ? FOCUS_HALF_LIFE_HOURS : PROJECT_HALF_LIFE_HOURS;
}

export class AttentionSurface {
  #distinctUserDaysStmt = null;
  #latestEvidenceMsgStmt = null;
  #latestVisibleMsgStmt = null;
  #lifecycleTensionStmt = null;
  #lastSweepMs = 0;

  constructor({ store, field, cognitionStore, tasks, executions, getRoom, getRuntime, getNerves, emit }) {
    Object.assign(this, { store, field, cognitionStore, tasks, executions, getRoom, getRuntime, getNerves, emit });
  }

  #ensureStatements() {
    if (this.#distinctUserDaysStmt || !this.store?.db) return;
    this.#distinctUserDaysStmt = this.store.db.prepare(`
      SELECT COUNT(DISTINCT date(created_at, 'localtime')) AS days
      FROM records
      WHERE kind='messages'
        AND json_extract(data,'$.roomId')=?
        AND json_extract(data,'$.senderId')='user'
        AND json_extract(data,'$.foldedIntoRoomId') IS NULL
    `);
    this.#latestEvidenceMsgStmt = this.store.db.prepare(`
      SELECT created_at, json_extract(data,'$.senderId') AS senderId, rowid AS sequence
      FROM records
      WHERE kind='messages'
        AND json_extract(data,'$.roomId')=?
        AND json_extract(data,'$.foldedIntoRoomId') IS NULL
        AND (json_extract(data,'$.senderId')='user' OR json_extract(data,'$.webhookName') IS NOT NULL)
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    `);
    this.#latestVisibleMsgStmt = this.store.db.prepare(`
      SELECT rowid AS sequence, created_at,
        json_extract(data,'$.senderId') AS senderId,
        json_extract(data,'$.card.kind') AS cardKind
      FROM records
      WHERE kind='messages'
        AND json_extract(data,'$.roomId')=?
        AND json_extract(data,'$.promptResponse') IS NULL
        AND json_extract(data,'$.foldedIntoRoomId') IS NULL
        AND ${visibleToUserMessage}
      ORDER BY created_at DESC, rowid DESC LIMIT 1
    `);
    this.#lifecycleTensionStmt = this.store.db.prepare(`
      SELECT data FROM records
      WHERE kind=?
        AND json_extract(data,'$.subject')=?
        AND json_extract(data,'$.room_id')=?
      ORDER BY updated_at DESC, rowid DESC LIMIT 8
    `);
  }

  #lifecycleTension(roomId) {
    if (!roomId || !this.store) return null;
    this.#ensureStatements();
    const subject = `${SURFACE_TENSION_PREFIX}${roomId}`;
    const rows = this.#lifecycleTensionStmt?.all(tensionRecords, subject, roomId) || [];
    let fallback = null;
    for (const row of rows) {
      const item = JSON.parse(row.data);
      if (item.status === 'open' || item.status === 'active') return item;
      if (!fallback || String(item.updated_at || '') > String(fallback.updated_at || '')) {
        fallback = item;
      }
    }
    return fallback;
  }

  recordRoomEvidence(roomId, {
    kind = 'user_action',
    evidenceId = null,
    at = new Date().toISOString(),
    energy = 0.85,
    halfLifeHours = null,
    summary = null,
  } = {}) {
    if (!roomId || !this.field || !this.store) return null;
    const room = this.store.get('rooms', roomId);
    if (!room || room.mode !== 'group' || room.archivedAt || isBuiltinSystemRoom(room.id)) return null;
    const lifecycle = room.room_lifecycle || defaultRoomLifecycle(room.id);
    const existing = this.#lifecycleTension(roomId);
    const existingHl = existing && (existing.status === 'open' || existing.status === 'active')
      && Number.isFinite(Number(existing.decay_half_life_hours)) && Number(existing.decay_half_life_hours) > 0
      ? Number(existing.decay_half_life_hours)
      : null;
    const hl = Number.isFinite(Number(halfLifeHours)) && Number(halfLifeHours) > 0
      ? Number(halfLifeHours)
      : (existingHl ?? halfLifeForLifecycle(lifecycle));
    const evId = String(evidenceId || `${kind}:${roomId}:${Date.now()}`).slice(0, 180);
    return this.field.postTension({
      domain: 'room.work',
      tension_type: 'action',
      subject: `${SURFACE_TENSION_PREFIX}${roomId}`,
      summary: summary || `房间注意力生命周期：${room.name || roomId}`,
      visibility: 'domain_private',
      room_id: roomId,
      evidence_refs: [{ kind, id: evId, at }],
      energy,
      substantive_change: true,
      decay_half_life_hours: hl,
      expires_in_hours: 24 * 30,
      meta: { attention_surface: true, room_lifecycle: lifecycle },
    }, { kind: 'platform', id: 'platform' });
  }

  resolveRoomLifecycleTension(roomId, reason = '已收纳进群助手') {
    if (!roomId || !this.field) return null;
    const current = this.#lifecycleTension(roomId);
    if (!current || (current.status !== 'open' && current.status !== 'active')) return null;
    try {
      return this.field.resolveTension(current.id, current.revision, { kind: 'platform', id: 'platform' }, reason);
    } catch {
      return null;
    }
  }

  syncLifecycleHalfLife(roomId, lifecycle) {
    const current = this.#lifecycleTension(roomId);
    if (!current || (current.status !== 'open' && current.status !== 'active')) return null;
    const hl = halfLifeForLifecycle(lifecycle);
    return this.store.save(tensionRecords, {
      id: current.id,
      decay_half_life_hours: hl,
      meta: { ...(current.meta || {}), attention_surface: true, room_lifecycle: lifecycle },
      updated_at: new Date().toISOString(),
    });
  }

  evaluateRoom(room, { nowMs = Date.now(), activeSessions = null, roomActivities = null } = {}) {
    this.#ensureStatements();
    const id = room?.id;
    const isSystem = !id || isBuiltinSystemRoom(id);
    const lifecycle = room?.room_lifecycle || defaultRoomLifecycle(id);
    const policy = room?.shelf_policy || defaultShelfPolicy(id);
    const halfLife = halfLifeForLifecycle(lifecycle);

    if (isSystem || room?.mode !== 'group') {
      return {
        energy: 1,
        last_evidence_at: room?.updatedAt || room?.createdAt || new Date(nowMs).toISOString(),
        keep_alive_locked: true,
        promote_suggested: false,
        _viewing: false,
        _locks: { pinned: true, action: false, interaction: false, unread: false },
      };
    }

    const tension = this.#lifecycleTension(id);
    let lastEvidenceAt = null;
    let energy = 0;
    if (tension && (tension.status === 'open' || tension.status === 'active')) {
      lastEvidenceAt = tension.last_evidence_at || tension.created_at || room.updatedAt || room.createdAt || new Date(nowMs).toISOString();
      const effectiveHalfLife = Number.isFinite(Number(tension.decay_half_life_hours)) && Number(tension.decay_half_life_hours) > 0
        ? Number(tension.decay_half_life_hours)
        : halfLife;
      energy = effectiveEnergy({
        ...tension,
        decay_half_life_hours: effectiveHalfLife,
        last_evidence_at: lastEvidenceAt,
      }, nowMs);
    } else {
      const latestEvRow = this.#latestEvidenceMsgStmt?.get(id) || null;
      const fallbackAt = latestEvRow?.created_at || room.updatedAt || room.createdAt || new Date(nowMs).toISOString();
      lastEvidenceAt = fallbackAt;
      energy = effectiveEnergy({
        energy: 0.85,
        decay_half_life_hours: halfLife,
        last_evidence_at: fallbackAt,
      }, nowMs);
    }

    // Lock 1: Built-in or explicitly pinned room
    const pinnedLock = policy === 'pinned';

    // Lock 2: Active background session, live runtime activity, or active task goal
    const liveActivities = Array.isArray(roomActivities)
      ? roomActivities
      : (this.getRuntime?.()?.roomActivities?.(id, activeSessions || undefined) || []);
    const sessionsList = Array.isArray(activeSessions)
      ? activeSessions
      : (this.executions?.liveSessions?.() || []);
    const hasActiveSession = sessionsList.some(s =>
      s && !s.authority_revoked && isActiveSession(s)
      && (s.origin_room?.id === id
        || (s.space?.kind === 'room' && s.space.id === id)
        || s.project_room?.id === id),
    );
    const roomTasks = this.tasks?.rawForRoom?.(id) || [];
    const hasActiveTask = roomTasks.some(t => t && (t.status === 'active' || t.status === 'waiting'));
    const actionLock = liveActivities.length > 0 || hasActiveSession || hasActiveTask;

    // Lock 3: Open structured prompt, awaiting_reply, or locked stage gate
    const hasOpenPrompt = Boolean(this.getRoom?.()?.hasUnansweredMessagePrompt?.(id));
    const hasLockedGate = roomTasks.some(t => t && ['active', 'waiting'].includes(t.status) && t.gate?.locked === true);
    const interactionLock = hasOpenPrompt || hasLockedGate;

    // Lock 4: Unread bot replies or undisplayed delivered results
    const nerves = this.getNerves?.();
    const viewing = Boolean(nerves?.isUserActivelyViewingRoom?.(id, nowMs));
    let unreadLock = false;
    if (!viewing && !room.archivedAt) {
      const undisplayed = this.cognitionStore?.listUndisplayedResults?.({ user_id: 'user', room_id: id }) || [];
      if (undisplayed.length > 0) {
        unreadLock = true;
      } else {
        const latestVisible = this.#latestVisibleMsgStmt?.get(id) || null;
        if (latestVisible && latestVisible.senderId !== 'user' && latestVisible.cardKind !== 'focus_handoff') {
          const readPos = this.store.get('client-read-positions', keyOf('room-read', 'user', id));
          if (readPos) {
            if (latestVisible.sequence > (readPos.last_read_seq || 0)) unreadLock = true;
          } else if (lifecycle === 'focus') {
            unreadLock = true;
          } else {
            const msgMs = Date.parse(latestVisible.created_at || 0) || 0;
            if (msgMs > 0 && (nowMs - msgMs) < LEGACY_UNREAD_GRACE_MS) unreadLock = true;
          }
        }
      }
    }

    const keepAliveLocked = pinnedLock || actionLock || interactionLock || unreadLock;

    // Structural Focus promotion signals (0-token, no natural language heuristics)
    let promoteSuggested = false;
    if (lifecycle === 'focus' && !room.shelved_at && !room.archivedAt && !room.promote_dismissed_at) {
      const hasAttachedWorkspace = Array.isArray(room.attached_workspaces) && room.attached_workspaces.length > 0;
      const hasExtraMembers = (room.members || []).length > 2;
      const distinctDays = Number(this.#distinctUserDaysStmt?.get(id)?.days || 0);
      promoteSuggested = hasAttachedWorkspace || hasExtraMembers || distinctDays >= PROMOTE_MIN_DISTINCT_DAYS;
    }

    return {
      energy,
      last_evidence_at: lastEvidenceAt,
      keep_alive_locked: keepAliveLocked,
      promote_suggested: promoteSuggested,
      _viewing: viewing,
      _locks: { pinned: pinnedLock, action: actionLock, interaction: interactionLock, unread: unreadLock },
    };
  }

  projectRoomAttention(room, ctx = {}) {
    const res = this.evaluateRoom(room, ctx);
    return {
      energy: res.energy,
      last_evidence_at: res.last_evidence_at,
      keep_alive_locked: res.keep_alive_locked,
      promote_suggested: res.promote_suggested,
    };
  }

  reconcile(nowMs = Date.now(), { force = false, protectRoomIds = [] } = {}) {
    if (!this.store) return { checked: 0, shelved: [] };
    if (!force && (nowMs - this.#lastSweepMs) < 60_000) {
      return { checked: 0, shelved: [] };
    }
    this.#lastSweepMs = nowMs;
    const protectSet = new Set(Array.isArray(protectRoomIds) ? protectRoomIds.filter(Boolean) : []);

    const activeSessions = this.executions?.liveSessions?.() || [];
    const candidates = this.store.list('rooms').filter(r =>
      r && r.mode === 'group' && !r.archivedAt && !r.shelved_at && !isBuiltinSystemRoom(r.id),
    );
    if (!candidates.length) return { checked: 0, shelved: [] };

    const evaluated = candidates.map(room => ({
      room,
      lifecycle: room.room_lifecycle || defaultRoomLifecycle(room.id),
      policy: room.shelf_policy || defaultShelfPolicy(room.id),
      protected: protectSet.has(room.id),
      eval: this.evaluateRoom(room, { nowMs, activeSessions }),
    }));

    const toShelve = new Map();

    // 1. Focus cooling & soft cap (<= 5 surfaced items)
    const focusItems = evaluated.filter(item => item.lifecycle === 'focus');
    const survivingFocus = [];
    for (const item of focusItems) {
      if (!item.protected && !item.eval.keep_alive_locked && !item.eval._viewing && item.eval.energy < SURFACE_COOL_THRESHOLD) {
        toShelve.set(item.room.id, { room: item.room, reason: 'focus_cooled' });
      } else {
        survivingFocus.push(item);
      }
    }
    if (survivingFocus.length > MAX_ACTIVE_FOCUS_ITEMS) {
      const evictable = survivingFocus
        .filter(item => !item.protected && !item.eval.keep_alive_locked && !item.eval._viewing)
        .sort((a, b) =>
          (a.eval.energy - b.eval.energy)
          || String(a.eval.last_evidence_at || '').localeCompare(String(b.eval.last_evidence_at || '')),
        );
      let overflow = survivingFocus.length - MAX_ACTIVE_FOCUS_ITEMS;
      for (const item of evictable) {
        if (overflow <= 0) break;
        toShelve.set(item.room.id, { room: item.room, reason: 'focus_slot_overflow' });
        overflow--;
      }
    }

    // 2. Non-pinned Project cooling
    for (const item of evaluated) {
      if (item.lifecycle !== 'project') continue;
      if (item.policy !== 'auto') continue;
      if (!item.protected && !item.eval.keep_alive_locked && !item.eval._viewing && item.eval.energy < SURFACE_COOL_THRESHOLD) {
        toShelve.set(item.room.id, { room: item.room, reason: 'project_cooled' });
      }
    }

    if (!toShelve.size) return { checked: candidates.length, shelved: [] };

    const nowIso = new Date(nowMs).toISOString();
    const updatedRooms = [];
    this.store.transaction(() => {
      for (const { room } of toShelve.values()) {
        const latest = this.store.get('rooms', room.id);
        if (!latest || latest.archivedAt || latest.shelved_at) continue;
        if ((latest.shelf_policy || defaultShelfPolicy(latest.id)) === 'pinned') continue;
        const saved = this.store.save('rooms', {
          id: latest.id,
          shelved_at: nowIso,
          revision: (latest.revision ?? 0) + 1,
        });
        updatedRooms.push(saved);
      }
    });

    const roomSvc = this.getRoom?.();
    for (const saved of updatedRooms) {
      if (roomSvc) {
        roomSvc.emit('room', roomSvc.projectRoom(saved));
      } else {
        this.emit?.('room', { id: saved.id });
      }
    }

    return {
      checked: candidates.length,
      shelved: updatedRooms.map(r => ({ id: r.id, reason: toShelve.get(r.id)?.reason || 'cooled' })),
    };
  }
}
