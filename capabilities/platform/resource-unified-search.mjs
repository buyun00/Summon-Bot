import { createHash } from 'node:crypto';
import { readRoomMemory } from '../memory/store.mjs';
import { claimRecords, workCaseRecords, openQuestionRecords, redactText } from './cognition-evidence.mjs';
import { getVisualShelfSummary } from './visual-shelf.mjs';

const UNIFIED_FTS_KINDS = [
  claimRecords,
  workCaseRecords,
  openQuestionRecords,
  'messages',
  'platform-files',
  'platform-events',
  'visual-shelf',
];

function queryHash(query, scope) {
  const scopeKey = scope ? `${scope.kind || ''}:${scope.id || ''}` : '';
  return createHash('sha256').update(`${String(query || '').trim().toLowerCase()}|${scopeKey}`).digest('hex').slice(0, 12);
}

function parseUnifiedCursor(cursor, expectedHash, actorId) {
  if (!cursor || typeof cursor !== 'string') return 0;
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.v !== 1 || parsed.h !== expectedHash || parsed.a !== actorId) return null;
    if (!Number.isSafeInteger(parsed.o) || parsed.o < 0) return null;
    return parsed.o;
  } catch {
    return null;
  }
}

function encodeUnifiedCursor(offset, hash, actorId) {
  return Buffer.from(JSON.stringify({ v: 1, h: hash, a: actorId, o: offset }), 'utf8').toString('base64url');
}

function roomOriginOf(store, roomId) {
  if (!roomId) return null;
  const room = store.get('rooms', roomId);
  if (!room) return { room_id: roomId, archived: false };
  return {
    room_id: room.id,
    ...(room.name ? { room_name: room.name } : {}),
    archived: Boolean(room.archivedAt),
  };
}

function tokenizeQuery(query) {
  const clean = String(query || '').trim().toLowerCase();
  if (!clean) return [];
  return [...new Set(clean.split(/\s+/).filter(Boolean))];
}

function textMatchScore(haystack, queryLower, tokens) {
  if (!haystack) return 0;
  const lower = String(haystack).toLowerCase();
  if (!lower) return 0;
  let score = 0;
  if (queryLower && lower.includes(queryLower)) score += 1.6;
  let hits = 0;
  for (const tok of tokens) {
    if (lower.includes(tok)) hits++;
  }
  if (tokens.length > 0 && hits > 0) {
    score += (hits / tokens.length) * 1.1;
  }
  return score;
}

function scopeMatchesRoom(scope, roomId) {
  if (!scope) return true;
  if (scope.kind === 'room') return Boolean(roomId && roomId === scope.id);
  return false;
}

function buildFtsCandidate(platform, hit, context, scope, queryLower = '', tokens = []) {
  const { store, visibility } = platform;
  const kind = hit.record_kind;
  const id = hit.record_id;
  if (!kind || !id) return null;

  if (kind === claimRecords) {
    const c = store.get(claimRecords, id);
    if (!c || c.status !== 'active') return null;
    const srcRoom = c.source_room_id || (c.scope?.kind === 'room' ? c.scope.id : null);
    if (!scopeMatchesRoom(scope, srcRoom)) return null;
    const ref = { kind: 'claim', id: c.id };
    const resolved = visibility.resolveRead(ref, context);
    if (resolved.access === 'unavailable') return null;
    const isCounter = c.claim_type === 'counterexample' || (c.negative_evidence || []).length > 0;
    return {
      dedupKey: `claim:${c.id}:${c.revision || 1}`,
      kind: isCounter ? 'counterexample' : 'claim',
      id: c.id,
      ref,
      read_args: { ref },
      revision: c.revision || 1,
      title: c.subject || c.id,
      snippet: redactText(c.proposition || ''),
      origin: roomOriginOf(store, srcRoom),
      applies_to: c.scope || null,
      claim_type: c.claim_type,
      use: 'reference',
      baseScore: isCounter ? 1.35 : 1.1,
    };
  }

  if (kind === workCaseRecords) {
    const wc = store.get(workCaseRecords, id);
    if (!wc || wc.deleted) return null;
    if (!scopeMatchesRoom(scope, wc.room_id)) return null;
    const ref = { kind: 'work_case', id: wc.id };
    const resolved = visibility.resolveRead(ref, context);
    if (resolved.access === 'unavailable') return null;
    const hasRejections = Array.isArray(wc.rejected_versions) && wc.rejected_versions.length > 0;
    const snippetParts = [
      wc.original_request_snapshot?.text ? redactText(wc.original_request_snapshot.text) : '',
      ...(wc.rejected_versions || []).map(rv => {
        const tag = rv.source_kind === 'bot_review' ? `Bot自检返修(${rv.actor_id || 'bot'})` : '用户否决';
        return `[${tag} ${rv.artifact_version || ''}] ${rv.rejection_reason || ''}`;
      }),
      ...(wc.bot_rework_notes || []).map(rn => `[Bot自检返修(${rn.actor_id || 'bot'}) ${rn.artifact_version || ''}] ${rn.reason || ''}`),
      ...(wc.user_feedback || []).map(f => `[${f.source_kind === 'bot_review' ? 'bot_review' : f.aspect}/${f.polarity}] ${f.summary || ''}`),
    ].filter(Boolean);
    return {
      dedupKey: `work_case:${wc.id}:${wc.goal_revision || 1}`,
      kind: 'work_case',
      id: wc.id,
      ref,
      read_args: { ref },
      revision: wc.goal_revision || wc.revision || 1,
      title: wc.title || wc.id,
      snippet: snippetParts.join(' | '),
      origin: {
        ...(roomOriginOf(store, wc.room_id) || {}),
        ...(wc.task_id ? { task_id: wc.task_id } : {}),
      },
      applies_to: wc.verified_scope ? { verified_scope: wc.verified_scope } : null,
      terminal_status: wc.terminal_status || null,
      usability_status: wc.usability_status || null,
      ...(hasRejections ? { rejected_version_count: wc.rejected_versions.length } : {}),
      use: 'reference',
      baseScore: hasRejections ? 1.35 : 1.15,
    };
  }

  if (kind === openQuestionRecords) {
    const q = store.get(openQuestionRecords, id);
    if (!q || q.status === 'abandoned') return null;
    if (!scopeMatchesRoom(scope, q.room_id)) return null;
    const ref = { kind: 'open_question', id: q.id };
    const resolved = visibility.resolveRead(ref, context);
    if (resolved.access === 'unavailable') return null;
    return {
      dedupKey: `open_question:${q.id}:${q.evidence_version || 1}`,
      kind: 'open_question',
      id: q.id,
      ref,
      read_args: { ref },
      revision: q.evidence_version || 1,
      title: q.decision_impact || q.id,
      snippet: redactText(q.unresolved_reason || ''),
      origin: roomOriginOf(store, q.room_id),
      status: q.status,
      use: 'reference',
      baseScore: 0.95,
    };
  }

  if (kind === 'messages') {
    const msg = store.get('messages', id);
    if (!msg) return null;
    if (!scopeMatchesRoom(scope, msg.roomId)) return null;
    const ref = { kind: 'event', id: msg.id };
    const resolved = visibility.resolveRead(ref, context);
    if (resolved.access === 'unavailable') return null;
    const body = redactText(msg.content || msg.details || '');
    return {
      dedupKey: `event:${msg.id}`,
      kind: 'event',
      id: msg.id,
      ref,
      read_args: { ref },
      revision: msg.sequence ?? 1,
      title: msg.senderName ? `${msg.senderName} 的消息` : (msg.senderId === 'user' ? '用户消息' : '群消息'),
      snippet: body,
      origin: {
        ...(roomOriginOf(store, msg.roomId) || {}),
        ...(msg.taskId ? { task_id: msg.taskId } : {}),
      },
      time: msg.createdAt || null,
      use: 'reference',
      baseScore: msg.senderId === 'user' ? 1.15 : 0.95,
    };
  }

  if (kind === 'platform-files') {
    const file = platform.files?.get?.(id);
    if (!file) return null;
    const fileRoomId = file.space?.kind === 'room' ? file.space.id : null;
    if (!scopeMatchesRoom(scope, fileRoomId)) return null;
    const ref = { kind: 'file', id: file.id };
    const resolved = visibility.resolveRead(ref, context);
    if (resolved.access === 'unavailable') return null;
    return {
      dedupKey: `file:${file.id}:${file.revision || 1}`,
      kind: 'file',
      id: file.id,
      ref,
      read_args: { ref },
      revision: file.revision || 1,
      title: file.path || file.id,
      snippet: `文件 ${file.path}（${file.size ?? 0} bytes，rev ${file.revision || 1}）`,
      origin: roomOriginOf(store, fileRoomId),
      use: 'reference',
      baseScore: 1.05,
    };
  }

  if (kind === 'platform-events') {
    const ev = store.get('platform-events', id);
    if (!ev || ev.result_access === 'revoked') return null;
    const evRoomId = ev.roomId || ev.origin_room?.id || (ev.space?.kind === 'room' ? ev.space.id : null);
    if (!scopeMatchesRoom(scope, evRoomId)) return null;
    const ref = { kind: 'event', id: ev.id };
    const resolved = visibility.resolveRead(ref, context);
    if (resolved.access === 'unavailable') return null;
    const text = redactText(ev.result?.summary || (typeof ev.result?.output === 'string' ? ev.result.output : ev.result?.output?.text || ev.text || ''));
    return {
      dedupKey: `event:${ev.id}`,
      kind: 'event',
      id: ev.id,
      ref,
      read_args: { ref },
      revision: 1,
      title: `${ev.type || 'event'} (${ev.status || 'recorded'})`,
      snippet: text,
      origin: roomOriginOf(store, evRoomId),
      time: ev.time || null,
      access_tier: resolved.access,
      use: 'reference',
      baseScore: 0.9,
    };
  }

  if (kind === 'visual-shelf') {
    if (scope && scope.kind !== 'room') return null;
    const rawId = String(id);
    const sepIdx = rawId.indexOf('::');
    const assetKey = sepIdx >= 0 ? rawId.slice(0, sepIdx) : rawId;
    const wantedInspectionId = sepIdx >= 0 ? rawId.slice(sepIdx + 2) : null;
    const rec = store.get('visual-shelf', assetKey);
    if (!rec || !Array.isArray(rec.inspections) || !rec.inspections.length) return null;
    const notes = getVisualShelfSummary(store, rec.id, {
      limit: rec.inspections.length,
      canReadRef: ref => visibility.canReadReference(ref, context),
      canReadRoom: rid => visibility.canReadRoomHistory(context.actor, { kind: 'room', id: rid }),
    }).filter(n => !scope || (scope.kind === 'room' && n.origin?.room_id === scope.id));
    if (!notes.length) return null;
    let chosen = null;
    if (wantedInspectionId) {
      chosen = notes.find(n => String(n.inspection_id || '') === wantedInspectionId) || null;
      if (!chosen) return null;
    } else if (queryLower || tokens.length) {
      let bestScore = 0;
      for (const n of notes) {
        const s = textMatchScore(`${n.question || ''} ${n.verdict || ''}`, queryLower, tokens);
        if (s > bestScore) {
          bestScore = s;
          chosen = n;
        }
      }
      if (!chosen) return null;
    } else {
      chosen = notes.at(-1);
    }
    const primary = rec.ref || chosen.target_refs?.[0] || null;
    if (!primary || !visibility.canReadReference(primary, context)) return null;
    const readArgs = primary.kind === 'workspace_file'
      ? { ref: { kind: 'workspace', id: primary.workspace_id }, path: primary.path }
      : { ref: primary };
    return {
      dedupKey: `visual:${rec.id}:${chosen.inspection_id}`,
      kind: 'visual_note',
      id: chosen.inspection_id || rec.id,
      ref: primary,
      read_args: readArgs,
      revision: 1,
      title: chosen.question || '审图结论',
      snippet: redactText(chosen.verdict || ''),
      origin: chosen.origin || null,
      ...(chosen.target_refs ? { target_refs: chosen.target_refs } : {}),
      use: 'reference',
      baseScore: 1.0,
    };
  }

  return null;
}

export async function unifiedBusinessSearch(platform, { query, scope = null, cursor = null, context, pageLimit = 20 }) {
  const { actor } = context;
  const cleanQuery = String(query || '').trim();
  const queryLower = cleanQuery.toLowerCase();
  const tokens = tokenizeQuery(cleanQuery);
  const hash = queryHash(cleanQuery, scope);
  const actorId = actor?.id || 'user';
  const parsedOffset = cursor ? parseUnifiedCursor(cursor, hash, actorId) : 0;
  if (cursor && parsedOffset === null) {
    return {
      items: [],
      next_cursor: null,
      relocate_required: true,
      note: '查询游标已失效或与当前查询/身份不匹配，请省略 cursor 重新检索。',
    };
  }

  const currentRoomId = context.session?.origin_room?.kind === 'room'
    ? context.session.origin_room.id
    : (context.conversation?.space?.kind === 'room' ? context.conversation.space.id : null);

  const candidates = new Map();
  const addCandidate = (item, score) => {
    if (!item || !item.dedupKey) return;
    const sameRoomBoost = currentRoomId && item.origin?.room_id === currentRoomId ? 0.25 : 0;
    const totalScore = Number((score + sameRoomBoost).toFixed(4));
    const prev = candidates.get(item.dedupKey);
    if (!prev || totalScore > prev._score) {
      candidates.set(item.dedupKey, { ...item, _score: totalScore });
    }
  };

  // 1. Batched SQLite FTS scan (pushes room_id into SQL when scoped to a room so other rooms never crowd it out)
  const ftsAvailable = Boolean(platform.cognitionStore?.ftsAvailable);
  let ftsDegraded = false;
  let ftsTruncated = false;
  const allowRoomFts = !scope || scope.kind === 'room';
  if (allowRoomFts && ftsAvailable && platform.cognitionStore?.searchFtsBatch) {
    const batchSize = 100;
    const maxBatches = 25;
    const sqlRoomId = scope?.kind === 'room' ? scope.id : null;
    for (let batchIdx = 0; batchIdx < maxBatches; batchIdx++) {
      const hits = platform.cognitionStore.searchFtsBatch(cleanQuery, {
        offset: batchIdx * batchSize,
        limit: batchSize,
        kinds: UNIFIED_FTS_KINDS,
        roomId: sqlRoomId,
      });
      if (platform.cognitionStore.lastFtsError) {
        ftsDegraded = true;
        break;
      }
      if (!hits.length) break;
      for (let i = 0; i < hits.length; i++) {
        const hit = hits[i];
        const built = buildFtsCandidate(platform, hit, context, scope, queryLower, tokens);
        if (!built) continue;
        const rankDecay = Math.max(0.2, 1.2 - (batchIdx * batchSize + i) * 0.004);
        const exactBonus = textMatchScore(`${built.title} ${built.snippet}`, queryLower, tokens);
        addCandidate(built, built.baseScore + rankDecay + exactBonus * 0.5);
      }
      if (hits.length < batchSize) break;
      if (batchIdx === maxBatches - 1) ftsTruncated = true;
    }
  }

  // 2. Direct live scan of platform-managed knowledge docs (always fresh, no waiting for index rebuild)
  if (!scope || scope.kind === 'knowledge') {
    try {
      const docs = platform.knowledge?.list?.({ includeSnippet: true }) || [];
      for (const doc of docs) {
        const hay = `${doc.id || ''} ${doc.path || ''} ${doc.title || ''} ${doc.summary || ''} ${doc._text || ''}`;
        const mScore = textMatchScore(hay, queryLower, tokens);
        if (mScore <= 0) continue;
        const ref = { kind: 'knowledge', id: doc.path || doc.id };
        if (platform.visibility.resolveRead(ref, context).access === 'unavailable') continue;
        addCandidate({
          dedupKey: `knowledge:${doc.path || doc.id}`,
          kind: 'knowledge',
          id: doc.path || doc.id,
          ref,
          read_args: { ref: { kind: 'knowledge', id: 'shared' }, path: doc.path || doc.id },
          revision: 1,
          title: doc.title || doc.path || doc.id,
          snippet: redactText(doc.summary || ''),
          origin: { source: 'shared_knowledge' },
          use: 'reference',
        }, 1.2 + mScore);
      }
    } catch {}
  }

  // 3. Direct live scan of readable ordinary rooms' playbooks (always fresh, including archived ordinary groups!)
  try {
    const rooms = platform.store.list('rooms') || [];
    for (const r of rooms) {
      if (!r?.id) continue;
      if (!scopeMatchesRoom(scope, r.id)) continue;
      if (!platform.visibility.canReadRoomHistory(actor, { kind: 'room', id: r.id })) continue;
      const snap = readRoomMemory(platform.dataRoot, r.id);
      if (!snap?.content) continue;
      const hay = `${r.name || ''} ${snap.content}`;
      const mScore = textMatchScore(hay, queryLower, tokens);
      if (mScore <= 0) continue;
      const ref = { kind: 'room', id: r.id };
      // Extract matching line preview without truncating authoritative content (full file readable via read_args)
      const matchedLine = snap.content.split(/\r?\n/).find(line =>
        tokens.some(t => line.toLowerCase().includes(t)),
      ) || '';
      addCandidate({
        dedupKey: `playbook:${r.id}:${snap.updated_at || ''}`,
        kind: 'room_playbook',
        id: r.id,
        ref,
        read_args: { ref, path: 'playbook.md' },
        revision: snap.entry_count || 1,
        title: `${r.name || r.id.slice(0, 8)} · 项目活规矩板`,
        snippet: redactText(matchedLine.trim()),
        origin: { room_id: r.id, room_name: r.name || '', archived: Boolean(r.archivedAt) },
        use: 'reference',
      }, 1.25 + mScore);
    }
  } catch {}

  // 4. Exact / short-token direct fallback for claims, work cases, files, and recent messages (handles error codes / paths that FTS tokenizers split)
  if (allowRoomFts) {
    try {
      for (const wc of (platform.store.list(workCaseRecords) || [])) {
        if (!wc || wc.deleted) continue;
        if (!scopeMatchesRoom(scope, wc.room_id)) continue;
        const hay = `${wc.title || ''} ${wc.original_request_snapshot?.text || ''} ${(wc.rejected_versions || []).map(r => r.rejection_reason).join(' ')} ${(wc.capability_tags || []).join(' ')}`;
        const mScore = textMatchScore(hay, queryLower, tokens);
        if (mScore <= 0) continue;
        const built = buildFtsCandidate(platform, { record_kind: workCaseRecords, record_id: wc.id }, context, scope, queryLower, tokens);
        if (built) addCandidate(built, built.baseScore + mScore);
      }
      for (const c of (platform.store.list(claimRecords) || [])) {
        if (!c || c.status !== 'active') continue;
        const srcRoom = c.source_room_id || (c.scope?.kind === 'room' ? c.scope.id : null);
        if (!scopeMatchesRoom(scope, srcRoom)) continue;
        const hay = `${c.subject || ''} ${c.proposition || ''} ${(c.capability_tags || []).join(' ')}`;
        const mScore = textMatchScore(hay, queryLower, tokens);
        if (mScore <= 0) continue;
        const built = buildFtsCandidate(platform, { record_kind: claimRecords, record_id: c.id }, context, scope, queryLower, tokens);
        if (built) addCandidate(built, built.baseScore + mScore);
      }
      for (const file of (platform.files?.list?.(context, scope?.kind === 'room' ? scope : null) || [])) {
        const hay = `${file.path || ''} ${file.name || ''}`;
        const mScore = textMatchScore(hay, queryLower, tokens);
        if (mScore <= 0) continue;
        const built = buildFtsCandidate(platform, { record_kind: 'platform-files', record_id: file.id }, context, scope, queryLower, tokens);
        if (built) addCandidate(built, built.baseScore + mScore);
      }
    } catch {}
  }

  // 5. Authorized workspace metadata matches (external repos are NOT copied into SQLite — list them in coverage!)
  const unindexedExternalWorkspaces = [];
  if (!scope || scope.kind === 'workspace' || scope.kind === 'room') {
    try {
      const roomWsIds = (() => {
        if (scope?.kind !== 'room') return null;
        const roomRec = platform.store.get('rooms', scope.id);
        if (!roomRec || !platform.projects?.roomWorkspaces) return new Set();
        const { roomWorkspace, attachedWorkspaces = [] } = platform.projects.roomWorkspaces(roomRec) || {};
        return new Set([roomWorkspace?.id, ...attachedWorkspaces.map(w => w?.id)].filter(Boolean));
      })();
      const wsList = platform.projects?.records?.() || [];
      for (const ws of wsList) {
        if (scope?.kind === 'workspace' && scope.id && ws.id !== scope.id) continue;
        if (roomWsIds && !roomWsIds.has(ws.id)) continue;
        if (!platform.projects.available(ws.id, actor, context)) continue;
        unindexedExternalWorkspaces.push({
          ref: { kind: 'workspace', id: ws.id },
          name: ws.name || ws.id,
          path: ws.path,
        });
        const hay = `${ws.id || ''} ${ws.name || ''} ${ws.path || ''}`;
        const mScore = textMatchScore(hay, queryLower, tokens);
        if (mScore > 0) {
          addCandidate({
            dedupKey: `workspace:${ws.id}`,
            kind: 'workspace',
            id: ws.id,
            ref: { kind: 'workspace', id: ws.id },
            read_args: { ref: { kind: 'workspace', id: ws.id }, directory: '.' },
            revision: ws.revision || 1,
            title: ws.name || ws.path || ws.id,
            snippet: `工作区目录：${ws.path}`,
            origin: { source: 'workspace' },
            use: 'reference',
          }, 0.95 + mScore);
        }
      }
    } catch {}
  }

  const ranked = [...candidates.values()]
    .sort((a, b) => (b._score - a._score) || String(a.dedupKey).localeCompare(String(b.dedupKey)));

  const pageItems = ranked.slice(parsedOffset, parsedOffset + pageLimit).map(({ dedupKey: _dk, baseScore: _bs, _score, ...item }) => item);
  const nextOffset = parsedOffset + pageItems.length;
  const hasMore = nextOffset < ranked.length;

  const incomplete = allowRoomFts && (!ftsAvailable || ftsDegraded || ftsTruncated);
  const coverageStatus = pageItems.length > 0
    ? (incomplete ? 'partial' : 'matched')
    : (allowRoomFts && (!ftsAvailable || ftsDegraded) ? 'degraded' : (ftsTruncated ? 'partial' : 'no_matches'));
  const coverageNote = incomplete
    ? (pageItems.length > 0
        ? '当前全文索引不可用、降级或已触达单次扫描上限，已返回部分实时核验命中（附 origin/revision/read_args，use:"reference"），其余记录可缩小 scope 或直接按原件查证。'
        : '当前全文索引不可用、降级或已触达扫描上限，未能完成全库检索，请勿将“未命中”表述为“从未发生”；可缩小 scope 或直接查证工作区与原件。')
    : (pageItems.length === 0
        ? '已覆盖当前范围内可读业务记录、知识库与群活规矩板，未找到直接命中；外部代码工作区正文未复制进 SQLite，可按 unindexed_external_workspaces 直接在真实工作区查证，请勿将“未命中”表述为“从未发生”。'
        : '所有命中项均已按当前权限实时核验并标明 origin/revision/read_args（use:"reference"），非当前群生效指令或行动授权。');

  return {
    items: pageItems,
    total_readable: ranked.length,
    next_cursor: hasMore ? encodeUnifiedCursor(nextOffset, hash, actorId) : null,
    coverage: {
      status: coverageStatus,
      fts_available: ftsAvailable,
      ...(ftsDegraded ? { fts_degraded: true } : {}),
      ...(ftsTruncated ? { scan_truncated: true } : {}),
      indexed_sources: ftsAvailable && allowRoomFts ? UNIFIED_FTS_KINDS : [],
      direct_sources: ['knowledge', 'room_playbooks', 'work_cases', 'claims', 'platform_files'],
      unindexed_external_workspaces: unindexedExternalWorkspaces.slice(0, 12),
      note: coverageNote,
    },
  };
}

/**
 * Exact stable-ref back-link lookup: given exact resource refs (workspace_file, file, workspace, service/artifact),
 * surface authorized related work cases, counterexamples, and visual notes without fuzzy name merging.
 */
export function findResourceBacklinks(platform, resourceRefs = [], context) {
  if (!Array.isArray(resourceRefs) || !resourceRefs.length || !platform?.store || !platform?.visibility) return [];
  const exactKeys = new Set();
  for (const ref of resourceRefs) {
    if (!ref || typeof ref !== 'object') continue;
    if (ref.kind === 'workspace_file' && ref.workspace_id && ref.path) {
      exactKeys.add(`workspace_file:${ref.workspace_id}:${String(ref.path).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()}`);
    } else if (ref.kind && ref.id) {
      exactKeys.add(`${ref.kind}:${ref.id}`);
    }
  }
  if (!exactKeys.size) return [];

  const matches = [];
  const seen = new Set();
  const push = item => {
    if (!item || seen.has(item.key)) return;
    seen.add(item.key);
    const { key: _k, ...pub } = item;
    matches.push(pub);
  };

  for (const wc of (platform.store.list(workCaseRecords) || [])) {
    if (!wc || wc.deleted) continue;
    const refsInCase = new Set();
    for (const t of (wc.turns || [])) {
      for (const art of (t.artifacts || [])) {
        if (art && typeof art === 'object') {
          if (art.kind === 'workspace_file' && art.workspace_id && art.path) {
            refsInCase.add(`workspace_file:${art.workspace_id}:${String(art.path).replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()}`);
          } else if (art.id) {
            refsInCase.add(`${art.kind || 'file'}:${art.id}`);
          }
        }
      }
    }
    const overlap = [...exactKeys].some(k => refsInCase.has(k));
    if (!overlap) continue;
    const ref = { kind: 'work_case', id: wc.id };
    if (platform.visibility.resolveRead(ref, context).access === 'unavailable') continue;
    push({
      key: `work_case:${wc.id}`,
      kind: 'work_case',
      id: wc.id,
      ref,
      read_args: { ref },
      revision: wc.goal_revision || 1,
      title: wc.title || wc.id,
      origin: { ...(roomOriginOf(platform.store, wc.room_id) || {}), ...(wc.task_id ? { task_id: wc.task_id } : {}) },
      ...(wc.rejected_versions?.length ? { rejected_version_count: wc.rejected_versions.length } : {}),
      use: 'reference',
    });
  }

  const refKeyOf = r => (r?.kind === 'workspace_file'
    ? `workspace_file:${r.workspace_id}:${String(r.path || '').replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase()}`
    : (r?.kind && r?.id ? `${r.kind}:${r.id}` : ''));

  for (const rec of (platform.store.list('visual-shelf') || [])) {
    if (!rec || !Array.isArray(rec.inspections) || !rec.inspections.length) continue;
    const primaryKey = rec.ref ? refKeyOf(rec.ref) : '';
    const notes = getVisualShelfSummary(platform.store, rec.id, {
      limit: rec.inspections.length,
      canReadRef: ref => platform.visibility.canReadReference(ref, context),
      canReadRoom: rid => (platform.visibility.canReadRoomHistory
        ? platform.visibility.canReadRoomHistory(context.actor, { kind: 'room', id: rid })
        : false),
    });
    if (!notes.length) continue;
    // Match strictly per-inspection: only emit inspections that actually referenced one of exactKeys!
    const matchedNotes = notes.filter(note => {
      const insRefs = Array.isArray(note.target_refs) && note.target_refs.length
        ? note.target_refs.map(refKeyOf)
        : (primaryKey ? [primaryKey] : []);
      return insRefs.some(k => exactKeys.has(k));
    });
    if (!matchedNotes.length) continue;
    const latest = matchedNotes.at(-1);
    const primary = rec.ref || latest.target_refs?.[0];
    if (!primary || !platform.visibility.canReadReference(primary, context)) continue;
    push({
      key: `visual:${rec.id}:${latest.inspection_id}`,
      kind: 'visual_note',
      id: latest.inspection_id || rec.id,
      ref: primary,
      ...(Array.isArray(latest.target_refs) && latest.target_refs.length ? { target_refs: latest.target_refs } : {}),
      read_args: primary.kind === 'workspace_file'
        ? { ref: { kind: 'workspace', id: primary.workspace_id }, path: primary.path }
        : { ref: primary },
      revision: 1,
      title: latest.question || '审图结论',
      snippet: redactText(latest.verdict || ''),
      origin: latest.origin || null,
      use: 'reference',
    });
  }

  return matches.slice(0, 12);
}
