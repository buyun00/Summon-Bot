import { keyOf } from './contract.mjs';
import { claimRecords, workCaseRecords, openQuestionRecords, decisionRecords, mandateRecords, deliveryResultRecords, subscriptionRecords, followUpActionRecords, cursorRecords, discoverySignalRecords, experimentRecords, cleanShort, buildFtsTokens } from './cognition-evidence.mjs';
import * as workCases from './cognition-work-cases.mjs';
import * as claims from './cognition-claims.mjs';
import * as decisions from './cognition-decisions.mjs';
import * as mandates from './cognition-mandates.mjs';
import * as results from './cognition-results.mjs';
import * as actions from './cognition-actions.mjs';

export {
  claimRecords, workCaseRecords, openQuestionRecords, decisionRecords,
  mandateRecords, deliveryResultRecords, subscriptionRecords, gateVerificationCacheRecords,
  followUpActionRecords, cursorRecords, discoverySignalRecords, experimentRecords,
  CLAIM_TYPES, CLAIM_STATUSES, MANDATE_STATUSES, INDEPENDENT_EVIDENCE_KINDS,
  redactText, cleanShort, buildFtsTokens, normalizeIndependentEvidence,
  decayWeight, computeBayesianPreference,
} from './cognition-evidence.mjs';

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
      CREATE INDEX IF NOT EXISTS cognition_actions_status ON records (json_extract(data,'$.status'), json_extract(data,'$.next_run_at')) WHERE kind='${followUpActionRecords}';
      CREATE INDEX IF NOT EXISTS cognition_actions_target ON records (json_extract(data,'$.target_id'), json_extract(data,'$.decision_id')) WHERE kind='${followUpActionRecords}';
      CREATE INDEX IF NOT EXISTS discovery_signals_updated ON records (updated_at) WHERE kind='${discoverySignalRecords}';
      CREATE INDEX IF NOT EXISTS autonomous_experiments_status ON records (json_extract(data,'$.status'), json_extract(data,'$.mandate_id')) WHERE kind='${experimentRecords}';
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
        'SELECT record_id, record_kind, room_id, visibility, learned_at, bm25(cognition_fts) AS rank FROM cognition_fts WHERE cognition_fts MATCH ? ORDER BY rank LIMIT ? OFFSET ?'
      );
    } catch {
      this.ftsAvailable = false;
    }
  }

  _upsertFts({ record_id, record_kind, room_id = '', visibility = 'shared_signal', learned_at = '', tags = [], body = '' }) {
    if (!this.ftsAvailable || !record_id || !record_kind) return false;
    try {
      this._ftsDelete.run(String(record_id), String(record_kind));
      const cleanTags = Array.isArray(tags) ? tags.map(t => cleanShort(String(t), 64)).filter(Boolean).join(' ') : cleanShort(String(tags || ''), 240);
      const tokenBody = buildFtsTokens(body);
      const tokenTags = buildFtsTokens(cleanTags);
      if (!tokenBody && !tokenTags) return false;
      this._ftsInsert.run(
        String(record_id),
        String(record_kind),
        room_id ? String(room_id) : '',
        visibility || 'shared_signal',
        learned_at || '',
        tokenTags,
        tokenBody,
      );
      return true;
    } catch {
      if (this._inRebuild) this._rebuildErrors = (this._rebuildErrors || 0) + 1;
      return false;
    }
  }

  _removeFts(recordId, recordKind) {
    if (!this.ftsAvailable || !recordId || !recordKind) return;
    try {
      this._ftsDelete.run(String(recordId), String(recordKind));
    } catch {}
  }

  _buildFtsMatchExpr(query) {
    const tokens = [...new Set(
      buildFtsTokens(query)
        .split(/\s+/)
        .map(t => t.replace(/["'*():^]/g, '').trim())
        .filter(t => t.length >= 2),
    )];
    if (!tokens.length) return '';
    return tokens.map(t => `"${t}"`).join(' OR ');
  }

  searchFtsBatch(query, { offset = 0, limit = 100, kinds = null, roomId = null } = {}) {
    this.lastFtsError = null;
    if (!this.ftsAvailable) return [];
    const matchExpr = this._buildFtsMatchExpr(query);
    if (!matchExpr) return [];
    const safeLimit = Math.max(1, Math.min(500, Number(limit) || 100));
    const safeOffset = Math.max(0, Number(offset) || 0);
    try {
      const clauses = ['cognition_fts MATCH ?'];
      const params = [matchExpr];
      if (Array.isArray(kinds) && kinds.length) {
        clauses.push(`record_kind IN (${kinds.map(() => '?').join(',')})`);
        params.push(...kinds);
      }
      if (typeof roomId === 'string' && roomId.trim()) {
        clauses.push('room_id = ?');
        params.push(roomId.trim());
      }
      if (clauses.length === 1) {
        return this._ftsQuery.all(matchExpr, safeLimit, safeOffset);
      }
      return this.store.db.prepare(
        `SELECT record_id, record_kind, room_id, visibility, learned_at, bm25(cognition_fts) AS rank
         FROM cognition_fts WHERE ${clauses.join(' AND ')}
         ORDER BY rank LIMIT ? OFFSET ?`,
      ).all(...params, safeLimit, safeOffset);
    } catch (err) {
      this.lastFtsError = String(err?.message || 'fts_query_error');
      return [];
    }
  }

  searchFts(query, { limit = 100, offset = 0, kinds = null, roomId = null } = {}) {
    return this.searchFtsBatch(query, { limit, offset, kinds, roomId });
  }

  indexMessage(msg) {
    if (!msg?.id || !msg.roomId) return;
    if (msg.card?.private_to_user || msg.excludeFromContext) {
      this._removeFts(msg.id, 'messages');
      return;
    }
    const room = this.store.get('rooms', msg.roomId);
    if (!room || room.mode === 'direct') {
      this._removeFts(msg.id, 'messages');
      return;
    }
    const body = `${msg.content || ''} ${msg.details || ''} ${(msg.attachments || []).map(a => a?.name || '').join(' ')}`.trim();
    if (!body) return;
    this._upsertFts({
      record_id: msg.id,
      record_kind: 'messages',
      room_id: msg.roomId,
      visibility: 'shared_signal',
      learned_at: msg.createdAt || '',
      tags: [room.name || '', msg.senderName || msg.senderId || ''].filter(Boolean),
      body,
    });
  }

  indexFile(file) {
    if (!file?.id) return;
    if (file.space?.kind !== 'room') {
      this._removeFts(file.id, 'platform-files');
      return;
    }
    const room = this.store.get('rooms', file.space.id);
    if (!room || room.mode === 'direct') {
      this._removeFts(file.id, 'platform-files');
      return;
    }
    const textPreview = typeof file.content === 'string' && file.content.length <= 16_000 ? file.content : '';
    this._upsertFts({
      record_id: file.id,
      record_kind: 'platform-files',
      room_id: file.space.id,
      visibility: 'shared_signal',
      learned_at: file.updatedAt || file.createdAt || '',
      tags: [room.name || '', file.path || ''].filter(Boolean),
      body: `${file.path || ''} ${textPreview}`.trim(),
    });
  }

  indexReceiptEvent(event) {
    if (!event?.id || event.result_access === 'revoked') {
      if (event?.id) this._removeFts(event.id, 'platform-events');
      return;
    }
    if (!['call.receipt', 'work.tool'].includes(event.type)) return;
    const roomId = event.roomId || event.origin_room?.id || (event.space?.kind === 'room' ? event.space.id : null);
    if (!roomId) return;
    const room = this.store.get('rooms', roomId);
    if (!room || room.mode === 'direct') return;
    const out = event.result?.output;
    const outText = typeof out === 'string' ? out : (out?.text || out?.stdout || '');
    const body = `${event.result?.summary || ''} ${event.text || ''} ${event.result?.error || ''} ${typeof outText === 'string' ? outText.slice(0, 8000) : ''}`.trim();
    if (!body) return;
    this._upsertFts({
      record_id: event.id,
      record_kind: 'platform-events',
      room_id: roomId,
      visibility: 'shared_signal',
      learned_at: event.time || '',
      tags: [event.type, event.status || '', room.name || ''].filter(Boolean),
      body,
    });
  }

  indexVisualNote(rec) {
    if (!rec?.id || !this.ftsAvailable) return;
    // Remove legacy merged row and any previous per-inspection rows for this asset before re-indexing.
    try {
      this.store.db.prepare(
        `DELETE FROM cognition_fts WHERE record_kind = 'visual-shelf' AND (record_id = ? OR record_id LIKE ?)`,
      ).run(String(rec.id), `${String(rec.id)}::%`);
    } catch {
      if (this._inRebuild) this._rebuildErrors = (this._rebuildErrors || 0) + 1;
    }
    const inspections = Array.isArray(rec.inspections) ? rec.inspections : [];
    for (let idx = 0; idx < inspections.length; idx++) {
      const entry = inspections[idx];
      if (!entry || (!entry.verdict && !entry.question)) continue;
      if (entry.room_id) {
        const room = this.store.get('rooms', entry.room_id);
        if (room && room.mode === 'direct') continue;
      }
      const insId = entry.inspection_id || entry.id || String(idx);
      const body = `${entry.question || ''} ${entry.verdict || ''} ${(entry.target_refs || []).map(r => r.path || r.id || '').join(' ')}`.trim();
      if (!body) continue;
      this._upsertFts({
        record_id: `${rec.id}::${insId}`,
        record_kind: 'visual-shelf',
        room_id: entry.room_id || '',
        visibility: 'shared_signal',
        learned_at: entry.inspected_at || rec.last_inspected_at || rec.updated_at || '',
        tags: ['visual', rec.ref?.path || rec.ref?.id || ''].filter(Boolean),
        body,
      });
    }
  }

  rebuildFtsIndex() {
    if (!this.ftsAvailable) {
      return { ok: false, indexed: 0, errors: 0, fts_available: false };
    }
    let count = 0;
    this._inRebuild = true;
    this._rebuildErrors = 0;
    try {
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
        for (const msg of this.store.list('messages')) {
          this.indexMessage(msg);
          count++;
        }
        for (const file of this.store.list('platform-files')) {
          this.indexFile(file);
          count++;
        }
        for (const ev of this.store.list('platform-events')) {
          if (['call.receipt', 'work.tool'].includes(ev.type)) {
            this.indexReceiptEvent(ev);
            count++;
          }
        }
        for (const vn of this.store.list('visual-shelf')) {
          this.indexVisualNote(vn);
          count++;
        }
      });
      const errors = this._rebuildErrors || 0;
      return { ok: errors === 0, indexed: count, errors, fts_available: true };
    } finally {
      this._inRebuild = false;
      this._rebuildErrors = 0;
    }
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
      visibility: claim.visibility || 'shared_signal',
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
    const isStandalonePrivate = wc.private_work === true || wc.explicit_private === true || wc.private_to_user === true || (
      !wc.task_id && Array.isArray(wc.session_ids) && wc.session_ids.length === 1
      && this.store.get('platform-sessions', wc.session_ids[0])?.private_work === true
    );
    if (isStandalonePrivate) {
      this._removeFts(wc.id, workCaseRecords);
      return;
    }
    const reqText = wc.original_request_snapshot?.text || '';
    const constraintText = (wc.active_constraints || []).map(c => c.text || c).join(' ');
    const feedbackText = (wc.user_feedback || []).map(f => f.summary || '').join(' ');
    const rejectionText = (wc.rejected_versions || []).map(rv => `${rv.chosen_direction || ''} ${rv.rejection_reason || ''} ${rv.follow_up_change || ''}`).join(' ');
    this._upsertFts({
      record_id: wc.id,
      record_kind: workCaseRecords,
      room_id: wc.room_id || '',
      visibility: wc.visibility || 'shared_signal',
      learned_at: wc.archived_at || wc.updated_at || wc.created_at || '',
      tags: [...(wc.capability_tags || []), wc.terminal_status || '', wc.usability_status || ''].filter(Boolean),
      body: `${wc.title || ''} ${wc.done_criteria || ''} ${reqText} ${constraintText} ${feedbackText} ${rejectionText}`,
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
      visibility: q.visibility || 'shared_signal',
      learned_at: q.created_at || '',
      tags: [...(q.capability_tags || []), q.status || ''].filter(Boolean),
      body: `${q.decision_impact || ''} ${q.unresolved_reason || ''}`,
    });
  }

  workCaseIdForGoal(goalId) {
    return `wc_${String(goalId)}`;
  }

  getWorkCase(goalOrCaseId) {
    return workCases.getWorkCase(this, goalOrCaseId);
  }

  listWorkCases(input = {}) {
    return workCases.listWorkCases(this, input);
  }

  syncTaskOutcomeToWorkCase(task, options = {}) {
    return workCases.syncTaskOutcomeToWorkCase(this, task, options);
  }

  recordEngineTurnReceipt(session, callId, facts = {}) {
    return workCases.recordEngineTurnReceipt(this, session, callId, facts);
  }

  recordWorkCaseFeedback(goalOrCaseId, options = {}) {
    return workCases.recordWorkCaseFeedback(this, goalOrCaseId, options);
  }

  upsertClaim(input = {}) {
    return claims.upsertClaim(this, input);
  }

  getClaim(id) {
    return claims.getClaim(this, id);
  }

  listClaims(input = {}) {
    return claims.listClaims(this, input);
  }

  invalidateByEvidence(sourceKind, sourceId, options = {}) {
    return claims.invalidateByEvidence(this, sourceKind, sourceId, options);
  }

  invalidateRoomData(roomId, options = {}) {
    return claims.invalidateRoomData(this, roomId, options);
  }

  upsertOpenQuestion(input = {}) {
    return decisions.upsertOpenQuestion(this, input);
  }

  resolveOpenQuestion(id, options = {}) {
    return decisions.resolveOpenQuestion(this, id, options);
  }

  getOpenQuestion(id) {
    return id ? (this.store.get(openQuestionRecords, id) || null) : null;
  }

  listOpenQuestions(input = {}) {
    return decisions.listOpenQuestions(this, input);
  }

  recordDecision(input = {}) {
    return decisions.recordDecision(this, input);
  }

  recordDecisionOutcome(decisionId, options = {}) {
    return decisions.recordDecisionOutcome(this, decisionId, options);
  }

  recordDecisionBehavioralFact(decisionId, fact = {}) {
    return decisions.recordDecisionBehavioralFact(this, decisionId, fact);
  }

  getDecision(decisionId) {
    return decisionId ? (this.store.get(decisionRecords, decisionId) || null) : null;
  }

  listDecisions(input = {}) {
    return decisions.listDecisions(this, input);
  }

  hasCompletedShadow(problemId, evidenceVersion = 1) {
    return decisions.hasCompletedShadow(this, problemId, evidenceVersion);
  }

  recordProposalDecision(input = {}) {
    return decisions.recordProposalDecision(this, input);
  }

  addDecisionObjection(decisionIdOrInput, input = {}) {
    return decisions.addDecisionObjection(this, decisionIdOrInput, input);
  }

  addDecisionFeedback(decisionId, input = {}) {
    return decisions.addDecisionFeedback(this, decisionId, input);
  }

  reopenDecisionsForGoal(input = {}) {
    return decisions.reopenDecisionsForGoal(this, input);
  }

  checkExecutionProposalBoundary(input = {}) {
    return decisions.checkExecutionProposalBoundary(this, input);
  }

  createMandateDraft(input = {}, actor = { kind: 'user', id: 'user' }) {
    return mandates.createMandateDraft(this, input, actor);
  }

  getMandate(id) {
    return mandates.getMandate(this, id);
  }

  setMandateCardMessage(mandateId, messageId) {
    return mandates.setMandateCardMessage(this, mandateId, messageId);
  }

  listMandates(input = {}) {
    return mandates.listMandates(this, input);
  }

  confirmMandate(mandateId, options = {}) {
    return mandates.confirmMandate(this, mandateId, options);
  }

  pauseMandate(mandateId, options = {}) {
    return mandates.pauseMandate(this, mandateId, options);
  }

  resumeMandate(mandateId, options = {}) {
    return mandates.resumeMandate(this, mandateId, options);
  }

  revokeMandate(mandateId, options = {}) {
    return mandates.revokeMandate(this, mandateId, options);
  }

  checkMandateAuthority(mandateId, options = {}) {
    return mandates.checkMandateAuthority(this, mandateId, options);
  }

  recordMandateRun(mandateId, options = {}) {
    return mandates.recordMandateRun(this, mandateId, options);
  }

  deliveryKey(userId, resultId, resultRevision) {
    return keyOf('res', userId || 'user', resultId, `v${resultRevision || 1}`);
  }

  registerDeliveryResult(input) {
    return results.registerDeliveryResult(this, input);
  }

  recordClientVisibilitySnapshot(input = {}) {
    return results.recordClientVisibilitySnapshot(this, input);
  }

  markResultConfirmed(input = {}) {
    return results.markResultConfirmed(this, input);
  }

  hasDeliveredOrDisplayed(input = {}) {
    return results.hasDeliveredOrDisplayed(this, input);
  }

  listUndisplayedResults(input = {}) {
    return results.listUndisplayedResults(this, input);
  }

  upsertSubscription(input = {}) {
    return results.upsertSubscription(this, input);
  }

  listDueSubscriptions(nowMs = Date.now(), options = {}) {
    return results.listDueSubscriptions(this, nowMs, options);
  }

  applySubscriptionPoll(subId, items = [], options = {}) {
    return results.applySubscriptionPoll(this, subId, items, options);
  }

  recordSubscriptionFailure(subId, errorMsg, options = {}) {
    return results.recordSubscriptionFailure(this, subId, errorMsg, options);
  }

  listSubscriptions(input = {}) {
    return results.listSubscriptions(this, input);
  }

  removeSubscription(subId) {
    return results.removeSubscription(this, subId);
  }

  upsertFollowUpAction(input = {}) {
    return actions.upsertFollowUpAction(this, input);
  }

  getFollowUpAction(id) {
    return actions.getFollowUpAction(this, id);
  }

  listFollowUpActions(input = {}) {
    return actions.listFollowUpActions(this, input);
  }

  claimFollowUpAction(id, ownerId, options = {}) {
    return actions.claimFollowUpAction(this, id, ownerId, options);
  }

  updateFollowUpAction(id, patch = {}) {
    return actions.updateFollowUpAction(this, id, patch);
  }

  cancelFollowUpActionsFor(input = {}) {
    return actions.cancelFollowUpActionsFor(this, input);
  }

  recoverFollowUpActionsOnStartup(options = {}) {
    return actions.recoverFollowUpActionsOnStartup(this, {
      getMandate: id => this.getMandate(id),
      ...options,
    });
  }

  getCursor(key) {
    return actions.getCursor(this, key);
  }

  saveCursor(key, patch = {}) {
    return actions.saveCursor(this, key, patch);
  }

  noteDiscoverySignal(input = {}) {
    return actions.noteDiscoverySignal(this, input);
  }

  listDiscoverySignals(input = {}) {
    return actions.listDiscoverySignals(this, input);
  }
}
