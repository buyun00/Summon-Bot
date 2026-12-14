import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { keyOf, reject } from './contract.mjs';

export const claimRecords = 'cognition-claims';
export const workCaseRecords = 'work-cases';
export const openQuestionRecords = 'open-questions';
export const decisionRecords = 'cognition-decisions';
export const mandateRecords = 'platform-mandates';
export const deliveryResultRecords = 'delivery-results';
export const subscriptionRecords = 'external-subscriptions';
export const gateVerificationCacheRecords = 'gate-release-cache';

export const CLAIM_TYPES = Object.freeze(['instruction', 'fact', 'preference', 'hypothesis', 'counterexample']);
export const CLAIM_STATUSES = Object.freeze(['active', 'superseded', 'revoked', 'expired']);
export const MANDATE_STATUSES = Object.freeze(['draft', 'active', 'paused', 'revoked', 'expired']);
export const INDEPENDENT_EVIDENCE_KINDS = Object.freeze([
  'user_message',
  'user_action',
  'external_event',
  'tool_result',
  'test_result',
  'engine_receipt',
]);

const SECRET_RE = [
  /\b(?:Bearer|Basic)\s+[^\s,"'\\}]{8,}/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b(?:sk-|xai-|ghp_|gho_|AIza|AKIA|xox[baprs]-)[A-Za-z0-9_-]{12,}\b/g,
  /-----BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY-----/gi,
  /(["']?(?:access_token|refresh_token|api_key|apiKey|password|passwd|secret|cookie|private_key|authorization)["']?\s*[:=]\s*["']?)[^\s,"'\\}]{6,}/gi,
];

export function redactText(raw, maxLen = 1200) {
  if (typeof raw !== 'string') return '';
  let text = raw.replace(/\r\n/g, '\n').trim();
  for (const re of SECRET_RE) {
    text = text.replace(re, '$1[redacted]');
  }
  return text.slice(0, maxLen);
}

export function cleanShort(raw, maxLen = 240) {
  return redactText(raw, maxLen).replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

/** Generate space-separated CJK bigrams + latin tokens so SQLite FTS5 unicode61 matches Chinese and English queries cleanly. */
export function buildFtsTokens(text) {
  const clean = redactText(String(text || ''), 8000).toLowerCase();
  if (!clean) return '';
  const parts = [clean];
  const cjkRuns = clean.match(/[\u4e00-\u9fff]{2,}/g) || [];
  const bigrams = new Set();
  for (const run of cjkRuns) {
    for (let i = 0; i < run.length - 1; i++) {
      bigrams.add(run.slice(i, i + 2));
    }
  }
  if (bigrams.size) parts.push([...bigrams].join(' '));
  return parts.join(' ').slice(0, 16000);
}

export function normalizeIndependentEvidence(rawList, fallbackIso = new Date().toISOString()) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const kind = String(item.source_kind || item.kind || '').trim();
    const id = cleanShort(String(item.source_id || item.id || ''), 200);
    if (!kind || !id) continue;
    const independent = INDEPENDENT_EVIDENCE_KINDS.includes(kind) && item.derived !== true;
    const dedupKey = `${kind}:${id}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    const observedAt = typeof item.observed_at === 'string' && Number.isFinite(Date.parse(item.observed_at))
      ? item.observed_at
      : (typeof item.at === 'string' && Number.isFinite(Date.parse(item.at)) ? item.at : fallbackIso);
    const learnedAt = typeof item.learned_at === 'string' && Number.isFinite(Date.parse(item.learned_at))
      ? item.learned_at
      : fallbackIso;
    out.push({
      source_kind: kind,
      source_id: id,
      independent,
      ...(item.room_id ? { room_id: String(item.room_id) } : {}),
      ...(item.weight !== undefined && Number.isFinite(Number(item.weight)) ? { weight: Math.max(0.05, Math.min(5, Number(item.weight))) } : {}),
      ...(item.excerpt ? { excerpt: cleanShort(item.excerpt, 240) } : {}),
      observed_at: observedAt,
      learned_at: learnedAt,
    });
  }
  return out.slice(-40);
}

function mergeEvidenceLists(existing = [], incoming = []) {
  const byKey = new Map();
  for (const item of existing) {
    if (item?.source_kind && item?.source_id) {
      byKey.set(`${item.source_kind}:${item.source_id}`, item);
    }
  }
  let addedIndependent = 0;
  for (const item of incoming) {
    const k = `${item.source_kind}:${item.source_id}`;
    if (!byKey.has(k)) {
      byKey.set(k, item);
      if (item.independent) addedIndependent++;
    }
  }
  return { merged: [...byKey.values()].slice(-40), addedIndependent };
}

export function decayWeight(evidenceIso, nowMs = Date.now(), halfLifeHours = 168) {
  const ts = Date.parse(evidenceIso || 0);
  if (!Number.isFinite(ts) || ts <= 0) return 1;
  const elapsedHours = Math.max(0, (nowMs - ts) / 3_600_000);
  const hl = Number.isFinite(halfLifeHours) && halfLifeHours > 0 ? halfLifeHours : 168;
  return Math.pow(0.5, elapsedHours / hl);
}

export function computeBayesianPreference(positive = [], negative = [], { p0 = 0.5, kappa = 2, halfLifeHours = 336, nowMs = Date.now() } = {}) {
  const posInd = positive.filter(e => e?.independent !== false);
  const negInd = negative.filter(e => e?.independent !== false);
  let sumW = 0;
  let sumWY = 0;
  for (const e of posInd) {
    const w = (Number.isFinite(e.weight) ? e.weight : 1) * decayWeight(e.observed_at || e.learned_at, nowMs, halfLifeHours);
    sumW += w;
    sumWY += w;
  }
  for (const e of negInd) {
    const w = (Number.isFinite(e.weight) ? e.weight : 1) * decayWeight(e.observed_at || e.learned_at, nowMs, halfLifeHours);
    sumW += w;
  }
  const sampleCount = posInd.length + negInd.length;
  const complaintOnlyBias = posInd.length === 0 && negInd.length > 0;
  if (sampleCount === 0 || complaintOnlyBias) {
    return {
      estimate: null,
      unknown: true,
      sample_count: sampleCount,
      positive_count: posInd.length,
      negative_count: negInd.length,
      effective_weight: Number(sumW.toFixed(4)),
      sample_bias: complaintOnlyBias ? 'complaints_only' : 'insufficient_evidence',
    };
  }
  const pHat = (kappa * p0 + sumWY) / (kappa + sumW);
  return {
    estimate: Number(pHat.toFixed(4)),
    unknown: false,
    sample_count: sampleCount,
    positive_count: posInd.length,
    negative_count: negInd.length,
    effective_weight: Number(sumW.toFixed(4)),
    sample_bias: null,
  };
}

export class CognitionStore {
  constructor({ store, emit = () => {} }) {
    this.store = store;
    this.emit = emit;
    this.ftsAvailable = false;
    this._initSchema();
  }

  _initSchema() {
    this.store.db.exec(`
      CREATE INDEX IF NOT EXISTS cognition_claims_scope ON records (json_extract(data,'$.scope_key'), json_extract(data,'$.status')) WHERE kind='${claimRecords}';
      CREATE INDEX IF NOT EXISTS cognition_claims_subject ON records (json_extract(data,'$.subject')) WHERE kind='${claimRecords}';
      CREATE INDEX IF NOT EXISTS work_cases_goal ON records (json_extract(data,'$.goal_id')) WHERE kind='${workCaseRecords}';
      CREATE INDEX IF NOT EXISTS work_cases_room ON records (json_extract(data,'$.room_id'), created_at) WHERE kind='${workCaseRecords}';
      CREATE INDEX IF NOT EXISTS open_questions_status ON records (json_extract(data,'$.status')) WHERE kind='${openQuestionRecords}';
      CREATE INDEX IF NOT EXISTS cognition_decisions_target ON records (json_extract(data,'$.goal_id'), created_at) WHERE kind='${decisionRecords}';
      CREATE INDEX IF NOT EXISTS platform_mandates_status ON records (json_extract(data,'$.status')) WHERE kind='${mandateRecords}';
      CREATE INDEX IF NOT EXISTS delivery_results_room ON records (json_extract(data,'$.room_id'), json_extract(data,'$.result_id')) WHERE kind='${deliveryResultRecords}';
      CREATE INDEX IF NOT EXISTS external_subs_due ON records (json_extract(data,'$.enabled'), json_extract(data,'$.next_check_at')) WHERE kind='${subscriptionRecords}';
    `);
    try {
      this.store.db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS cognition_fts USING fts5(
          record_id UNINDEXED,
          record_kind UNINDEXED,
          room_id UNINDEXED,
          visibility UNINDEXED,
          learned_at UNINDEXED,
          tags,
          body,
          tokenize='unicode61'
        );
      `);
      this.ftsAvailable = true;
      this._ftsDelete = this.store.db.prepare('DELETE FROM cognition_fts WHERE record_id=? AND record_kind=?');
      this._ftsInsert = this.store.db.prepare(
        'INSERT INTO cognition_fts(record_id, record_kind, room_id, visibility, learned_at, tags, body) VALUES (?,?,?,?,?,?,?)'
      );
      this._ftsQuery = this.store.db.prepare(
        'SELECT record_id, record_kind, room_id, visibility, learned_at, bm25(cognition_fts) AS rank FROM cognition_fts WHERE cognition_fts MATCH ? ORDER BY rank LIMIT ?'
      );
    } catch {
      this.ftsAvailable = false;
    }
  }

  _upsertFts({ record_id, record_kind, room_id = '', visibility = 'domain_private', learned_at = '', tags = [], body = '' }) {
    if (!this.ftsAvailable || !record_id || !record_kind) return;
    try {
      this._ftsDelete.run(String(record_id), String(record_kind));
      const cleanTags = Array.isArray(tags) ? tags.map(t => cleanShort(String(t), 64)).filter(Boolean).join(' ') : cleanShort(String(tags || ''), 240);
      const tokenBody = buildFtsTokens(body);
      const tokenTags = buildFtsTokens(cleanTags);
      if (!tokenBody && !tokenTags) return;
      this._ftsInsert.run(
        String(record_id),
        String(record_kind),
        room_id ? String(room_id) : '',
        visibility || 'domain_private',
        learned_at || '',
        tokenTags,
        tokenBody,
      );
    } catch {}
  }

  _removeFts(recordId, recordKind) {
    if (!this.ftsAvailable || !recordId || !recordKind) return;
    try {
      this._ftsDelete.run(String(recordId), String(recordKind));
    } catch {}
  }

  searchFts(query, { limit = 24 } = {}) {
    if (!this.ftsAvailable) return [];
    const tokens = buildFtsTokens(query)
      .split(/\s+/)
      .map(t => t.replace(/["'*():^]/g, '').trim())
      .filter(t => t.length >= 2)
      .slice(0, 12);
    if (!tokens.length) return [];
    const matchExpr = tokens.map(t => `"${t}"`).join(' OR ');
    try {
      return this._ftsQuery.all(matchExpr, Math.max(1, Math.min(100, limit)));
    } catch {
      return [];
    }
  }

  rebuildFtsIndex() {
    if (!this.ftsAvailable) return 0;
    let count = 0;
    this.store.transaction(() => {
      this.store.db.exec('DELETE FROM cognition_fts');
      for (const claim of this.store.list(claimRecords)) {
        if (claim.status !== 'active') continue;
        this._indexClaim(claim);
        count++;
      }
      for (const wc of this.store.list(workCaseRecords)) {
        this._indexWorkCase(wc);
        count++;
      }
      for (const q of this.store.list(openQuestionRecords)) {
        if (q.status === 'abandoned') continue;
        this._indexOpenQuestion(q);
        count++;
      }
    });
    return count;
  }

  _indexClaim(claim) {
    if (!claim || claim.status !== 'active') {
      if (claim?.id) this._removeFts(claim.id, claimRecords);
      return;
    }
    this._upsertFts({
      record_id: claim.id,
      record_kind: claimRecords,
      room_id: claim.source_room_id || (claim.scope?.kind === 'room' ? claim.scope.id : ''),
      visibility: claim.visibility || 'domain_private',
      learned_at: claim.learned_at || claim.created_at || '',
      tags: [...(claim.capability_tags || []), claim.claim_type, claim.subject].filter(Boolean),
      body: `${claim.subject || ''} ${claim.proposition || ''} ${claim.scope_label || ''}`,
    });
  }

  _indexWorkCase(wc) {
    if (!wc || wc.deleted) {
      if (wc?.id) this._removeFts(wc.id, workCaseRecords);
      return;
    }
    const reqText = wc.original_request_snapshot?.text || '';
    const constraintText = (wc.active_constraints || []).map(c => c.text || c).join(' ');
    const feedbackText = (wc.user_feedback || []).map(f => f.summary || '').join(' ');
    this._upsertFts({
      record_id: wc.id,
      record_kind: workCaseRecords,
      room_id: wc.room_id || '',
      visibility: wc.visibility || 'domain_private',
      learned_at: wc.archived_at || wc.updated_at || wc.created_at || '',
      tags: [...(wc.capability_tags || []), wc.terminal_status || '', wc.usability_status || ''].filter(Boolean),
      body: `${wc.title || ''} ${wc.done_criteria || ''} ${reqText} ${constraintText} ${feedbackText}`,
    });
  }

  _indexOpenQuestion(q) {
    if (!q || q.status === 'abandoned') {
      if (q?.id) this._removeFts(q.id, openQuestionRecords);
      return;
    }
    this._upsertFts({
      record_id: q.id,
      record_kind: openQuestionRecords,
      room_id: q.room_id || '',
      visibility: q.visibility || 'domain_private',
      learned_at: q.created_at || '',
      tags: [...(q.capability_tags || []), q.status || ''].filter(Boolean),
      body: `${q.decision_impact || ''} ${q.unresolved_reason || ''}`,
    });
  }

  // ==================== 1. Work Cases (Sync Idempotent Archival) ====================

  workCaseIdForGoal(goalId) {
    return `wc_${String(goalId)}`;
  }

  getWorkCase(goalOrCaseId) {
    if (!goalOrCaseId) return null;
    const direct = this.store.get(workCaseRecords, goalOrCaseId);
    if (direct) return direct;
    return this.store.get(workCaseRecords, this.workCaseIdForGoal(goalOrCaseId)) || null;
  }

  listWorkCases({ room_id = null, limit = 100 } = {}) {
    const all = this.store.list(workCaseRecords);
    return all
      .filter(wc => !wc.deleted && (!room_id || wc.room_id === room_id))
      .sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')))
      .slice(0, limit);
  }

  /**
   * Synchronous idempotent archival called BEFORE task cleanup, completion, cancellation, or removal.
   * Never throws into caller stop/cancel paths; saves a retryable skeleton if enrichment fails.
   */
  archiveWorkCase(task, {
    reason = 'snapshot',
    terminalStatus = null,
    originMessage = null,
    sessions = null,
    usabilityStatus = null,
    verifiedScope = null,
    capabilityTags = null,
    nowIso = new Date().toISOString(),
  } = {}) {
    if (!task?.id) return null;
    const id = this.workCaseIdForGoal(task.id);
    try {
      const saved = this.store.transaction(() => {
        const existing = this.store.get(workCaseRecords, id);
        const origSnap = existing?.original_request_snapshot || (originMessage ? {
          message_id: originMessage.id,
          sender_id: originMessage.senderId || 'user',
          text: redactText(originMessage.content || '', 2000),
          attachments: Array.isArray(originMessage.attachments)
            ? originMessage.attachments.map(a => ({ id: a.id, name: a.name, mimeType: a.mimeType })).slice(0, 32)
            : [],
          observed_at: originMessage.createdAt || task.created_at || nowIso,
          learned_at: task.created_at || nowIso,
        } : (task.original_request_snapshot || null));

        const mergedSessionIds = [...new Set([
          ...(existing?.session_ids || []),
          ...(Array.isArray(task.session_ids) ? task.session_ids : []),
        ])];

        // An explicit empty list retracts the previous scope. Only omitted fields inherit it.
        const activeConstraints = Array.isArray(task.active_constraints)
          ? task.active_constraints
          : (existing?.active_constraints || []);
        const constraintChanges = Array.isArray(task.constraint_changes) && task.constraint_changes.length
          ? task.constraint_changes
          : (existing?.constraint_changes || []);

        const existingTurns = Array.isArray(existing?.turns) ? [...existing.turns] : [];
        if (Array.isArray(sessions)) {
          for (const sess of sessions) {
            if (!sess?.id) continue;
            const turnKey = `${sess.id}:${sess.latest_call_id || 'initial'}`;
            if (!existingTurns.some(t => t.turn_key === turnKey)) {
              existingTurns.push({
                turn_key: turnKey,
                session_id: sess.id,
                call_id: sess.latest_call_id || null,
                engine: sess.work_engine?.id || sess.engine || 'unknown',
                requested_tier: sess.requested_tier || null,
                resolved_model: sess.effective_model || sess.model?.id || null,
                resolved_effort: sess.effective_effort || sess.model?.thinking_level || null,
                reported_model: sess.reported_model || 'unknown',
                reported_effort: sess.reported_effort || 'unknown',
                status: sess.status || 'unknown',
                first_pass: existingTurns.length === 0,
                artifacts: Array.isArray(sess.artifacts) ? sess.artifacts.slice(0, 20) : [],
                tokens_measured: Number.isSafeInteger(sess.tokens_measured) ? sess.tokens_measured : null,
                tokens_estimated: Number.isSafeInteger(sess.tokens_estimated) ? sess.tokens_estimated : null,
                recorded_at: sess.updated_at || nowIso,
              });
            }
          }
        }

        const resolvedTerminal = terminalStatus
          || (['completed', 'cancelled', 'failed', 'stopped'].includes(task.status) ? task.status : existing?.terminal_status || null);
        const reworkCount = existingTurns.filter(t => t.status === 'failed' || t.is_repair === true).length;
        const firstPassTurn = existingTurns.find(t => t.first_pass) || existingTurns[0] || null;
        const tags = [...new Set([
          ...(existing?.capability_tags || []),
          ...(Array.isArray(capabilityTags) ? capabilityTags : []),
          ...(Array.isArray(task.capability_tags) ? task.capability_tags : []),
        ])].slice(0, 20);

        const rec = this.store.save(workCaseRecords, {
          id,
          goal_id: task.id,
          goal_revision: task.goal_revision ?? existing?.goal_revision ?? 1,
          room_id: task.room_id || existing?.room_id || null,
          visibility: task.visibility || existing?.visibility || 'domain_private',
          source_kind: task.source_kind || existing?.source_kind || 'user',
          mandate_id: task.mandate_id || existing?.mandate_id || null,
          mandate_version: task.mandate_version ?? existing?.mandate_version ?? null,
          origin_message_id: task.origin_message_id || existing?.origin_message_id || null,
          title: cleanShort(task.title || existing?.title || 'Untitled Goal', 140),
          intent: task.intent || existing?.intent || 'execute',
          done_criteria: redactText(task.done_criteria || existing?.done_criteria || '', 600),
          owner_bot_id: task.owner_bot_id || existing?.owner_bot_id || null,
          original_request_snapshot: origSnap,
          active_constraints: activeConstraints,
          constraint_changes: constraintChanges,
          steps_snapshot: Array.isArray(task.steps) ? task.steps.map(s => ({ id: s.id, title: s.title, owner: s.owner, status: s.status })) : (existing?.steps_snapshot || []),
          session_ids: mergedSessionIds,
          turns: existingTurns.slice(-60),
          first_pass_status: existing?.first_pass_status || firstPassTurn?.status || null,
          repair_count: Math.max(existing?.repair_count || 0, reworkCount),
          terminal_status: resolvedTerminal,
          usability_status: usabilityStatus || existing?.usability_status || 'unknown',
          verified_scope: verifiedScope ? cleanShort(verifiedScope, 400) : (existing?.verified_scope || null),
          user_feedback: existing?.user_feedback || [],
          capability_tags: tags,
          archive_reason: reason,
          archive_pending: false,
          archived_at: resolvedTerminal ? (existing?.archived_at || nowIso) : (existing?.archived_at || null),
          revision: (existing?.revision || 0) + 1,
          created_at: existing?.created_at || task.created_at || nowIso,
          updated_at: nowIso,
        });
        this._indexWorkCase(rec);
        return rec;
      });
      this.emit('cognition', { action: 'work_case_archived', id: saved.id, goal_id: task.id });
      return saved;
    } catch (error) {
      // Never block stop/cancel; persist retryable skeleton instead.
      try {
        return this.store.save(workCaseRecords, {
          id,
          goal_id: task.id,
          goal_revision: task.goal_revision ?? 1,
          room_id: task.room_id || null,
          title: cleanShort(task.title || task.id, 140),
          terminal_status: terminalStatus || task.status || 'unknown',
          archive_pending: true,
          archive_error: cleanShort(error?.message || 'archive_failed', 180),
          updated_at: nowIso,
        });
      } catch {
        return null;
      }
    }
  }

  /**
   * Append structured per-turn receipt keyed by session_id + call_id.
   * Late receipts enrich historical work_cases without ever reviving closed tasks.
   */
  recordEngineTurnReceipt(session, callId, facts = {}) {
    if (!session?.id) return null;
    const goalId = session.task_id || `session_${session.id}`;
    const caseId = this.workCaseIdForGoal(goalId);
    const nowIso = new Date().toISOString();
    const turnKey = `${session.id}:${callId || 'turn'}`;

    return this.store.transaction(() => {
      const existing = this.store.get(workCaseRecords, caseId);
      const turns = Array.isArray(existing?.turns) ? [...existing.turns] : [];
      const idx = turns.findIndex(t => t.turn_key === turnKey);
      const reportedModel = typeof facts.reported_model === 'string' && facts.reported_model.trim()
        ? facts.reported_model.trim()
        : (typeof facts.model === 'string' && facts.model.trim() ? facts.model.trim() : 'unknown');
      const reportedEffort = typeof facts.reported_effort === 'string' && facts.reported_effort.trim()
        ? facts.reported_effort.trim()
        : (typeof facts.effort === 'string' && facts.effort.trim() ? facts.effort.trim() : 'unknown');
      const entry = {
        turn_key: turnKey,
        session_id: session.id,
        call_id: callId || null,
        engine: session.work_engine?.id || session.engine || 'unknown',
        goal_revision: session.goal_revision ?? existing?.goal_revision ?? 1,
        requested_tier: session.requested_tier || null,
        resolved_model: session.effective_model || session.model?.id || null,
        resolved_effort: session.effective_effort || session.model?.thinking_level || null,
        reported_model: reportedModel,
        reported_effort: reportedEffort,
        status: facts.status || session.status || 'unknown',
        is_repair: Boolean(facts.is_repair || (idx < 0 && turns.some(t => t.status === 'failed'))),
        first_pass: idx === 0 || (idx < 0 && turns.length === 0),
        artifacts: Array.isArray(facts.artifacts) ? facts.artifacts.slice(0, 20) : (idx >= 0 ? turns[idx].artifacts || [] : []),
        tokens_measured: Number.isSafeInteger(facts.tokens_measured) ? facts.tokens_measured : (idx >= 0 ? turns[idx].tokens_measured ?? null : null),
        tokens_estimated: Number.isSafeInteger(facts.tokens_estimated) ? facts.tokens_estimated : (idx >= 0 ? turns[idx].tokens_estimated ?? null : null),
        cost_scope: facts.tokens_measured != null ? 'measured' : (facts.tokens_estimated != null ? 'estimated' : 'unknown'),
        error: facts.error ? cleanShort(String(facts.error), 220) : null,
        late_receipt: Boolean(existing?.terminal_status && ['completed', 'cancelled', 'stopped'].includes(existing.terminal_status)),
        recorded_at: nowIso,
      };
      if (idx >= 0) turns[idx] = { ...turns[idx], ...entry };
      else turns.push(entry);

      const sessionIds = [...new Set([...(existing?.session_ids || []), session.id])];
      const reworkCount = turns.filter(t => t.status === 'failed' || t.is_repair).length;
      const saved = this.store.save(workCaseRecords, {
        id: caseId,
        goal_id: goalId,
        goal_revision: existing?.goal_revision ?? session.goal_revision ?? 1,
        room_id: existing?.room_id || session.origin_room?.id || (session.space?.kind === 'room' ? session.space.id : null),
        visibility: existing?.visibility || 'domain_private',
        title: existing?.title || cleanShort(session.work_summary || `Session ${session.id.slice(0, 8)}`, 140),
        origin_message_id: existing?.origin_message_id || session.origin_message_id || null,
        session_ids: sessionIds,
        turns: turns.slice(-60),
        first_pass_status: existing?.first_pass_status || turns[0]?.status || null,
        repair_count: Math.max(existing?.repair_count || 0, reworkCount),
        revision: (existing?.revision || 0) + 1,
        updated_at: nowIso,
        created_at: existing?.created_at || session.created_at || nowIso,
      });
      this._indexWorkCase(saved);
      return saved;
    });
  }

  recordWorkCaseFeedback(goalOrCaseId, {
    aspect = 'quality', // topic | scope | quality | style | timing
    polarity = 'unknown', // positive | negative | correction | unknown
    summary = '',
    source_kind = 'user_message',
    source_id = null,
    usability_status = null,
    verified_scope = null,
    observed_at = new Date().toISOString(),
  } = {}) {
    const wc = this.getWorkCase(goalOrCaseId);
    if (!wc) return null;
    const nowIso = new Date().toISOString();
    return this.store.transaction(() => {
      const current = this.store.get(workCaseRecords, wc.id);
      if (!current) return null;
      const list = Array.isArray(current.user_feedback) ? [...current.user_feedback] : [];
      if (source_id && list.some(f => f.source_kind === source_kind && f.source_id === source_id && f.aspect === aspect)) {
        return current;
      }
      list.push({
        id: `fb_${randomUUID().slice(0, 8)}`,
        aspect: ['topic', 'scope', 'quality', 'style', 'timing'].includes(aspect) ? aspect : 'quality',
        polarity: ['positive', 'negative', 'correction', 'unknown'].includes(polarity) ? polarity : 'unknown',
        summary: cleanShort(summary, 300),
        source_kind,
        source_id: source_id || null,
        observed_at,
        learned_at: nowIso,
      });
      const saved = this.store.save(workCaseRecords, {
        id: current.id,
        user_feedback: list.slice(-40),
        ...(usability_status ? { usability_status } : {}),
        ...(verified_scope ? { verified_scope: cleanShort(verified_scope, 400) } : {}),
        revision: (current.revision || 0) + 1,
        updated_at: nowIso,
      });
      this._indexWorkCase(saved);
      return saved;
    });
  }

  // ==================== 2. Cognition Claims (Instructions / Facts / Preferences / Counterexamples) ====================

  upsertClaim(input = {}) {
    const claimType = CLAIM_TYPES.includes(input.claim_type) ? input.claim_type : 'fact';
    const subject = cleanShort(input.subject || '', 160);
    const proposition = redactText(input.proposition || '', 800);
    if (!subject || !proposition) reject('invalid_claim', 'subject and proposition are required');
    const nowIso = new Date().toISOString();
    const scope = input.scope && typeof input.scope === 'object'
      ? { kind: String(input.scope.kind || 'global'), id: input.scope.id ? String(input.scope.id) : null }
      : { kind: 'global', id: null };
    const scopeKey = `${scope.kind}:${scope.id || '*'}`;
    const visibility = input.visibility === 'shared_signal' ? 'shared_signal' : 'domain_private';
    const sourceRoomId = input.source_room_id || (scope.kind === 'room' ? scope.id : null);
    const posIn = normalizeIndependentEvidence(input.positive_evidence || input.evidence_refs || [], nowIso);
    const negIn = normalizeIndependentEvidence(input.negative_evidence || [], nowIso);
    const observedAt = input.observed_at || posIn[0]?.observed_at || negIn[0]?.observed_at || nowIso;
    const learnedAt = input.learned_at || nowIso;
    const capabilityTags = Array.isArray(input.capability_tags)
      ? [...new Set(input.capability_tags.map(t => cleanShort(String(t), 48)).filter(Boolean))].slice(0, 16)
      : [];

    const saved = this.store.transaction(() => {
      const existing = input.id
        ? this.store.get(claimRecords, input.id)
        : this.store.list(claimRecords).find(c =>
            c.status === 'active'
            && c.claim_type === claimType
            && c.scope_key === scopeKey
            && c.subject.toLowerCase() === subject.toLowerCase());

      if (Array.isArray(input.supersedes_ids) && input.supersedes_ids.length) {
        for (const oldId of input.supersedes_ids) {
          const old = this.store.get(claimRecords, oldId);
          if (old && old.status === 'active') {
            const updatedOld = this.store.save(claimRecords, {
              id: old.id,
              status: 'superseded',
              superseded_at: nowIso,
              updated_at: nowIso,
            });
            this._indexClaim(updatedOld);
          }
        }
      }

      if (existing) {
        const propositionChanged = String(existing.proposition || '').trim().toLowerCase() !== String(proposition || '').trim().toLowerCase();
        // Never blindly carry old positive/negative evidence onto a changed/contradictory proposition text!
        const pos = propositionChanged ? { merged: posIn } : mergeEvidenceLists(existing.positive_evidence || [], posIn);
        const neg = propositionChanged ? { merged: negIn } : mergeEvidenceLists(existing.negative_evidence || [], negIn);
        const priorHistory = propositionChanged
          ? [...(Array.isArray(existing.prior_propositions) ? existing.prior_propositions : []), {
              proposition: existing.proposition,
              replaced_at: nowIso,
              revision: existing.revision || 1,
            }].slice(-8)
          : (existing.prior_propositions || []);
        const bayes = claimType === 'preference'
          ? computeBayesianPreference(pos.merged, neg.merged, {
              p0: input.prior_p0 ?? existing.prior_p0 ?? 0.5,
              kappa: input.prior_kappa ?? existing.prior_kappa ?? 2,
              halfLifeHours: input.half_life_hours ?? existing.half_life_hours ?? 336,
            })
          : null;
        const hasVerifiedUserEvidence = pos.merged.some(e => e.source_kind === 'user_message' && e.derived !== true);
        let confidence = input.confidence !== undefined
          ? Math.max(0, Math.min(1, Number(input.confidence)))
          : (bayes && !bayes.unknown ? bayes.estimate : (propositionChanged ? (claimType === 'instruction' && hasVerifiedUserEvidence ? 1.0 : 0.6) : existing.confidence));
        if (claimType === 'instruction' && !hasVerifiedUserEvidence && confidence > 0.65) {
          confidence = 0.65;
        }
        const rec = this.store.save(claimRecords, {
          id: existing.id,
          proposition,
          ...(priorHistory.length ? { prior_propositions: priorHistory } : {}),
          positive_evidence: pos.merged,
          negative_evidence: neg.merged,
          capability_tags: [...new Set([...(existing.capability_tags || []), ...capabilityTags])].slice(0, 16),
          ...(bayes ? { bayesian: bayes, sample_bias: bayes.sample_bias } : {}),
          ...(confidence !== undefined ? { confidence } : {}),
          ...(input.valid_until !== undefined ? { valid_until: input.valid_until } : {}),
          ...(input.allowed_reuse !== undefined ? { allowed_reuse: Boolean(input.allowed_reuse) } : {}),
          observed_at: observedAt > (existing.observed_at || '') ? observedAt : existing.observed_at,
          revision: (existing.revision || 1) + 1,
          updated_at: nowIso,
        });
        this._indexClaim(rec);
        return rec;
      }

      const bayes = claimType === 'preference'
        ? computeBayesianPreference(posIn, negIn, {
            p0: input.prior_p0 ?? 0.5,
            kappa: input.prior_kappa ?? 2,
            halfLifeHours: input.half_life_hours ?? 336,
          })
        : null;
      const hasVerifiedUserEvidence = posIn.some(e => e.source_kind === 'user_message' && e.derived !== true);
      const defaultConfidence = claimType === 'instruction'
        ? (hasVerifiedUserEvidence ? 1.0 : Math.min(0.65, Number(input.confidence ?? 0.6)))
        : (bayes ? (bayes.unknown ? null : bayes.estimate) : (input.confidence ?? 0.6));
      const rec = this.store.save(claimRecords, {
        id: input.id || `claim_${randomUUID().slice(0, 12)}`,
        claim_type: claimType,
        subject,
        scope,
        scope_key: scopeKey,
        scope_label: cleanShort(input.scope_label || scopeKey, 80),
        proposition,
        positive_evidence: posIn,
        negative_evidence: negIn,
        capability_tags: capabilityTags,
        confidence: defaultConfidence,
        ...(bayes ? { bayesian: bayes, sample_bias: bayes.sample_bias, prior_p0: input.prior_p0 ?? 0.5, prior_kappa: input.prior_kappa ?? 2 } : {}),
        half_life_hours: input.half_life_hours ?? (claimType === 'preference' ? 336 : 168),
        visibility,
        source_room_id: sourceRoomId,
        allowed_reuse: Boolean(input.allowed_reuse),
        supersedes_ids: Array.isArray(input.supersedes_ids) ? input.supersedes_ids : [],
        superseded_by: null,
        valid_from: input.valid_from || observedAt,
        valid_until: input.valid_until || null,
        observed_at: observedAt,
        learned_at: learnedAt,
        status: 'active',
        auto_apply_paused: false,
        consecutive_misses: 0,
        revision: 1,
        created_at: nowIso,
        updated_at: nowIso,
      });
      this._indexClaim(rec);
      return rec;
    });

    this.emit('cognition', { action: 'claim_upsert', id: saved.id, claim_type: saved.claim_type });
    return saved;
  }

  getClaim(id) {
    return id ? (this.store.get(claimRecords, id) || null) : null;
  }

  listClaims({ claim_type = null, scope_key = null, status = 'active', room_id = null } = {}) {
    const nowMs = Date.now();
    return this.store.list(claimRecords).filter(c => {
      if (status && c.status !== status) return false;
      if (c.status === 'active' && c.valid_until && Date.parse(c.valid_until) <= nowMs) return false;
      if (claim_type && c.claim_type !== claim_type) return false;
      if (scope_key && c.scope_key !== scope_key) return false;
      if (room_id && c.source_room_id !== room_id && !(c.scope?.kind === 'room' && c.scope.id === room_id)) return false;
      return true;
    });
  }

  /**
   * Invalidate or recompute claims & pending decisions dependent on revoked/corrected evidence.
   */
  invalidateByEvidence(sourceKind, sourceId, { reason = 'evidence_revoked' } = {}) {
    if (!sourceKind || !sourceId) return { affected_claims: 0 };
    const nowIso = new Date().toISOString();
    let affected = 0;
    this.store.transaction(() => {
      for (const claim of this.store.list(claimRecords)) {
        if (claim.status !== 'active') continue;
        const pos = (claim.positive_evidence || []).filter(e => !(e.source_kind === sourceKind && e.source_id === sourceId));
        const neg = (claim.negative_evidence || []).filter(e => !(e.source_kind === sourceKind && e.source_id === sourceId));
        const changed = pos.length !== (claim.positive_evidence || []).length || neg.length !== (claim.negative_evidence || []).length;
        if (!changed) continue;
        affected++;
        if (pos.length === 0 && neg.length === 0) {
          const updated = this.store.save(claimRecords, {
            id: claim.id,
            positive_evidence: [],
            negative_evidence: [],
            status: 'revoked',
            revoked_reason: reason,
            revoked_at: nowIso,
            revision: (claim.revision || 1) + 1,
            updated_at: nowIso,
          });
          this._indexClaim(updated);
        } else {
          const bayes = claim.claim_type === 'preference'
            ? computeBayesianPreference(pos, neg, { p0: claim.prior_p0 ?? 0.5, kappa: claim.prior_kappa ?? 2, halfLifeHours: claim.half_life_hours ?? 336 })
            : null;
          const updated = this.store.save(claimRecords, {
            id: claim.id,
            positive_evidence: pos,
            negative_evidence: neg,
            ...(bayes ? { bayesian: bayes, confidence: bayes.unknown ? null : bayes.estimate, sample_bias: bayes.sample_bias } : {}),
            revision: (claim.revision || 1) + 1,
            updated_at: nowIso,
          });
          this._indexClaim(updated);
        }
      }
    });
    return { affected_claims: affected };
  }

  invalidateRoomData(roomId, { reason = 'room_deleted_or_revoked' } = {}) {
    if (!roomId) return { affected: 0 };
    const nowIso = new Date().toISOString();
    let affected = 0;
    this.store.transaction(() => {
      for (const claim of this.store.list(claimRecords)) {
        if (claim.status === 'active' && (claim.source_room_id === roomId || (claim.scope?.kind === 'room' && claim.scope.id === roomId))) {
          const updated = this.store.save(claimRecords, { id: claim.id, status: 'revoked', revoked_reason: reason, updated_at: nowIso });
          this._indexClaim(updated);
          affected++;
        }
      }
      for (const q of this.store.list(openQuestionRecords)) {
        if (q.room_id === roomId && q.status !== 'abandoned') {
          const updated = this.store.save(openQuestionRecords, { id: q.id, status: 'abandoned', updated_at: nowIso });
          this._indexOpenQuestion(updated);
          affected++;
        }
      }
    });
    return { affected };
  }

  // ==================== 3. Open Questions ====================

  upsertOpenQuestion(input = {}) {
    const decisionImpact = cleanShort(input.decision_impact || '', 260);
    const unresolvedReason = cleanShort(input.unresolved_reason || '', 300);
    if (!decisionImpact) reject('invalid_question', 'decision_impact is required');
    const nowIso = new Date().toISOString();
    const saved = this.store.transaction(() => {
      const existing = input.id
        ? this.store.get(openQuestionRecords, input.id)
        : this.store.list(openQuestionRecords).find(q =>
            ['open', 'waiting'].includes(q.status)
            && (q.room_id || null) === (input.room_id || null)
            && q.decision_impact.toLowerCase() === decisionImpact.toLowerCase());
      const relatedCases = [...new Set([...(existing?.related_case_ids || []), ...(input.related_case_ids || [])])].slice(-20);
      const counterexamples = [...new Set([...(existing?.counterexample_ids || []), ...(input.counterexample_ids || [])])].slice(-20);
      const tags = [...new Set([...(existing?.capability_tags || []), ...(input.capability_tags || [])])].slice(0, 16);
      const evidenceVersion = input.bump_evidence === true
        ? ((existing?.evidence_version || 1) + 1)
        : (input.evidence_version ?? existing?.evidence_version ?? 1);
      const rec = this.store.save(openQuestionRecords, {
        id: existing?.id || `oq_${randomUUID().slice(0, 12)}`,
        decision_impact: decisionImpact,
        unresolved_reason: unresolvedReason || existing?.unresolved_reason || '',
        related_case_ids: relatedCases,
        counterexample_ids: counterexamples,
        capability_tags: tags,
        evidence_version: evidenceVersion,
        evidence_version_processed: input.evidence_version_processed ?? existing?.evidence_version_processed ?? 0,
        restart_conditions: Array.isArray(input.restart_conditions) ? input.restart_conditions : (existing?.restart_conditions || []),
        abandon_conditions: Array.isArray(input.abandon_conditions) ? input.abandon_conditions : (existing?.abandon_conditions || []),
        linked_idea_id: input.linked_idea_id ?? existing?.linked_idea_id ?? null,
        linked_tension_id: input.linked_tension_id ?? existing?.linked_tension_id ?? null,
        room_id: input.room_id ?? existing?.room_id ?? null,
        visibility: input.visibility || existing?.visibility || 'domain_private',
        explicit_correction: Boolean(input.explicit_correction || existing?.explicit_correction),
        rework_count: Math.max(existing?.rework_count || 0, Number(input.rework_count) || 0),
        status: input.status || existing?.status || 'open',
        next_check_at: input.next_check_at !== undefined ? input.next_check_at : (existing?.next_check_at || null),
        last_checked_at: input.last_checked_at !== undefined ? input.last_checked_at : (existing?.last_checked_at || null),
        created_at: existing?.created_at || nowIso,
        updated_at: nowIso,
      });
      this._indexOpenQuestion(rec);
      return rec;
    });
    return saved;
  }

  listOpenQuestions({ status = null, room_id = null } = {}) {
    const allowed = status ? new Set(Array.isArray(status) ? status : [status]) : null;
    return this.store.list(openQuestionRecords)
      .filter(q => (!allowed || allowed.has(q.status)) && (!room_id || q.room_id === room_id))
      .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  }

  // ==================== 4. Decisions & Falsifiable Predictions (R17) ====================

  recordDecision(input = {}) {
    const nowIso = new Date().toISOString();
    const prediction = input.prediction && typeof input.prediction === 'object' ? {
      applicable_when: cleanShort(input.prediction.applicable_when || '', 260),
      expected_observable: cleanShort(input.prediction.expected_observable || '', 300),
      falsifier: cleanShort(input.prediction.falsifier || '', 260),
      review_at: input.prediction.review_at || null,
      confidence: Number.isFinite(Number(input.prediction.confidence))
        ? Math.max(0.05, Math.min(0.99, Number(input.prediction.confidence)))
        : 0.6,
      claim_id: input.prediction.claim_id || null,
    } : null;

    const rec = this.store.save(decisionRecords, {
      id: input.id || `dec_${randomUUID().slice(0, 12)}`,
      decision_type: input.decision_type || 'action', // cognition | action | interaction | l4_shadow
      shadow: Boolean(input.shadow || input.decision_type === 'l4_shadow'),
      actor: input.actor || { kind: 'platform', id: 'platform' },
      room_id: input.room_id || null,
      goal_id: input.goal_id || null,
      goal_revision: input.goal_revision ?? null,
      mandate_id: input.mandate_id || null,
      question_id: input.question_id || null,
      tension_id: input.tension_id || null,
      evidence_version: Number.isSafeInteger(Number(input.evidence_version)) ? Number(input.evidence_version) : null,
      allowed_options: Array.isArray(input.allowed_options) ? input.allowed_options.slice(0, 12) : [],
      chosen_option: cleanShort(input.chosen_option || 'wait', 120),
      stop_reason: input.stop_reason ? cleanShort(input.stop_reason, 220) : null,
      rationale: redactText(input.rationale || '', 800),
      evidence_refs: normalizeIndependentEvidence(input.evidence_refs || [], nowIso),
      budget_reserved: input.budget_reserved || null,
      actual_cost: input.actual_cost || null,
      prediction, // Immutable after creation!
      outcomes: [],
      calibrated_confidence: prediction?.confidence ?? null,
      outcome_ref: input.outcome_ref || null,
      created_at: nowIso,
      updated_at: nowIso,
    });
    this.emit('cognition', { action: 'decision_recorded', id: rec.id, decision_type: rec.decision_type });
    return rec;
  }

  /**
   * Append strictly post-decision independent evidence to evaluate a pre-decision prediction.
   * Never mutates the original prediction; lowers claim confidence / narrows scope on consecutive misses.
   */
  recordDecisionOutcome(decisionId, {
    verdict = 'unknown', // hit | miss | partial | unknown
    aspect = 'general',
    source_kind = 'user_message',
    source_id = null,
    summary = '',
    observed_at = new Date().toISOString(),
  } = {}) {
    if (!decisionId) return null;
    if (!INDEPENDENT_EVIDENCE_KINDS.includes(source_kind)) {
      reject('non_independent_evidence', 'Predictions can only be evaluated by independent post-decision evidence', 400);
    }
    const nowIso = new Date().toISOString();
    return this.store.transaction(() => {
      const current = this.store.get(decisionRecords, decisionId);
      if (!current) reject('decision_not_found', `Decision not found: ${decisionId}`, 404);
      if (Date.parse(observed_at) < Date.parse(current.created_at)) {
        reject('pre_decision_evidence', 'Outcome evidence must occur after the decision was made', 400);
      }
      const outcomes = Array.isArray(current.outcomes) ? [...current.outcomes] : [];
      if (source_id && outcomes.some(o => o.source_kind === source_kind && o.source_id === source_id)) {
        return current;
      }
      const cleanVerdict = ['hit', 'miss', 'partial', 'unknown'].includes(verdict) ? verdict : 'unknown';
      outcomes.push({
        id: `out_${randomUUID().slice(0, 8)}`,
        verdict: cleanVerdict,
        aspect: cleanShort(aspect, 48),
        source_kind,
        source_id: source_id || null,
        summary: cleanShort(summary, 300),
        observed_at,
        recorded_at: nowIso,
      });

      let calibrated = current.calibrated_confidence ?? current.prediction?.confidence ?? 0.6;
      if (cleanVerdict === 'hit') calibrated = Math.min(0.95, Number((calibrated + 0.08).toFixed(3)));
      else if (cleanVerdict === 'miss') calibrated = Math.max(0.1, Number((calibrated * 0.65).toFixed(3)));
      else if (cleanVerdict === 'partial') calibrated = Math.max(0.15, Number((calibrated * 0.88).toFixed(3)));

      const saved = this.store.save(decisionRecords, {
        id: current.id,
        // Never overwrite current.prediction!
        outcomes: outcomes.slice(-20),
        calibrated_confidence: calibrated,
        updated_at: nowIso,
      });

      // Calibrate linked claim on independent miss/hit (R17)
      const linkedClaimId = current.prediction?.claim_id;
      if (linkedClaimId && (cleanVerdict === 'hit' || cleanVerdict === 'miss')) {
        const claim = this.store.get(claimRecords, linkedClaimId);
        if (claim && claim.status === 'active') {
          const ev = normalizeIndependentEvidence([{ source_kind, source_id: source_id || saved.id, observed_at, excerpt: summary }], nowIso);
          const pos = cleanVerdict === 'hit' ? mergeEvidenceLists(claim.positive_evidence || [], ev).merged : (claim.positive_evidence || []);
          const neg = cleanVerdict === 'miss' ? mergeEvidenceLists(claim.negative_evidence || [], ev).merged : (claim.negative_evidence || []);
          const misses = cleanVerdict === 'miss' ? ((claim.consecutive_misses || 0) + 1) : 0;
          const nextConf = cleanVerdict === 'miss'
            ? Math.max(0.1, Number(((claim.confidence ?? 0.6) * 0.65).toFixed(3)))
            : Math.min(0.95, Number(((claim.confidence ?? 0.6) + 0.06).toFixed(3)));
          const updatedClaim = this.store.save(claimRecords, {
            id: claim.id,
            positive_evidence: pos,
            negative_evidence: neg,
            confidence: nextConf,
            consecutive_misses: misses,
            auto_apply_paused: misses >= 2 ? true : claim.auto_apply_paused,
            ...(misses >= 2 ? { narrowed_reason: cleanShort(summary || 'consecutive_prediction_misses', 220) } : {}),
            revision: (claim.revision || 1) + 1,
            updated_at: nowIso,
          });
          this._indexClaim(updatedClaim);
        }
      }
      return saved;
    });
  }

  listDecisions({ room_id = null, decision_type = null, goal_id = null, limit = 50 } = {}) {
    return this.store.list(decisionRecords)
      .filter(d => (!room_id || d.room_id === room_id)
        && (!decision_type || d.decision_type === decision_type)
        && (!goal_id || d.goal_id === goal_id))
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
      .slice(0, limit);
  }

  hasCompletedShadow(problemId, evidenceVersion = 1) {
    if (!problemId) return false;
    const ev = Number.isSafeInteger(Number(evidenceVersion)) ? Number(evidenceVersion) : 1;
    return this.store.list(decisionRecords).some(d =>
      (d.shadow === true || d.decision_type === 'l4_shadow')
      && (d.question_id === problemId || d.tension_id === problemId)
      && (d.evidence_version ?? 1) >= ev
      && d.stop_reason !== 'reflection_model_unavailable'
    );
  }

  // ==================== 5. Mandates (Standing Delegations for L4/L5) ====================

  createMandateDraft(input = {}, actor = { kind: 'user', id: 'user' }) {
    const title = cleanShort(input.title || '', 120);
    if (!title) reject('invalid_mandate', 'Mandate title is required');
    const nowIso = new Date().toISOString();
    const id = input.mandate_id || `mnd_${randomUUID().slice(0, 12)}`;
    const validUntil = input.valid_until && Number.isFinite(Date.parse(input.valid_until))
      ? new Date(Date.parse(input.valid_until)).toISOString()
      : new Date(Date.now() + 30 * 86_400_000).toISOString();
    const rec = this.store.save(mandateRecords, {
      id,
      mandate_id: id,
      version: 1,
      title,
      summary: redactText(input.summary || title, 600),
      granter: 'user',
      created_by: actor,
      source_message_id: input.source_message_id || null,
      source_card_message_id: input.source_card_message_id || null,
      room_id: input.room_id || null,
      scope: {
        rooms: Array.isArray(input.scope?.rooms) ? input.scope.rooms : [],
        projects: Array.isArray(input.scope?.projects) ? input.scope.projects : [],
        workspaces: Array.isArray(input.scope?.workspaces) ? input.scope.workspaces : [],
        experiment_only: input.scope?.experiment_only !== false,
      },
      allowed_actions: Array.isArray(input.allowed_actions) && input.allowed_actions.length
        ? input.allowed_actions
        : ['discover', 'local_experiment', 'evaluate'],
      forbidden_actions: Array.isArray(input.forbidden_actions) && input.forbidden_actions.length
        ? input.forbidden_actions
        : ['modify_prod_project', 'publish', 'push_remote', 'extra_billing'],
      resources: {
        engines: Array.isArray(input.resources?.engines) ? input.resources.engines : [],
        yield_to_foreground: input.resources?.yield_to_foreground !== false,
        max_cost_usd: Number.isFinite(Number(input.resources?.max_cost_usd)) ? Number(input.resources.max_cost_usd) : 0,
      },
      frequency_limit: {
        max_per_period: Number.isSafeInteger(input.frequency_limit?.max_per_period) && input.frequency_limit.max_per_period >= 1
          ? input.frequency_limit.max_per_period
          : 1,
        period_hours: Number.isSafeInteger(input.frequency_limit?.period_hours) && input.frequency_limit.period_hours >= 1
          ? input.frequency_limit.period_hours
          : 168,
      },
      duration_limit_minutes: Number.isSafeInteger(input.duration_limit_minutes) && input.duration_limit_minutes >= 5
        ? Math.min(480, input.duration_limit_minutes)
        : 120,
      delivery_target: input.delivery_target || 'summon_hub',
      valid_from: input.valid_from || nowIso,
      valid_until: validUntil,
      revocation_rule: cleanShort(input.revocation_rule || '用户随时可暂停或撤销，立即生效并回收在途实验', 200),
      status: actor?.kind === 'user' && input.activate === true ? 'active' : 'draft',
      confirmed_at: actor?.kind === 'user' && input.activate === true ? nowIso : null,
      usage_ledger: { runs: [], total_runs: 0, total_minutes: 0 },
      created_at: nowIso,
      updated_at: nowIso,
    });
    this.emit('mandate', { action: 'created', id: rec.id, status: rec.status });
    return rec;
  }

  getMandate(id) {
    return id ? (this.store.get(mandateRecords, id) || null) : null;
  }

  listMandates({ status = null, room_id = null } = {}) {
    const nowMs = Date.now();
    return this.store.list(mandateRecords)
      .map(m => (m.status === 'active' && m.valid_until && Date.parse(m.valid_until) <= nowMs ? { ...m, status: 'expired' } : m))
      .filter(m => (!status || m.status === status) && (!room_id || !m.room_id || m.room_id === room_id))
      .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  }

  confirmMandate(mandateId, { version = null, actor = { kind: 'user', id: 'user' }, source_message_id = null } = {}) {
    if (actor?.kind !== 'user') reject('mandate_forbidden', 'Only the user can confirm a standing mandate', 403);
    const nowIso = new Date().toISOString();
    const saved = this.store.transaction(() => {
      const current = this.store.get(mandateRecords, mandateId);
      if (!current) reject('mandate_not_found', `Mandate not found: ${mandateId}`, 404);
      if (version !== null && version !== undefined && current.version !== Number(version)) {
        reject('mandate_stale', 'Mandate version does not match the version shown to the user', 409, { version: current.version });
      }
      if (['revoked', 'expired'].includes(current.status)) {
        reject('mandate_closed', `Mandate is already ${current.status} and cannot be reactivated`, 409);
      }
      if (current.valid_until && Date.parse(current.valid_until) <= Date.now()) {
        this.store.save(mandateRecords, { id: current.id, status: 'expired', updated_at: nowIso });
        reject('mandate_expired', 'Mandate has expired', 409);
      }
      return this.store.save(mandateRecords, {
        id: current.id,
        status: 'active',
        confirmed_at: nowIso,
        confirmed_by: actor,
        ...(source_message_id ? { confirmed_message_id: source_message_id } : {}),
        version: current.version + 1,
        updated_at: nowIso,
      });
    });
    this.emit('mandate', { action: 'confirmed', id: saved.id, version: saved.version });
    return saved;
  }

  pauseMandate(mandateId, { actor = { kind: 'user', id: 'user' }, reason = 'paused_by_user' } = {}) {
    const nowIso = new Date().toISOString();
    const saved = this.store.transaction(() => {
      const current = this.store.get(mandateRecords, mandateId);
      if (!current) reject('mandate_not_found', `Mandate not found: ${mandateId}`, 404);
      if (current.status === 'revoked') reject('mandate_revoked', 'Revoked mandate cannot be paused', 409);
      return this.store.save(mandateRecords, {
        id: current.id,
        status: 'paused',
        paused_reason: cleanShort(reason, 180),
        paused_by: actor,
        paused_at: nowIso,
        version: (current.version || 1) + 1,
        updated_at: nowIso,
      });
    });
    this.emit('mandate', { action: 'paused', id: saved.id });
    return saved;
  }

  resumeMandate(mandateId, { version = null, actor = { kind: 'user', id: 'user' } } = {}) {
    if (actor?.kind !== 'user') reject('mandate_forbidden', 'Only the user can resume a paused mandate', 403);
    const nowIso = new Date().toISOString();
    const saved = this.store.transaction(() => {
      const current = this.store.get(mandateRecords, mandateId);
      if (!current) reject('mandate_not_found', `Mandate not found: ${mandateId}`, 404);
      if (current.status !== 'paused') reject('mandate_not_paused', `Mandate is ${current.status}, not paused`, 409);
      if (version !== null && version !== undefined && current.version !== Number(version)) {
        reject('mandate_stale', 'Mandate version mismatch', 409, { version: current.version });
      }
      if (current.valid_until && Date.parse(current.valid_until) <= Date.now()) {
        this.store.save(mandateRecords, { id: current.id, status: 'expired', updated_at: nowIso });
        reject('mandate_expired', 'Mandate has expired', 409);
      }
      return this.store.save(mandateRecords, {
        id: current.id,
        status: 'active',
        paused_reason: null,
        version: (current.version || 1) + 1,
        updated_at: nowIso,
      });
    });
    this.emit('mandate', { action: 'resumed', id: saved.id });
    return saved;
  }

  revokeMandate(mandateId, { actor = { kind: 'user', id: 'user' }, reason = 'revoked_by_user' } = {}) {
    const nowIso = new Date().toISOString();
    const saved = this.store.transaction(() => {
      const current = this.store.get(mandateRecords, mandateId);
      if (!current) reject('mandate_not_found', `Mandate not found: ${mandateId}`, 404);
      return this.store.save(mandateRecords, {
        id: current.id,
        status: 'revoked',
        revoked_reason: cleanShort(reason, 180),
        revoked_by: actor,
        revoked_at: nowIso,
        version: (current.version || 1) + 1,
        updated_at: nowIso,
      });
    });
    this.emit('mandate', { action: 'revoked', id: saved.id });
    return saved;
  }

  checkMandateAuthority(mandateId, {
    action = 'local_experiment',
    expectedVersion = null,
    engineId = null,
    roomId = null,
    workspacePath = null,
    experimentId = null,
    nowMs = Date.now(),
  } = {}) {
    const mandate = this.getMandate(mandateId);
    if (!mandate) return { allowed: false, code: 'mandate_not_found', reason: 'Mandate not found' };
    if (mandate.status !== 'active') return { allowed: false, code: `mandate_${mandate.status}`, reason: `Mandate status is ${mandate.status}` };
    if (expectedVersion != null && mandate.version !== expectedVersion) {
      return { allowed: false, code: 'mandate_version_mismatch', reason: 'Mandate version changed since selection' };
    }
    if (mandate.valid_from && Date.parse(mandate.valid_from) > nowMs) {
      return { allowed: false, code: 'mandate_not_yet_valid', reason: 'Mandate is not yet effective' };
    }
    if (mandate.valid_until && Date.parse(mandate.valid_until) <= nowMs) {
      this.store.save(mandateRecords, { id: mandate.id, status: 'expired', updated_at: new Date(nowMs).toISOString() });
      return { allowed: false, code: 'mandate_expired', reason: 'Mandate has expired' };
    }
    if (Array.isArray(mandate.forbidden_actions) && mandate.forbidden_actions.includes(action)) {
      return { allowed: false, code: 'mandate_action_forbidden', reason: `Action "${action}" is explicitly forbidden by mandate` };
    }
    if (Array.isArray(mandate.allowed_actions) && mandate.allowed_actions.length && !mandate.allowed_actions.includes(action)) {
      return { allowed: false, code: 'mandate_action_not_allowed', reason: `Action "${action}" is outside mandate scope` };
    }
    if (engineId && Array.isArray(mandate.resources?.engines) && mandate.resources.engines.length && !mandate.resources.engines.includes(engineId)) {
      return { allowed: false, code: 'mandate_engine_not_allowed', reason: `Engine "${engineId}" is outside mandate resources` };
    }
    // Enforce room scope when the mandate restricts rooms
    const allowedRooms = Array.isArray(mandate.scope?.rooms) && mandate.scope.rooms.length
      ? mandate.scope.rooms
      : (mandate.room_id ? [mandate.room_id] : []);
    if (allowedRooms.length && roomId && !allowedRooms.includes(roomId)) {
      return { allowed: false, code: 'mandate_room_forbidden', reason: `Room "${roomId}" is outside mandate scope` };
    }
    // Enforce workspace isolation when experiment_only or explicit workspaces are configured
    if (workspacePath) {
      const normPath = resolve(String(workspacePath)).toLowerCase();
      const allowedWorkspaces = Array.isArray(mandate.scope?.workspaces) ? mandate.scope.workspaces.filter(Boolean) : [];
      const inExperimentDir = normPath.includes('\\experiments\\') || normPath.includes('/experiments/');
      if (mandate.scope?.experiment_only !== false && !inExperimentDir && !allowedWorkspaces.length) {
        return { allowed: false, code: 'mandate_workspace_forbidden', reason: 'Mandate restricts writes to isolated experiment directories' };
      }
      if (allowedWorkspaces.length && !inExperimentDir) {
        const permitted = allowedWorkspaces.some(rootDir => {
          const normRoot = resolve(String(rootDir)).toLowerCase();
          return normPath === normRoot || normPath.startsWith(normRoot + '\\') || normPath.startsWith(normRoot + '/');
        });
        if (!permitted) {
          return { allowed: false, code: 'mandate_workspace_forbidden', reason: `Workspace "${workspacePath}" is outside mandate scope` };
        }
      }
    }
    // Check frequency limit in rolling window (allow continuing an already-registered running experimentId!)
    const runs = Array.isArray(mandate.usage_ledger?.runs) ? mandate.usage_ledger.runs : [];
    const continuingSameExperiment = Boolean(experimentId && runs.some(r => r.run_id === experimentId && r.status === 'running'));
    if (!continuingSameExperiment) {
      const periodMs = (mandate.frequency_limit?.period_hours || 168) * 3_600_000;
      const maxRuns = mandate.frequency_limit?.max_per_period || 1;
      const recentRuns = runs.filter(r => (nowMs - Date.parse(r.started_at || 0)) < periodMs);
      if (recentRuns.length >= maxRuns) {
        return { allowed: false, code: 'mandate_frequency_exhausted', reason: `Mandate frequency cap reached (${recentRuns.length}/${maxRuns} per ${mandate.frequency_limit.period_hours}h)` };
      }
    }
    return { allowed: true, mandate };
  }

  recordMandateRun(mandateId, { run_id = randomUUID(), goal_id = null, duration_minutes = 0, status = 'started', nowIso = new Date().toISOString() } = {}) {
    return this.store.transaction(() => {
      const current = this.store.get(mandateRecords, mandateId);
      if (!current) return null;
      const ledger = current.usage_ledger || { runs: [], total_runs: 0, total_minutes: 0 };
      const runs = Array.isArray(ledger.runs) ? [...ledger.runs] : [];
      const idx = runs.findIndex(r => r.run_id === run_id);
      if (idx >= 0) {
        const deltaMin = Math.max(0, (Number(duration_minutes) || 0) - (runs[idx].duration_minutes || 0));
        runs[idx] = { ...runs[idx], status, duration_minutes: Number(duration_minutes) || runs[idx].duration_minutes || 0, updated_at: nowIso };
        return this.store.save(mandateRecords, {
          id: current.id,
          usage_ledger: {
            runs: runs.slice(-50),
            total_runs: ledger.total_runs,
            total_minutes: Number(((ledger.total_minutes || 0) + deltaMin).toFixed(2)),
          },
          updated_at: nowIso,
        });
      }
      runs.push({ run_id, goal_id, status, started_at: nowIso, duration_minutes: Number(duration_minutes) || 0 });
      return this.store.save(mandateRecords, {
        id: current.id,
        usage_ledger: {
          runs: runs.slice(-50),
          total_runs: (ledger.total_runs || 0) + 1,
          total_minutes: Number(((ledger.total_minutes || 0) + (Number(duration_minutes) || 0)).toFixed(2)),
        },
        updated_at: nowIso,
      });
    });
  }

  // ==================== 6. Result-Versioned Four-Client Delivery Ledger ====================

  deliveryKey(userId, resultId, resultRevision) {
    return keyOf('res', userId || 'user', resultId, `v${resultRevision || 1}`);
  }

  registerDeliveryResult({
    user_id = 'user',
    result_id,
    result_revision = 1,
    room_id = null,
    task_id = null,
    goal_revision = null,
    title = '',
    summary = '',
    unverified_items = [],
    bundled_results = null,
    channel = null,
    message_id = null,
    status = 'generated', // generated | pending | delivered | failed
  }) {
    if (!result_id) reject('invalid_delivery_result', 'result_id is required');
    const rev = Number.isSafeInteger(result_revision) && result_revision >= 1 ? result_revision : 1;
    const id = this.deliveryKey(user_id, result_id, rev);
    const nowIso = new Date().toISOString();
    return this.store.transaction(() => {
      const existing = this.store.get(deliveryResultRecords, id);
      const deliveries = Array.isArray(existing?.deliveries) ? [...existing.deliveries] : [];
      if (channel && message_id) {
        const idx = deliveries.findIndex(d => d.channel === channel && d.message_id === message_id);
        const attempt = { channel, message_id, status: status === 'generated' ? 'delivered' : status, at: nowIso };
        if (idx >= 0) deliveries[idx] = attempt;
        else deliveries.push(attempt);
      }
      const cleanBundled = Array.isArray(bundled_results) && bundled_results.length
        ? bundled_results
            .filter(b => b && typeof b.result_id === 'string' && b.result_id.trim())
            .map(b => ({
              result_id: b.result_id.trim(),
              result_revision: Number.isSafeInteger(Number(b.result_revision)) && Number(b.result_revision) >= 1 ? Number(b.result_revision) : 1,
              room_id: b.room_id || null,
            }))
            .slice(0, 20)
        : (existing?.bundled_results || []);
      return this.store.save(deliveryResultRecords, {
        id,
        user_id,
        result_id,
        result_revision: rev,
        room_id: room_id || existing?.room_id || null,
        task_id: task_id || existing?.task_id || null,
        goal_revision: goal_revision ?? existing?.goal_revision ?? null,
        title: cleanShort(title || existing?.title || '', 140),
        summary: cleanShort(summary || existing?.summary || '', 400),
        unverified_items: Array.isArray(unverified_items) ? unverified_items.slice(0, 12) : (existing?.unverified_items || []),
        ...(cleanBundled.length ? { bundled_results: cleanBundled } : {}),
        deliveries,
        generated_at: existing?.generated_at || nowIso,
        delivered_at: status === 'delivered' ? (existing?.delivered_at || nowIso) : (existing?.delivered_at || null),
        displayed_at: existing?.displayed_at || null,
        displayed_devices: existing?.displayed_devices || [],
        read_at: existing?.read_at || null,
        confirmed_at: existing?.confirmed_at || null,
        adopted_state: existing?.adopted_state || 'unknown',
        updated_at: nowIso,
      });
    });
  }

  /**
   * Idempotent four-client visibility snapshot merge (Section 6.3 / R14).
   * Only advances the exact reported (result_id, result_revision); older snapshots NEVER overwrite newer revisions.
   */
  recordClientVisibilitySnapshot({ user_id = 'user', device_id = 'web-default', room_id = null, last_read_seq = null, visible_results = [] } = {}) {
    const nowIso = new Date().toISOString();
    const updated = [];
    this.store.transaction(() => {
      if (room_id && Number.isSafeInteger(last_read_seq) && last_read_seq > 0) {
        const posKey = keyOf('room-read', user_id, room_id);
        const prev = this.store.get('client-read-positions', posKey);
        if (!prev || last_read_seq > (prev.last_read_seq || 0)) {
          this.store.save('client-read-positions', {
            id: posKey,
            user_id,
            room_id,
            last_read_seq,
            device_id,
            updated_at: nowIso,
          });
        }
      }
      if (Array.isArray(visible_results)) {
        for (const item of visible_results.slice(0, 64)) {
          const resultId = typeof item?.result_id === 'string' ? item.result_id.trim() : '';
          const resultRev = Number.isSafeInteger(Number(item?.result_revision)) ? Number(item.result_revision) : 1;
          if (!resultId) continue;
          const id = this.deliveryKey(user_id, resultId, resultRev);
          const existing = this.store.get(deliveryResultRecords, id);
          if (!existing) {
            const created = this.store.save(deliveryResultRecords, {
              id,
              user_id,
              result_id: resultId,
              result_revision: resultRev,
              room_id: item.room_id || room_id || null,
              deliveries: [],
              generated_at: nowIso,
              delivered_at: nowIso,
              displayed_at: nowIso,
              displayed_devices: [device_id],
              read_at: null,
              confirmed_at: null,
              adopted_state: 'unknown',
              updated_at: nowIso,
            });
            updated.push(created);
            continue;
          }
          const devices = [...new Set([...(existing.displayed_devices || []), device_id])].slice(-12);
          if (!existing.displayed_at || devices.length !== (existing.displayed_devices || []).length) {
            const saved = this.store.save(deliveryResultRecords, {
              id: existing.id,
              displayed_at: existing.displayed_at || nowIso,
              displayed_devices: devices,
              updated_at: nowIso,
            });
            updated.push(saved);
          }
          // When a Hub digest card is displayed, propagate displayed_at to each bundled result revision!
          if (Array.isArray(existing.bundled_results) && existing.bundled_results.length) {
            for (const sub of existing.bundled_results) {
              const subKey = this.deliveryKey(user_id, sub.result_id, sub.result_revision || 1);
              const subRec = this.store.get(deliveryResultRecords, subKey);
              if (!subRec) continue;
              const subDevices = [...new Set([...(subRec.displayed_devices || []), device_id])].slice(-12);
              if (!subRec.displayed_at || subDevices.length !== (subRec.displayed_devices || []).length) {
                this.store.save(deliveryResultRecords, {
                  id: subRec.id,
                  displayed_at: subRec.displayed_at || nowIso,
                  displayed_devices: subDevices,
                  updated_at: nowIso,
                });
              }
            }
          }
        }
      }
    });
    return { ok: true, updated_count: updated.length };
  }

  markResultConfirmed({ user_id = 'user', result_id, result_revision = 1, adopted_state = null } = {}) {
    if (!result_id) return null;
    const id = this.deliveryKey(user_id, result_id, result_revision);
    const nowIso = new Date().toISOString();
    const existing = this.store.get(deliveryResultRecords, id);
    if (!existing) return null;
    return this.store.save(deliveryResultRecords, {
      id: existing.id,
      read_at: existing.read_at || nowIso,
      confirmed_at: existing.confirmed_at || nowIso,
      ...(adopted_state ? { adopted_state } : {}),
      updated_at: nowIso,
    });
  }

  hasDeliveredOrDisplayed({ user_id = 'user', result_id, result_revision = 1, channel = null } = {}) {
    if (!result_id) return false;
    const rec = this.store.get(deliveryResultRecords, this.deliveryKey(user_id, result_id, result_revision));
    if (!rec) return false;
    if (rec.displayed_at || rec.confirmed_at) return true;
    if (channel) return (rec.deliveries || []).some(d => d.channel === channel && d.status === 'delivered');
    return Boolean(rec.delivered_at);
  }

  listUndisplayedResults({ user_id = 'user', room_id = null } = {}) {
    const all = this.store.list(deliveryResultRecords)
      .filter(r => r.user_id === user_id && (!room_id || r.room_id === room_id));
    // Keep only the latest revision per result_id
    const latestById = new Map();
    for (const r of all) {
      const prev = latestById.get(r.result_id);
      if (!prev || (r.result_revision || 1) > (prev.result_revision || 1)) {
        latestById.set(r.result_id, r);
      }
    }
    return [...latestById.values()]
      .filter(r => !r.displayed_at && !r.confirmed_at)
      .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  }

  // ==================== 7. External Source Subscriptions (Zero-Token Diff) ====================

  upsertSubscription(input = {}) {
    const sourceId = cleanShort(input.source_id || '', 120);
    if (!sourceId) reject('invalid_subscription', 'source_id is required');
    const nowIso = new Date().toISOString();
    const id = input.id || keyOf('sub', sourceId);
    const existing = this.store.get(subscriptionRecords, id);
    return this.store.save(subscriptionRecords, {
      id,
      source_id: sourceId,
      source_type: input.source_type || existing?.source_type || 'model_catalog',
      room_id: input.room_id ?? existing?.room_id ?? null,
      mandate_id: input.mandate_id ?? existing?.mandate_id ?? null,
      cursor: input.cursor !== undefined ? input.cursor : (existing?.cursor ?? null),
      item_versions: input.item_versions && typeof input.item_versions === 'object'
        ? input.item_versions
        : (existing?.item_versions || {}),
      baseline_established: input.baseline_established ?? existing?.baseline_established ?? false,
      last_success_at: input.last_success_at ?? existing?.last_success_at ?? null,
      next_check_at: input.next_check_at ?? existing?.next_check_at ?? nowIso,
      interval_minutes: Number.isSafeInteger(input.interval_minutes) ? Math.max(5, Math.min(10080, input.interval_minutes)) : (existing?.interval_minutes || 60),
      backoff_minutes: Number.isSafeInteger(input.backoff_minutes) ? input.backoff_minutes : (existing?.backoff_minutes || 0),
      failure_count: Number.isSafeInteger(input.failure_count) ? input.failure_count : (existing?.failure_count || 0),
      last_error: input.last_error !== undefined ? input.last_error : (existing?.last_error || null),
      invalidation_conditions: Array.isArray(input.invalidation_conditions) ? input.invalidation_conditions : (existing?.invalidation_conditions || []),
      enabled: input.enabled !== undefined ? Boolean(input.enabled) : (existing?.enabled !== false),
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
    });
  }

  listDueSubscriptions(nowMs = Date.now()) {
    return this.store.list(subscriptionRecords).filter(sub => {
      if (!sub.enabled) return false;
      const due = sub.next_check_at ? Date.parse(sub.next_check_at) : 0;
      return !due || due <= nowMs;
    });
  }

  /**
   * Apply a polled batch of items to a subscription:
   * - First run establishes baseline (no false wakeups).
   * - Unchanged/reposted/duplicate item versions return changed: [] (zero LLM calls).
   */
  applySubscriptionPoll(subId, items = [], { nowMs = Date.now(), cursor = undefined } = {}) {
    const nowIso = new Date(nowMs).toISOString();
    return this.store.transaction(() => {
      const sub = this.store.get(subscriptionRecords, subId);
      if (!sub) return { changed: [], baseline: false };
      const prevVersions = { ...(sub.item_versions || {}) };
      const nextVersions = { ...prevVersions };
      const changed = [];
      for (const item of items) {
        const key = String(item?.id || '').trim();
        const ver = String(item?.version ?? item?.fingerprint ?? '1').trim();
        if (!key) continue;
        if (prevVersions[key] !== ver) {
          nextVersions[key] = ver;
          if (sub.baseline_established) changed.push({ id: key, version: ver, prev_version: prevVersions[key] ?? null, item });
        }
      }
      const nextCheckAt = new Date(nowMs + (sub.interval_minutes || 60) * 60_000).toISOString();
      this.store.save(subscriptionRecords, {
        id: sub.id,
        item_versions: nextVersions,
        baseline_established: true,
        ...(cursor !== undefined ? { cursor } : {}),
        last_success_at: nowIso,
        next_check_at: nextCheckAt,
        backoff_minutes: 0,
        failure_count: 0,
        last_error: null,
        updated_at: nowIso,
      });
      return { changed, baseline: !sub.baseline_established };
    });
  }

  recordSubscriptionFailure(subId, errorMsg, { nowMs = Date.now() } = {}) {
    const nowIso = new Date(nowMs).toISOString();
    return this.store.transaction(() => {
      const sub = this.store.get(subscriptionRecords, subId);
      if (!sub) return null;
      const failures = (sub.failure_count || 0) + 1;
      const backoff = Math.min(360, (sub.interval_minutes || 60) * Math.pow(2, Math.min(4, failures - 1)));
      return this.store.save(subscriptionRecords, {
        id: sub.id,
        failure_count: failures,
        backoff_minutes: backoff,
        next_check_at: new Date(nowMs + backoff * 60_000).toISOString(),
        last_error: cleanShort(errorMsg || 'poll_failed', 220),
        updated_at: nowIso,
      });
    });
  }
}
