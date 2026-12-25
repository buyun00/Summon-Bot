import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { claimRecords, cleanShort } from './cognition-store.mjs';
import { reject } from './contract.mjs';
import { mergeSessionMaterializedManifest, sessionResourcesDir } from './session-work.mjs';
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

  canActorReadRoomHistory(actor, roomId) {
    if (!roomId) return true;
    if (!actor || actor.kind === 'user' || actor.kind === 'platform') return true;
    if (this.platform.canReadRoomHistory) {
      return this.platform.canReadRoomHistory(actor, { kind: 'room', id: roomId });
    }
    const room = this.platform.store.get('rooms', roomId);
    if (!room) return false;
    if (Array.isArray(room.members) && room.members.includes(actor.id)) return true;
    return actor.kind === 'bot' && room.mode === 'group';
  }

  isRoomPrivateDirect(roomId) {
    if (!roomId) return false;
    const room = this.platform.store.get('rooms', roomId);
    return Boolean(room && room.mode === 'direct');
  }

  roomOriginMeta(roomId, actor = null) {
    if (!roomId) return null;
    const room = this.platform.store.get('rooms', roomId);
    if (!room) return { room_id: roomId, archived: false };
    if (actor && !this.canActorReadRoomHistory(actor, roomId)) return null;
    return {
      room_id: room.id,
      ...(room.name ? { room_name: room.name } : {}),
      archived: Boolean(room.archivedAt),
    };
  }

  #isRestrictedClaimForActor(claim, actor) {
    if (!claim) return true;
    if (actor?.kind === 'user' || actor?.kind === 'platform') return false;
    if (claim.private_to_user === true || claim.explicit_private === true || claim.result_access === 'revoked') return true;
    const srcRoom = claim.source_room_id || (claim.scope?.kind === 'room' ? claim.scope.id : null);
    if (srcRoom && !this.canActorReadRoomHistory(actor, srcRoom)) return true;
    // Enforce per-dependency revocation for multi-image / derived claims!
    if (Array.isArray(claim.source_refs) && claim.source_refs.length && this.platform.canReadReference) {
      for (const depRef of claim.source_refs) {
        if (!this.platform.canReadReference(depRef, { actor })) return true;
      }
    }
    return false;
  }

  canAccessClaim(claim, { actor } = {}) {
    if (!claim || claim.status !== 'active') return false;
    return !this.#isRestrictedClaimForActor(claim, actor);
  }

  canAccessWorkCase(wc, { actor } = {}) {
    if (!wc || wc.deleted) return false;
    if (actor?.kind !== 'user' && actor?.kind !== 'platform') {
      if (wc.private_to_user === true || wc.explicit_private === true || wc.result_access === 'revoked') return false;
      if (wc.private_work === true && wc.owner_bot_id !== actor?.id) return false;
      if (!wc.task_id && Array.isArray(wc.session_ids) && wc.session_ids.length === 1) {
        const s = this.platform.store.get('platform-sessions', wc.session_ids[0]);
        if (s?.private_work === true && s.owner?.id !== actor?.id && s.execution_actor?.id !== actor?.id) return false;
      }
      if (wc.room_id && !this.canActorReadRoomHistory(actor, wc.room_id)) return false;
    }
    return true;
  }

  // ==================== Instructions, Facts & Preferences (Section 5.1) ====================

  resolveEffectiveInstructions({ actor = { kind: 'user', id: 'user' }, roomId = null, goalId = null, projectId = null, asOf = null } = {}) {
    const asOfMs = asOf ? Date.parse(asOf) : null;
    const nowMs = asOfMs ?? Date.now();
    const all = this.cognitionStore.store.list(claimRecords).filter(c => {
      if (c.status !== 'active' || c.claim_type !== 'instruction') return false;
      if (!beforeCutoff(c.learned_at || c.created_at, asOfMs)) return false;
      if (c.valid_until && Date.parse(c.valid_until) <= nowMs) return false;
      if (c.valid_from && Date.parse(c.valid_from) > nowMs) return false;
      // Rule applicability is decided by explicit scope, evidence, and validity — NOT by whether
      // the source room is archived or joined. Only genuinely private/DM/revoked claims are restricted.
      if (this.#isRestrictedClaimForActor(c, actor)) return false;
      if (c.scope?.kind === 'global') return true;
      if (c.scope?.kind === 'room') return Boolean(roomId && c.scope.id === roomId);
      if (c.scope?.kind === 'goal') return Boolean(goalId && c.scope.id === goalId);
      if (c.scope?.kind === 'project') return Boolean(projectId && c.scope.id === projectId);
      return false;
    });

    const hasDirectUserEvidence = c => (c.positive_evidence || []).some(e =>
      e && (e.source_kind === 'user_message' || e.source_kind === 'user_action'));
    const rankOf = c => (c.scope?.kind === 'goal' ? 4 : c.scope?.kind === 'room' ? 3 : c.scope?.kind === 'project' ? 2 : 1);
    // Evaluate broadest -> narrowest (and oldest -> newest within the same rank) so conflict resolution
    // is strictly order-independent and a locked or user-bound broad rule can never be waived by iteration order.
    const ordered = [...all].sort((a, b) =>
      (rankOf(a) - rankOf(b))
      || String(a.observed_at || a.updated_at || '').localeCompare(String(b.observed_at || b.updated_at || ''))
      || String(a.id || '').localeCompare(String(b.id || '')));
    const bySubject = new Map();
    for (const c of ordered) {
      const subj = c.subject.toLowerCase();
      const prev = bySubject.get(subj);
      if (!prev) {
        bySubject.set(subj, c);
        continue;
      }
      const prevRank = rankOf(prev);
      const nextRank = rankOf(c);
      const prevLocked = prev.overridable === false || prev.non_overridable === true;
      const prevUserBound = hasDirectUserEvidence(prev);
      const nextUserBound = hasDirectUserEvidence(c);
      if (nextRank > prevRank) {
        // Local exception overrides broader rule ONLY when broader rule allows override and
        // an assistant-inferred narrower claim cannot silently waive a direct user hard rule.
        if (prevLocked || (prevUserBound && !nextUserBound)) continue;
        bySubject.set(subj, c);
      } else if (nextRank === prevRank) {
        if (prevUserBound && !nextUserBound) continue;
        bySubject.set(subj, c);
      }
    }
    return [...bySubject.values()]
      .sort((a, b) => rankOf(b) - rankOf(a))
      .map(c => {
        const origin = this.roomOriginMeta(c.source_room_id || (c.scope?.kind === 'room' ? c.scope.id : null), actor);
        return {
          ...c,
          ...(origin ? { origin } : {}),
          use: 'effective',
          ref: { kind: 'claim', id: c.id },
          read_args: { ref: { kind: 'claim', id: c.id } },
        };
      });
  }

  resolvePreferences({ actor = { kind: 'user', id: 'user' }, roomId = null, goalId = null, projectId = null, asOf = null } = {}) {
    const asOfMs = asOf ? Date.parse(asOf) : null;
    const nowMs = asOfMs ?? Date.now();
    return this.cognitionStore.store.list(claimRecords)
      .filter(c => {
        if (c.status !== 'active' || c.claim_type !== 'preference') return false;
        if (!beforeCutoff(c.learned_at || c.created_at, asOfMs)) return false;
        if (c.valid_until && Date.parse(c.valid_until) <= nowMs) return false;
        if (c.valid_from && Date.parse(c.valid_from) > nowMs) return false;
        return !this.#isRestrictedClaimForActor(c, actor);
      })
      .map(c => {
        const appliesToCurrent = c.scope?.kind === 'global'
          || (c.scope?.kind === 'room' && Boolean(roomId && c.scope.id === roomId))
          || (c.scope?.kind === 'goal' && Boolean(goalId && c.scope.id === goalId))
          || (c.scope?.kind === 'project' && Boolean(projectId && c.scope.id === projectId));
        const originRoomId = c.source_room_id || (c.scope?.kind === 'room' ? c.scope.id : null);
        const origin = this.roomOriginMeta(originRoomId, actor);
        return {
          id: c.id,
          revision: c.revision || 1,
          subject: c.subject,
          scope: c.scope,
          ...(origin ? { origin } : {}),
          applies_to_current: appliesToCurrent,
          use: appliesToCurrent ? 'effective' : 'reference',
          ref: { kind: 'claim', id: c.id },
          read_args: { ref: { kind: 'claim', id: c.id } },
          visibility: c.visibility || 'shared_signal',
          allowed_reuse: c.allowed_reuse !== false,
          proposition: c.proposition,
          estimate: c.bayesian?.unknown ? null : (c.bayesian?.estimate ?? c.confidence ?? null),
          unknown: Boolean(c.bayesian?.unknown || c.confidence == null),
          auto_apply_paused: Boolean(c.auto_apply_paused),
          sample_bias: c.sample_bias || c.bayesian?.sample_bias || null,
          positive_count: (c.positive_evidence || []).filter(e => e.independent !== false).length,
          negative_count: (c.negative_evidence || []).filter(e => e.independent !== false).length,
          consecutive_misses: c.consecutive_misses || 0,
        };
      });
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
      // Persist snapshot_refs on session so continuations can detect mid-session revocation even if goal_revision didn't change!
      const refs = [];
      const seen = new Set();
      const pushRef = r => {
        if (!r || typeof r !== 'object' || !r.kind) return;
        const k = r.kind === 'workspace_file' ? `wf:${r.workspace_id}:${r.path}` : (r.id ? `${r.kind}:${r.id}` : '');
        if (!k || seen.has(k)) return;
        seen.add(k);
        refs.push(r.kind === 'workspace_file' ? { kind: 'workspace_file', workspace_id: r.workspace_id, path: r.path } : { kind: r.kind, id: r.id });
      };
      for (const r of (session.resource_refs || [])) pushRef(r);
      for (const att of (packet.attachments?.items || [])) {
        if (!att?.readable) continue;
        pushRef(att.kind === 'workspace_file' ? { kind: 'workspace_file', workspace_id: att.workspace_id, path: att.path } : { kind: 'file', id: att.id });
      }
      for (const u of (packet.user_originals || [])) {
        if (u?.message_id) pushRef({ kind: 'event', id: u.message_id });
      }
      for (const c of (packet.counterexamples || [])) pushRef(c?.ref);
      for (const rc of (packet.related_cases || [])) pushRef(rc?.ref);
      for (const bl of (packet.resource_backlinks || [])) {
        pushRef(bl?.ref);
        for (const tr of (bl?.target_refs || [])) pushRef(tr);
      }
      try {
        this.platform.store?.save?.('platform-sessions', {
          id: session.id,
          snapshot_path: jsonPath,
          snapshot_refs: refs,
        });
      } catch {}
      return { path: jsonPath, goal_revision: rev, snapshot_refs: refs };
    } catch {
      return null;
    }
  }

  auditSessionSnapshotAccess(session, actor) {
    if (!session || !this.platform.canReadReference) return { ok: true, revoked_refs: [] };
    const allRefs = [];
    const seen = new Set();
    for (const r of [...(session.snapshot_refs || []), ...(session.resource_refs || [])]) {
      if (!r || typeof r !== 'object' || !r.kind) continue;
      const k = r.kind === 'workspace_file' ? `wf:${r.workspace_id}:${r.path}` : (r.id ? `${r.kind}:${r.id}` : '');
      if (!k || seen.has(k)) continue;
      seen.add(k);
      allRefs.push(r);
    }
    const revoked = [];
    for (const ref of allRefs) {
      let readable = false;
      try { readable = Boolean(this.platform.canReadReference(ref, { actor, session })); } catch { readable = false; }
      if (!readable) revoked.push(ref);
    }
    return { ok: revoked.length === 0, revoked_refs: revoked };
  }

  invalidateSessionSnapshotFile(session) {
    if (!session?.snapshot_path) return;
    try { unlinkSync(session.snapshot_path); } catch {}
    try {
      this.platform.store?.save?.('platform-sessions', {
        id: session.id,
        snapshot_path: null,
      });
    } catch {}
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
      // Session tokens verify LIVE participation/execution authority in the originating work room —
      // NEVER weaken this check to read-only history visibility!
      const canOperateOrigin = this.platform.canParticipateInSpace
        ? this.platform.canParticipateInSpace(matched.actor, { kind: 'room', id: matched.room_id }, { requireUnarchived: true })
        : this.canActorReadRoom(matched.actor, matched.room_id);
      if (!canOperateOrigin) {
        this.revokeSessionQueryTokens(matched.session_id);
        reject('cognition_access_revoked', 'Caller no longer has active execution authority in this Room', 403);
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
      });
      return { ok: true, op, goal_revision: binding.goal_revision, ...res };
    }
    if (op === 'find') {
      if (!this.platform.queries?.find) reject('unavailable', 'Unified find query service is unavailable', 503);
      const q = typeof body.query === 'string' ? cleanShort(body.query, 240) : '';
      const result = await this.platform.queries.find({
        ...(body.kind ? { kind: String(body.kind) } : {}),
        ...(body.scope && typeof body.scope === 'object' ? { scope: body.scope } : {}),
        ...(q ? { query: q } : {}),
        ...(typeof body.cursor === 'string' && body.cursor ? { cursor: body.cursor } : {}),
      }, { actor: binding.actor, session });
      return { ok: true, op, goal_revision: binding.goal_revision, ...result };
    }
    if (op === 'read') {
      if (!this.platform.queries?.read) reject('unavailable', 'Unified read query service is unavailable', 503);
      if (!body.ref || typeof body.ref !== 'object') reject('invalid_arguments', 'ref object is required for read op');
      const result = await this.platform.queries.read({
        ref: body.ref,
        ...(typeof body.path === 'string' ? { path: body.path } : {}),
        ...(typeof body.directory === 'string' ? { directory: body.directory } : {}),
        ...(typeof body.cursor === 'string' && body.cursor ? { cursor: body.cursor } : {}),
        ...(Number.isSafeInteger(Number(body.limit)) && Number(body.limit) > 0 ? { limit: Number(body.limit) } : {}),
        ...(Number.isSafeInteger(Number(body.lines)) && Number(body.lines) > 0 ? { lines: Number(body.lines) } : {}),
        ...(Number.isSafeInteger(Number(body.revision)) && Number(body.revision) > 0 ? { revision: Number(body.revision) } : {}),
      }, { actor: binding.actor, session });
      return { ok: true, op, goal_revision: binding.goal_revision, result };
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
    const newlyMaterialized = [];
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
            if (mat?.host_path) {
              item.host_path = mat.host_path;
              newlyMaterialized.push(mat);
            }
          } else {
            const ws = resolver.platform.workspace?.({ kind: 'workspace', id: item.workspace_id }, { actor: binding.actor, session });
            if (ws?.path) item.host_path = join(ws.path, item.path);
          }
        } else if (resolver.platform.files?.materializeToHostPath) {
          const mat = await resolver.platform.files.materializeToHostPath(item.id, { actor: binding.actor, session }, destDir, item.revision);
          if (mat?.host_path) {
            item.host_path = mat.host_path;
            newlyMaterialized.push(mat);
          }
        }
      } catch {
        item.readable = false;
        item.reason = 'materialization_failed';
      }
    }
    if (newlyMaterialized.length && resolver.platform.store?.get && resolver.platform.store?.save) {
      try {
        const liveSession = resolver.platform.store.get('platform-sessions', session.id) || session;
        const manifest = mergeSessionMaterializedManifest(liveSession.materialized_manifest, newlyMaterialized);
        resolver.platform.store.save('platform-sessions', { id: session.id, materialized_manifest: manifest });
      } catch {}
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
