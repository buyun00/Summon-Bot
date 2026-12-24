import {
  claimRecords, workCaseRecords, openQuestionRecords, discoverySignalRecords,
} from './cognition-evidence.mjs';
import { isDreamTension } from './attention-signals.mjs';
import { sessionRecords } from './execution-records.mjs';

const MIGRATION_KEY = 'migration:shared_knowledge_base_v1';
const FTS_INDEX_KEY = 'migration:shared_knowledge_fts_v1';

function isOrdinaryGroupRoom(store, roomId) {
  if (!roomId) return false;
  const room = store.get('rooms', roomId);
  return Boolean(room && room.mode === 'group');
}

function isStandalonePrivateWorkCase(store, wc) {
  if (!wc) return false;
  if (wc.private_work === true) return true;
  if (!wc.task_id && Array.isArray(wc.session_ids) && wc.session_ids.length === 1) {
    const sess = store.get(sessionRecords, wc.session_ids[0]);
    if (sess?.private_work === true) return true;
  }
  return false;
}

function hasPrivateAncestor(store, session) {
  let cursor = session;
  const visited = new Set();
  while (cursor?.origin_execution?.kind === 'session' && cursor.origin_execution.id && !visited.has(cursor.origin_execution.id)) {
    visited.add(cursor.origin_execution.id);
    const parent = store.get(sessionRecords, cursor.origin_execution.id);
    if (!parent) return true; // Unknown ancestor -> conservatively preserve private_work!
    if (parent.private_work === true && parent.internal_deep_discuss !== true) return true;
    cursor = parent;
  }
  return false;
}

/**
 * One-time idempotent, transactional migration for the Shared Knowledge Base refactoring:
 * - Strict whitelist: clears legacy system-default `domain_private` read barriers ONLY on records
 *   with a verified existing ordinary group room (`mode === 'group'`), leaving unknown, deleted-room,
 *   sourceless, direct-message, `private_to_user`, `explicit_private`, `result_access: 'revoked'`,
 *   private standalone work cases, dream tensions, and `personal.rhythm` records untouched.
 * - Converts legacy `internal_deep_discuss: true` ordinary-group research sessions to
 *   `delivery_mode: 'silent'` without weakening inherited or unknown-origin `private_work`.
 * - Strips redundant `shared_rooms` flags from ordinary group messages while preserving explicit
 *   shares on restricted objects (Bot private files, DM events, calls).
 * - Tracks FTS index rebuild separately (`FTS_INDEX_KEY`) so unavailable or failed FTS indexing is
 *   never marked completed and cleanly retries once SQLite FTS is healthy.
 */
export function migrateSharedKnowledgeBase({ store, cognitionStore = null }) {
  if (!store) return { skipped: true };
  const dataMarker = store.get('platform-settings', MIGRATION_KEY);
  const ftsMarker = store.get('platform-settings', FTS_INDEX_KEY);
  if (dataMarker?.completed === true && ftsMarker?.completed === true) return { skipped: true };

  const stats = {
    claims_updated: 0,
    work_cases_updated: 0,
    work_cases_private_protected: 0,
    open_questions_updated: 0,
    signals_updated: 0,
    ideas_updated: 0,
    tensions_updated: 0,
    sessions_updated: 0,
    redundant_shares_cleaned: 0,
    fts_indexed: 0,
    fts_ok: Boolean(ftsMarker?.completed === true),
  };

  if (dataMarker?.completed !== true) {
    store.transaction(() => {
      // 1. Legacy internal_deep_discuss sessions MUST be migrated FIRST so downstream work_case
      //    classification sees each session's final private_work state (never locking silent research cases!).
      for (const s of store.list(sessionRecords)) {
        if (!s || s.internal_deep_discuss !== true) continue;
        const originRoomId = s.origin_room?.kind === 'room' ? s.origin_room.id : null;
        const isOrdinaryOrigin = Boolean(originRoomId && isOrdinaryGroupRoom(store, originRoomId));
        const inheritedPrivate = !isOrdinaryOrigin || hasPrivateAncestor(store, s);
        const nextPrivate = inheritedPrivate ? Boolean(s.private_work) : false;
        if (s.delivery_mode !== 'silent' || Boolean(s.private_work) !== nextPrivate) {
          store.save(sessionRecords, {
            id: s.id,
            delivery_mode: 'silent',
            private_work: nextPrivate,
          });
          stats.sessions_updated++;
        }
      }

      // 2. Cognition claims: whitelist ONLY records from verified existing ordinary group rooms
      for (const c of store.list(claimRecords)) {
        if (!c || c.private_to_user === true || c.explicit_private === true || c.result_access === 'revoked') continue;
        const srcRoom = c.source_room_id || (c.scope?.kind === 'room' ? c.scope.id : null);
        if (!isOrdinaryGroupRoom(store, srcRoom)) continue;
        if (c.visibility !== 'shared_signal' || c.allowed_reuse !== true) {
          store.save(claimRecords, { id: c.id, visibility: 'shared_signal', allowed_reuse: true });
          stats.claims_updated++;
        }
      }

      // 3. Work cases: protect genuinely private standalone-session cases (using post-migration session state!)
      //    with private_work:true (NOT explicit_private:true so the owning Bot retains access), and whitelist ordinary group cases.
      for (const wc of store.list(workCaseRecords)) {
        if (!wc || wc.deleted || wc.private_to_user === true || wc.explicit_private === true || wc.result_access === 'revoked') continue;
        if (isStandalonePrivateWorkCase(store, wc)) {
          const linkedSess = (!wc.task_id && Array.isArray(wc.session_ids) && wc.session_ids.length === 1)
            ? store.get(sessionRecords, wc.session_ids[0])
            : null;
          const ownerBotId = wc.owner_bot_id || linkedSess?.owner?.id || linkedSess?.execution_actor?.id || linkedSess?.bot_id || null;
          if (wc.private_work !== true || wc.visibility !== 'domain_private' || (ownerBotId && wc.owner_bot_id !== ownerBotId)) {
            store.save(workCaseRecords, {
              id: wc.id,
              private_work: true,
              visibility: 'domain_private',
              ...(ownerBotId ? { owner_bot_id: ownerBotId } : {}),
            });
            stats.work_cases_private_protected++;
          }
          continue;
        }
        if (!isOrdinaryGroupRoom(store, wc.room_id)) continue;
        if (wc.visibility !== 'shared_signal') {
          store.save(workCaseRecords, { id: wc.id, visibility: 'shared_signal' });
          stats.work_cases_updated++;
        }
      }

      // 4. Open questions: whitelist verified ordinary group rooms
      for (const q of store.list(openQuestionRecords)) {
        if (!q || q.private_to_user === true || q.explicit_private === true || q.result_access === 'revoked') continue;
        if (!isOrdinaryGroupRoom(store, q.room_id)) continue;
        if (q.visibility !== 'shared_signal') {
          store.save(openQuestionRecords, { id: q.id, visibility: 'shared_signal' });
          stats.open_questions_updated++;
        }
      }

      // 5. Discovery signals: whitelist verified ordinary group rooms
      for (const sig of store.list(discoverySignalRecords)) {
        if (!sig || sig.private_to_user === true || sig.explicit_private === true) continue;
        if (!isOrdinaryGroupRoom(store, sig.room_id)) continue;
        if (sig.visibility !== 'shared_signal') {
          store.save(discoverySignalRecords, { id: sig.id, visibility: 'shared_signal' });
          stats.signals_updated++;
        }
      }

      // 6. Platform ideas (non-personal, verified ordinary group rooms)
      for (const idea of store.list('platform-ideas')) {
        if (!idea || idea.private_to_user === true || idea.explicit_private === true || idea.domain === 'personal.rhythm') continue;
        if (!isOrdinaryGroupRoom(store, idea.room_id)) continue;
        if (idea.visibility !== 'shared_signal') {
          store.save('platform-ideas', { id: idea.id, visibility: 'shared_signal' });
          stats.ideas_updated++;
        }
      }

      // 7. Business attention tensions (preserve dream tensions, personal.rhythm, DMs, explicit private, unknown rooms)
      for (const t of store.list('attention-field')) {
        if (!t || isDreamTension(t) || t.domain === 'personal.rhythm' || t.private_to_user === true || t.explicit_private === true) continue;
        if (!isOrdinaryGroupRoom(store, t.room_id)) continue;
        if (t.visibility !== 'shared_signal') {
          store.save('attention-field', { id: t.id, visibility: 'shared_signal' });
          stats.tensions_updated++;
        }
      }

      // 8. Clean redundant shared_rooms on ordinary group messages (keep explicit grants on Bot private files & DM/call records!)
      for (const msg of store.list('messages')) {
        if (!msg || !Array.isArray(msg.shared_rooms) || !msg.shared_rooms.length) continue;
        if (msg.card?.private_to_user) continue;
        if (isOrdinaryGroupRoom(store, msg.roomId)) {
          store.save('messages', { id: msg.id, shared_rooms: [] });
          stats.redundant_shares_cleaned++;
        }
      }

      // 9. Mark data migration completion atomically inside the transaction
      store.save('platform-settings', {
        id: MIGRATION_KEY,
        completed: true,
        version: 1,
        completed_at: new Date().toISOString(),
        stats,
      });
    });
  }

  // 10. Separately rebuild expanded SQLite FTS index and mark FTS ready ONLY if FTS is available with 0 errors
  if (ftsMarker?.completed !== true && cognitionStore?.rebuildFtsIndex) {
    const ftsRes = cognitionStore.rebuildFtsIndex();
    const ok = Boolean(ftsRes && typeof ftsRes === 'object' ? (ftsRes.ok && ftsRes.fts_available) : Number(ftsRes) > 0);
    stats.fts_indexed = typeof ftsRes === 'object' ? (ftsRes.indexed || 0) : Number(ftsRes || 0);
    stats.fts_ok = ok;
    if (ok) {
      store.save('platform-settings', {
        id: FTS_INDEX_KEY,
        completed: true,
        version: 1,
        indexed: stats.fts_indexed,
        completed_at: new Date().toISOString(),
      });
    }
  }

  return { skipped: false, stats };
}
