import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claimRecords, cleanShort } from './cognition-store.mjs';
import { reject } from './contract.mjs';
import { sessionResourcesDir } from './session-work.mjs';
import { beforeCutoff } from './cognition-cutoff.mjs';
import { resolveForQuery } from './cognition-search.mjs';
import { buildDiscoveryDirectory } from './cognition-directory.mjs';
import { assembleWorkerPacket } from './cognition-packet.mjs';

function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export class CognitionResolver {
  constructor({ platform, cognitionStore }) {
    this.platform = platform;
    this.cognitionStore = cognitionStore;
    this.sessionTokens = new Map(); // token -> binding
    this.tokensBySession = new Map(); // sessionId -> Set<token>
  }

  // ==================== Access & Scope Intersection ====================

  canActorReadRoom(actor, roomId) {
    if (!roomId) return true;
    if (!actor || actor.kind === 'user' || actor.kind === 'platform') return true;
    if (actor.kind !== 'bot') return false;
    const room = this.platform.store.get('rooms', roomId);
    if (!room || room.archivedAt) return false;
    return Array.isArray(room.members) && room.members.includes(actor.id);
  }

  canAccessClaim(claim, { actor, roomId = null, allowCrossRoom = true } = {}) {
    if (!claim || claim.status !== 'active') return false;
    const srcRoom = claim.source_room_id || (claim.scope?.kind === 'room' ? claim.scope.id : null);
    if (srcRoom && !this.canActorReadRoom(actor, srcRoom)) return false;
    if (srcRoom && roomId && srcRoom !== roomId) {
      if (!allowCrossRoom) return false;
      if (claim.visibility !== 'shared_signal' && !claim.allowed_reuse) return false;
    }
    return true;
  }

  canAccessWorkCase(wc, { actor, roomId = null, allowCrossRoom = true } = {}) {
    if (!wc || wc.deleted) return false;
    if (wc.room_id && !this.canActorReadRoom(actor, wc.room_id)) {
      return wc.visibility === 'shared_signal' && allowCrossRoom;
    }
    if (wc.room_id && roomId && wc.room_id !== roomId) {
      // Being a member of both rooms does NOT allow leaking private room work cases across rooms!
      return allowCrossRoom && (wc.visibility === 'shared_signal' || wc.allowed_reuse === true);
    }
    return true;
  }

  // ==================== Instructions, Facts & Preferences (Section 5.1) ====================

  resolveEffectiveInstructions({ actor = { kind: 'user', id: 'user' }, roomId = null, goalId = null, asOf = null } = {}) {
    const asOfMs = asOf ? Date.parse(asOf) : null;
    const nowMs = asOfMs ?? Date.now();
    const all = this.cognitionStore.store.list(claimRecords).filter(c => {
      if (c.status !== 'active' || c.claim_type !== 'instruction') return false;
      if (!beforeCutoff(c.learned_at || c.created_at, asOfMs)) return false;
      if (c.valid_until && Date.parse(c.valid_until) <= nowMs) return false;
      if (c.valid_from && Date.parse(c.valid_from) > nowMs) return false;
      if (!this.canAccessClaim(c, { actor, roomId })) return false;
      // Scope applicability: global, matching room, or matching goal
      if (c.scope?.kind === 'global') return true;
      if (c.scope?.kind === 'room') return roomId && c.scope.id === roomId;
      if (c.scope?.kind === 'goal') return goalId && c.scope.id === goalId;
      return false;
    });

    // Specificity resolution: goal > room > global (local exception overrides same-subject global WITHOUT mutating global!)
    const rankOf = c => (c.scope?.kind === 'goal' ? 3 : c.scope?.kind === 'room' ? 2 : 1);
    const bySubject = new Map();
    for (const c of all) {
      const subj = c.subject.toLowerCase();
      const prev = bySubject.get(subj);
      if (!prev
        || rankOf(c) > rankOf(prev)
        || (rankOf(c) === rankOf(prev) && String(c.observed_at || c.updated_at || '') > String(prev.observed_at || prev.updated_at || ''))) {
        bySubject.set(subj, c);
      }
    }
    return [...bySubject.values()].sort((a, b) => rankOf(b) - rankOf(a));
  }

  resolvePreferences({ actor = { kind: 'user', id: 'user' }, roomId = null, asOf = null } = {}) {
    const asOfMs = asOf ? Date.parse(asOf) : null;
    const nowMs = asOfMs ?? Date.now();
    return this.cognitionStore.store.list(claimRecords)
      .filter(c => {
        if (c.status !== 'active' || c.claim_type !== 'preference') return false;
        if (!beforeCutoff(c.learned_at || c.created_at, asOfMs)) return false;
        if (c.valid_until && Date.parse(c.valid_until) <= nowMs) return false;
        return this.canAccessClaim(c, { actor, roomId });
      })
      .map(c => ({
        id: c.id,
        subject: c.subject,
        scope: c.scope,
        visibility: c.visibility || (c.source_room_id ? 'domain_private' : 'shared_signal'),
        allowed_reuse: Boolean(c.allowed_reuse || c.visibility === 'shared_signal'),
        proposition: c.proposition,
        estimate: c.bayesian?.unknown ? null : (c.bayesian?.estimate ?? c.confidence ?? null),
        unknown: Boolean(c.bayesian?.unknown || c.confidence == null),
        auto_apply_paused: Boolean(c.auto_apply_paused),
        sample_bias: c.sample_bias || c.bayesian?.sample_bias || null,
        positive_count: (c.positive_evidence || []).filter(e => e.independent !== false).length,
        negative_count: (c.negative_evidence || []).filter(e => e.independent !== false).length,
        consecutive_misses: c.consecutive_misses || 0,
      }));
  }

  // ==================== Task-Scoped Retrieval A_task(m, q) (Section 5.2) ====================

  resolveForQuery(options) {
    return resolveForQuery(this, options);
  }

  /**
   * Build a permission-filtered, directory-first catalog for open-ended L4 Discovery sessions (Section 3.3).
   * Strictly filters by caller & room visibility BEFORE returning any title, path, or summary.
   * Includes BOTH successful and reworked/failed work cases, low-energy/expired non-dismissed tensions,
   * recent signals, active mandates, and full-archive handles without silent truncation.
   */
  buildDiscoveryDirectory(options) {
    return buildDiscoveryDirectory(this, options);
  }

  // ==================== Worker Primary-Source Packet (Section 3.4 / R01 & R02) ====================

  assembleWorkerPacket(options) {
    return assembleWorkerPacket(this, options);
  }

  writeSessionSnapshotFile(session, packet) {
    if (!session?.id || !packet) return null;
    try {
      const dir = sessionResourcesDir(this.platform.dataRoot, session.id);
      mkdirSync(dir, { recursive: true });
      const rev = packet.goal_revision || 1;
      const jsonPath = join(dir, `primary-source-packet-g${rev}.json`);
      const { _all_user_originals: _omit, ...serializable } = packet;
      writeFileSync(jsonPath, JSON.stringify(serializable, null, 2) + '\n', 'utf8');
      return { path: jsonPath, goal_revision: rev };
    } catch {
      return null;
    }
  }

  // ==================== Session-Scoped Read-Only Cognition Query Token (Section 3.4 / R02) ====================

  issueSessionQueryToken({ session, actor, goalId = null, goalRevision = 1, roomId = null, stopEpoch = 0, ttlMs = 2 * 3_600_000 }) {
    if (!session?.id || !actor) return null;
    const token = randomBytes(24).toString('hex');
    const nowMs = Date.now();
    const binding = {
      token,
      session_id: session.id,
      actor: { kind: actor.kind, id: actor.id },
      room_id: roomId || session.origin_room?.id || null,
      goal_id: goalId || session.task_id || null,
      goal_revision: Number.isSafeInteger(goalRevision) ? goalRevision : 1,
      stop_epoch: Number.isSafeInteger(stopEpoch) ? stopEpoch : 0,
      issued_at: nowMs,
      expires_at: nowMs + Math.max(60_000, ttlMs),
      revoked: false,
    };
    this.sessionTokens.set(token, binding);
    let set = this.tokensBySession.get(session.id);
    if (!set) {
      set = new Set();
      this.tokensBySession.set(session.id, set);
    }
    set.add(token);
    return { token, expires_at: new Date(binding.expires_at).toISOString(), goal_revision: binding.goal_revision };
  }

  revokeSessionQueryTokens(sessionId) {
    const set = this.tokensBySession.get(sessionId);
    if (!set) return 0;
    let count = 0;
    for (const token of set) {
      const b = this.sessionTokens.get(token);
      if (b) b.revoked = true;
      this.sessionTokens.delete(token);
      count++;
    }
    this.tokensBySession.delete(sessionId);
    return count;
  }

  revokeTokensForRoom(roomId) {
    if (!roomId) return 0;
    let count = 0;
    for (const [token, b] of this.sessionTokens.entries()) {
      if (b.room_id === roomId) {
        b.revoked = true;
        this.sessionTokens.delete(token);
        this.tokensBySession.get(b.session_id)?.delete(token);
        count++;
      }
    }
    return count;
  }

  verifySessionQueryToken(rawToken) {
    if (typeof rawToken !== 'string' || !rawToken.trim()) {
      reject('unauthorized', 'Cognition query token is required', 401);
    }
    let matched = null;
    for (const [k, v] of this.sessionTokens.entries()) {
      if (sameToken(k, rawToken.trim())) {
        matched = v;
        break;
      }
    }
    if (!matched || matched.revoked) {
      reject('cognition_token_revoked', 'Session cognition query token is invalid or revoked', 401);
    }
    if (Date.now() > matched.expires_at) {
      this.revokeSessionQueryTokens(matched.session_id);
      reject('cognition_token_expired', 'Session cognition query token has expired', 401);
    }
    // Live re-verification on EVERY request!
    const session = this.platform.store.get('platform-sessions', matched.session_id);
    if (!session || session.authority_revoked || !this.platform.isActiveSession(session)) {
      this.revokeSessionQueryTokens(matched.session_id);
      reject('cognition_session_inactive', 'Session is no longer active or has been revoked', 403);
    }
    if (matched.room_id) {
      if (!this.canActorReadRoom(matched.actor, matched.room_id)) {
        this.revokeSessionQueryTokens(matched.session_id);
        reject('cognition_access_revoked', 'Caller no longer has read access to this Room', 403);
      }
      const liveStopEpoch = this.platform.deliveries?.roomStopEpoch?.(matched.room_id) ?? 0;
      if (liveStopEpoch > matched.stop_epoch) {
        this.revokeSessionQueryTokens(matched.session_id);
        reject('cognition_room_stopped', 'Room was stopped; stale cognition query token invalidated', 403);
      }
    }
    if (matched.goal_id) {
      const liveTask = this.platform.tasks?.get?.(matched.goal_id);
      if (liveTask && Number.isSafeInteger(liveTask.goal_revision) && liveTask.goal_revision > matched.goal_revision) {
        matched.goal_revision = liveTask.goal_revision;
      }
    }
    return { binding: matched, session };
  }

  async handleSessionQuery(rawToken, body = {}) {
    const { binding, session } = this.verifySessionQueryToken(rawToken);
    const op = cleanShort(String(body.op || 'packet'), 32).toLowerCase();
    const task = binding.goal_id ? this.platform.tasks?.get?.(binding.goal_id) : null;

    if (op === 'packet') {
      const packet = this.assembleWorkerPacket({
        actor: binding.actor,
        session,
        task,
        roomId: binding.room_id,
        goalRevision: binding.goal_revision,
        attachmentOffset: Number(body.offset) || 0,
        attachmentLimit: Number(body.limit) || 12,
      });
      const { _all_user_originals: _omit, ...publicPacket } = packet;
      return { ok: true, op, packet: publicPacket };
    }
    if (op === 'messages') {
      const packet = this.assembleWorkerPacket({
        actor: binding.actor,
        session,
        task,
        roomId: binding.room_id,
        goalRevision: binding.goal_revision,
      });
      const fullOriginals = Array.isArray(packet._all_user_originals) ? packet._all_user_originals : packet.user_originals;
      const offset = Math.max(0, Number(body.offset) || 0);
      const limit = Math.max(1, Math.min(30, Number(body.limit) || 16));
      return {
        ok: true,
        op,
        goal_revision: binding.goal_revision,
        total: fullOriginals.length,
        offset,
        limit,
        has_more: offset + limit < fullOriginals.length,
        next_offset: offset + limit < fullOriginals.length ? (offset + limit) : null,
        user_originals: fullOriginals.slice(offset, offset + limit),
        upstream_suggestions: packet.upstream_suggestions,
      };
    }
    if (op === 'attachments') {
      return await queryAttachments({ resolver: this, body, binding, session, task, op });
    }
    if (op === 'constraints') {
      const instructions = this.resolveEffectiveInstructions({
        actor: binding.actor,
        roomId: binding.room_id,
        goalId: binding.goal_id,
      });
      return {
        ok: true,
        op,
        goal_revision: binding.goal_revision,
        task_constraints: task?.active_constraints || [],
        constraint_changes: task?.constraint_changes || [],
        instructions,
      };
    }
    if (op === 'search') {
      const q = cleanShort(String(body.query || ''), 240);
      const res = this.resolveForQuery({
        actor: binding.actor,
        roomId: binding.room_id,
        goalId: binding.goal_id,
        query: q,
        capabilityTags: Array.isArray(body.tags) ? body.tags : [],
        limit: Math.max(1, Math.min(20, Number(body.limit) || 10)),
        allowCrossRoom: session.source_kind !== 'autonomous',
      });
      return { ok: true, op, goal_revision: binding.goal_revision, ...res };
    }
    reject('invalid_arguments', `Unsupported cognition query op: ${op}`);
  }
}

async function queryAttachments({ resolver, body, binding, session, task, op }) {
  const offset = Math.max(0, Number(body.offset) || 0);
  const limit = Math.max(1, Math.min(24, Number(body.limit) || 12));
  const packet = resolver.assembleWorkerPacket({
    actor: binding.actor,
    session,
    task,
    roomId: binding.room_id,
    goalRevision: binding.goal_revision,
    attachmentOffset: offset,
    attachmentLimit: limit,
  });
  // Materialize readable items (both file and workspace_file) in this batch to the session's read-only folder when requested
  if (body.materialize !== false) {
    const destDir = sessionResourcesDir(resolver.platform.dataRoot, session.id);
    for (const item of packet.attachments.items) {
      if (!item.readable) continue;
      try {
        if (item.kind === 'workspace_file' && item.workspace_id && item.path) {
          if (resolver.platform.files?.materializeWorkspaceFileToHostPath) {
            const mat = await resolver.platform.files.materializeWorkspaceFileToHostPath(
              { kind: 'workspace', id: item.workspace_id },
              item.path,
              { actor: binding.actor, session },
              destDir,
            );
            if (mat?.host_path) item.host_path = mat.host_path;
          } else {
            const ws = resolver.platform.workspace?.({ kind: 'workspace', id: item.workspace_id }, { actor: binding.actor, session });
            if (ws?.path) item.host_path = join(ws.path, item.path);
          }
        } else if (resolver.platform.files?.materializeToHostPath) {
          const mat = await resolver.platform.files.materializeToHostPath(item.id, { actor: binding.actor, session }, destDir);
          if (mat?.host_path) item.host_path = mat.host_path;
        }
      } catch {
        item.readable = false;
        item.reason = 'materialization_failed';
      }
    }
  }
  return {
    ok: true,
    op,
    goal_revision: binding.goal_revision,
    attachments: packet.attachments,
    unavailable_refs: packet.unavailable_refs,
  };
}
