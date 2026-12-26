import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { reject } from './contract.mjs';
import { mandateRecords, redactText, cleanShort } from './cognition-evidence.mjs';

export function createMandateDraft(cognition, input = {}, actor = { kind: 'user', id: 'user' }) {
  const title = cleanShort(input.title || '', 120);
  if (!title) reject('invalid_mandate', 'Mandate title is required');
  const nowIso = new Date().toISOString();
  const id = input.mandate_id || `mnd_${randomUUID().slice(0, 12)}`;
  const experimentOnly = input.scope?.experiment_only !== false;
  // Optional limits: null means unlimited unless the user explicitly requested a bound.
  const validUntil = input.valid_until && Number.isFinite(Date.parse(input.valid_until))
    ? new Date(Date.parse(input.valid_until)).toISOString()
    : null;
  const rawFreq = input.frequency_limit && typeof input.frequency_limit === 'object' ? input.frequency_limit : null;
  const frequencyLimit = rawFreq && (
    (Number.isSafeInteger(rawFreq.max_per_period) && rawFreq.max_per_period >= 1)
    || (Number.isSafeInteger(rawFreq.period_hours) && rawFreq.period_hours >= 1)
  )
    ? {
        max_per_period: Number.isSafeInteger(rawFreq.max_per_period) && rawFreq.max_per_period >= 1 ? rawFreq.max_per_period : 1,
        period_hours: Number.isSafeInteger(rawFreq.period_hours) && rawFreq.period_hours >= 1 ? rawFreq.period_hours : 168,
      }
    : null;
  const durationLimitMinutes = Number.isSafeInteger(input.duration_limit_minutes) && input.duration_limit_minutes >= 5
    ? input.duration_limit_minutes
    : null;
  const supersedesRaw = [
    ...(typeof input.supersedes_mandate_id === 'string' && input.supersedes_mandate_id.trim() ? [input.supersedes_mandate_id.trim()] : []),
    ...(Array.isArray(input.supersedes_mandate_ids) ? input.supersedes_mandate_ids.map(v => String(v || '').trim()).filter(Boolean) : []),
  ];
  const supersedesMandateIds = [...new Set(supersedesRaw)].filter(sid => sid !== id);
  const rec = cognition.store.save(mandateRecords, {
    id,
    mandate_id: id,
    version: 1,
    title,
    summary: redactText(input.summary || title, 4000),
    granter: 'user',
    created_by: actor,
    source_message_id: input.source_message_id || null,
    source_card_message_id: input.source_card_message_id || null,
    room_id: input.room_id || null,
    ...(supersedesMandateIds.length ? { supersedes_mandate_ids: supersedesMandateIds } : {}),
    scope: {
      rooms: Array.isArray(input.scope?.rooms) ? input.scope.rooms : [],
      projects: Array.isArray(input.scope?.projects) ? input.scope.projects : [],
      workspaces: Array.isArray(input.scope?.workspaces) ? input.scope.workspaces : [],
      experiment_only: experimentOnly,
    },
    allowed_actions: Array.isArray(input.allowed_actions) && input.allowed_actions.length
      ? input.allowed_actions
      : (experimentOnly ? ['discover', 'local_experiment', 'evaluate'] : ['discover', 'execute', 'evaluate']),
    forbidden_actions: Array.isArray(input.forbidden_actions) && input.forbidden_actions.length
      ? input.forbidden_actions
      : (experimentOnly ? ['modify_prod_project', 'publish', 'push_remote', 'extra_billing'] : ['extra_billing']),
    resources: {
      engines: Array.isArray(input.resources?.engines) ? input.resources.engines : [],
      yield_to_foreground: input.resources?.yield_to_foreground !== false,
      max_cost_usd: Number.isFinite(Number(input.resources?.max_cost_usd)) ? Math.max(0, Number(input.resources.max_cost_usd)) : 0,
      max_concurrency: Number.isSafeInteger(Number(input.resources?.max_concurrency)) && Number(input.resources.max_concurrency) >= 1
        ? Math.min(8, Number(input.resources.max_concurrency))
        : 1,
    },
    frequency_limit: frequencyLimit,
    duration_limit_minutes: durationLimitMinutes,
    delivery_target: input.delivery_target || 'summon_hub',
    valid_from: input.valid_from || nowIso,
    valid_until: validUntil,
    revocation_rule: cleanShort(input.revocation_rule || '用户随时可暂停或撤销，立即生效并回收在途实验', 400),
    status: actor?.kind === 'user' && input.activate === true ? 'active' : 'draft',
    confirmed_at: actor?.kind === 'user' && input.activate === true ? nowIso : null,
    usage_ledger: { runs: [], total_runs: 0, total_minutes: 0, total_cost_usd: 0 },
    created_at: nowIso,
    updated_at: nowIso,
  });
  cognition.emit('mandate', { action: 'created', id: rec.id, status: rec.status });
  return rec;
}

export function getMandate(cognition, id) {
  return id ? (cognition.store.get(mandateRecords, id) || null) : null;
}

export function setMandateCardMessage(cognition, mandateId, messageId) {
  if (!mandateId || !messageId) return null;
  const current = cognition.store.get(mandateRecords, mandateId);
  if (!current) return null;
  return cognition.store.save(mandateRecords, {
    id: current.id,
    source_card_message_id: String(messageId),
    updated_at: new Date().toISOString(),
  });
}

export function listMandates(cognition, { status = null, room_id = null } = {}) {
  const nowMs = Date.now();
  return cognition.store.list(mandateRecords)
    .map(m => (m.status === 'active' && m.valid_until && Date.parse(m.valid_until) <= nowMs ? { ...m, status: 'expired' } : m))
    .filter(m => (!status || m.status === status) && (!room_id || !m.room_id || m.room_id === room_id))
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
}

export function confirmMandate(cognition, mandateId, { version = null, actor = { kind: 'user', id: 'user' }, source_message_id = null } = {}) {
  if (actor?.kind !== 'user') reject('mandate_forbidden', 'Only the user can confirm a standing mandate', 403);
  const nowIso = new Date().toISOString();
  const saved = cognition.store.transaction(() => {
    const current = cognition.store.get(mandateRecords, mandateId);
    if (!current) reject('mandate_not_found', `Mandate not found: ${mandateId}`, 404);
    if (version !== null && version !== undefined && current.version !== Number(version)) {
      reject('mandate_stale', 'Mandate version does not match the version shown to the user', 409, { version: current.version });
    }
    if (['revoked', 'expired', 'superseded'].includes(current.status)) {
      reject('mandate_closed', `Mandate is already ${current.status} and cannot be reactivated`, 409);
    }
    if (current.valid_until && Date.parse(current.valid_until) <= Date.now()) {
      cognition.store.save(mandateRecords, { id: current.id, status: 'expired', updated_at: nowIso });
      reject('mandate_expired', 'Mandate has expired', 409);
    }
    const supersededIds = Array.isArray(current.supersedes_mandate_ids) ? current.supersedes_mandate_ids : [];
    for (const oldId of supersededIds) {
      if (!oldId || oldId === current.id) continue;
      const oldRec = cognition.store.get(mandateRecords, oldId);
      if (oldRec && ['draft', 'active', 'paused'].includes(oldRec.status)) {
        cognition.store.save(mandateRecords, {
          id: oldRec.id,
          status: 'superseded',
          superseded_by: current.id,
          superseded_at: nowIso,
          version: (oldRec.version || 1) + 1,
          updated_at: nowIso,
        });
        if (oldRec.source_card_message_id) {
          const oldMsg = cognition.store.get('messages', oldRec.source_card_message_id);
          if (oldMsg?.card) {
            cognition.store.save('messages', {
              id: oldMsg.id,
              card: { ...oldMsg.card, status: 'revoked', superseded: true, status_label: '已由新版委托替代', acted_at: nowIso },
            });
          }
        }
      }
    }
    return cognition.store.save(mandateRecords, {
      id: current.id,
      status: 'active',
      confirmed_at: nowIso,
      confirmed_by: actor,
      ...(source_message_id ? { confirmed_message_id: source_message_id } : {}),
      version: current.version + 1,
      updated_at: nowIso,
    });
  });
  cognition.emit('mandate', { action: 'confirmed', id: saved.id, version: saved.version });
  return saved;
}

export function pauseMandate(cognition, mandateId, { actor = { kind: 'user', id: 'user' }, reason = 'paused_by_user' } = {}) {
  const nowIso = new Date().toISOString();
  const saved = cognition.store.transaction(() => {
    const current = cognition.store.get(mandateRecords, mandateId);
    if (!current) reject('mandate_not_found', `Mandate not found: ${mandateId}`, 404);
    if (['revoked', 'expired', 'superseded'].includes(current.status)) {
      reject('mandate_closed', `Mandate is already ${current.status} and cannot be paused`, 409);
    }
    return cognition.store.save(mandateRecords, {
      id: current.id,
      status: 'paused',
      paused_reason: cleanShort(reason, 180),
      paused_by: actor,
      paused_at: nowIso,
      version: (current.version || 1) + 1,
      updated_at: nowIso,
    });
  });
  cognition.emit('mandate', { action: 'paused', id: saved.id });
  return saved;
}

export function resumeMandate(cognition, mandateId, { version = null, actor = { kind: 'user', id: 'user' } } = {}) {
  if (actor?.kind !== 'user') reject('mandate_forbidden', 'Only the user can resume a paused mandate', 403);
  const nowIso = new Date().toISOString();
  const saved = cognition.store.transaction(() => {
    const current = cognition.store.get(mandateRecords, mandateId);
    if (!current) reject('mandate_not_found', `Mandate not found: ${mandateId}`, 404);
    if (current.status !== 'paused') reject('mandate_not_paused', `Mandate is ${current.status}, not paused`, 409);
    if (version !== null && version !== undefined && current.version !== Number(version)) {
      reject('mandate_stale', 'Mandate version mismatch', 409, { version: current.version });
    }
    if (current.valid_until && Date.parse(current.valid_until) <= Date.now()) {
      cognition.store.save(mandateRecords, { id: current.id, status: 'expired', updated_at: nowIso });
      reject('mandate_expired', 'Mandate has expired', 409);
    }
    return cognition.store.save(mandateRecords, {
      id: current.id,
      status: 'active',
      paused_reason: null,
      version: (current.version || 1) + 1,
      updated_at: nowIso,
    });
  });
  cognition.emit('mandate', { action: 'resumed', id: saved.id });
  return saved;
}

export function revokeMandate(cognition, mandateId, { actor = { kind: 'user', id: 'user' }, reason = 'revoked_by_user' } = {}) {
  const nowIso = new Date().toISOString();
  const saved = cognition.store.transaction(() => {
    const current = cognition.store.get(mandateRecords, mandateId);
    if (!current) reject('mandate_not_found', `Mandate not found: ${mandateId}`, 404);
    return cognition.store.save(mandateRecords, {
      id: current.id,
      status: 'revoked',
      revoked_reason: cleanShort(reason, 180),
      revoked_by: actor,
      revoked_at: nowIso,
      version: (current.version || 1) + 1,
      updated_at: nowIso,
    });
  });
  cognition.emit('mandate', { action: 'revoked', id: saved.id });
  return saved;
}

export function checkMandateAuthority(cognition, mandateId, {
  action = 'local_experiment',
  expectedVersion = null,
  engineId = null,
  roomId = null,
  workspaceId = null,
  workspacePath = null,
  resolveWorkspacePath = null,
  expectedExperimentWorkspace = null,
  experimentId = null,
  estimatedCostUsd = 0,
  reservedCostUsd = 0,
  activeRunCount = 0,
  isExtraBilling = false,
  experimentStartedAt = null,
  nowMs = Date.now(),
} = {}) {
  const mandate = cognition.getMandate(mandateId);
  if (!mandate) return { allowed: false, code: 'mandate_not_found', reason: 'Mandate not found' };
  if (mandate.status !== 'active') return { allowed: false, code: `mandate_${mandate.status}`, reason: `Mandate status is ${mandate.status}` };
  if (expectedVersion != null && mandate.version !== expectedVersion) {
    return { allowed: false, code: 'mandate_version_mismatch', reason: 'Mandate version changed since selection' };
  }
  if (mandate.valid_from && Date.parse(mandate.valid_from) > nowMs) {
    return { allowed: false, code: 'mandate_not_yet_valid', reason: 'Mandate is not yet effective' };
  }
  if (mandate.valid_until && Date.parse(mandate.valid_until) <= nowMs) {
    cognition.store.save(mandateRecords, { id: mandate.id, status: 'expired', updated_at: new Date(nowMs).toISOString() });
    return { allowed: false, code: 'mandate_expired', reason: 'Mandate has expired' };
  }
  if (action && Array.isArray(mandate.forbidden_actions) && mandate.forbidden_actions.includes(action)) {
    return { allowed: false, code: 'mandate_action_forbidden', reason: `Action "${action}" is explicitly forbidden by mandate` };
  }
  if (action && Array.isArray(mandate.allowed_actions) && mandate.allowed_actions.length && !mandate.allowed_actions.includes(action)) {
    return { allowed: false, code: 'mandate_action_not_allowed', reason: `Action "${action}" is outside mandate scope` };
  }
  if (engineId && Array.isArray(mandate.resources?.engines) && mandate.resources.engines.length && !mandate.resources.engines.includes(engineId)) {
    return { allowed: false, code: 'mandate_engine_not_allowed', reason: `Engine "${engineId}" is outside mandate resources` };
  }
  // Enforce room scope when the mandate restricts rooms (omitting roomId CANNOT bypass room restriction!)
  const allowedRooms = Array.isArray(mandate.scope?.rooms) && mandate.scope.rooms.length
    ? mandate.scope.rooms
    : (mandate.room_id ? [mandate.room_id] : []);
  if (allowedRooms.length) {
    if (!roomId) {
      return { allowed: false, code: 'mandate_room_required', reason: 'Mandate is restricted to specific room(s); roomId is required' };
    }
    if (!allowedRooms.includes(roomId)) {
      return { allowed: false, code: 'mandate_room_forbidden', reason: `Room "${roomId}" is outside mandate scope` };
    }
  }
  // Enforce workspace isolation strictly against exact experiment directory or explicitly allowed workspaces
  // (supporting both workspace IDs like "ws-summon-repo" and normalized filesystem paths).
  if (workspacePath || workspaceId) {
    const normPath = workspacePath ? resolve(String(workspacePath)).toLowerCase() : '';
    const allowedWorkspaces = Array.isArray(mandate.scope?.workspaces) ? mandate.scope.workspaces.filter(Boolean) : [];
    const exactExperimentDir = expectedExperimentWorkspace && normPath
      ? normPath === resolve(String(expectedExperimentWorkspace)).toLowerCase()
      : false;
    const inExperimentDir = exactExperimentDir;
    if (expectedExperimentWorkspace && !exactExperimentDir) {
      return { allowed: false, code: 'mandate_workspace_forbidden', reason: `Workspace "${workspacePath}" does not match prepared experiment directory` };
    }
    if (mandate.scope?.experiment_only !== false && !inExperimentDir && !allowedWorkspaces.length) {
      return { allowed: false, code: 'mandate_workspace_forbidden', reason: 'Mandate restricts writes to isolated experiment directories' };
    }
    if (allowedWorkspaces.length && !inExperimentDir) {
      const permitted = allowedWorkspaces.some(entry => {
        const raw = String(entry).trim();
        if (!raw) return false;
        if (workspaceId && raw === workspaceId) return true;
        const resolvedFromId = typeof resolveWorkspacePath === 'function' ? resolveWorkspacePath(raw) : null;
        const candidatePath = resolvedFromId || raw;
        if (!normPath) return false;
        const normRoot = resolve(String(candidatePath)).toLowerCase();
        return normPath === normRoot || normPath.startsWith(normRoot + '\\') || normPath.startsWith(normRoot + '/');
      });
      if (!permitted) {
        return { allowed: false, code: 'mandate_workspace_forbidden', reason: `Workspace "${workspacePath || workspaceId}" is outside mandate scope` };
      }
    }
  }
  // Enforce cost cap & extra-billing prohibition (Section 5.3)
  const maxCostUsd = Number.isFinite(Number(mandate.resources?.max_cost_usd)) ? Math.max(0, Number(mandate.resources.max_cost_usd)) : 0;
  const forbidExtraBilling = Array.isArray(mandate.forbidden_actions) && mandate.forbidden_actions.includes('extra_billing');
  const estCost = Math.max(0, Number(estimatedCostUsd) || 0);
  const resCost = Math.max(0, Number(reservedCostUsd) || 0);
  if ((forbidExtraBilling || maxCostUsd === 0) && (isExtraBilling || estCost > 0)) {
    return { allowed: false, code: 'mandate_extra_billing_forbidden', reason: 'Mandate prohibits extra billing (max_cost_usd is 0 or extra_billing is forbidden)' };
  }
  if (maxCostUsd > 0) {
    const spentCost = Number(mandate.usage_ledger?.total_cost_usd || 0);
    if (spentCost + resCost + estCost > maxCostUsd) {
      return {
        allowed: false,
        code: 'mandate_cost_cap_exceeded',
        reason: `Mandate cost cap exceeded ($${(spentCost + resCost + estCost).toFixed(4)} > $${maxCostUsd.toFixed(2)})`,
      };
    }
  }
  // Check frequency, concurrency & elapsed duration (continuing an active experiment keeps original start time!)
  const runs = Array.isArray(mandate.usage_ledger?.runs) ? mandate.usage_ledger.runs : [];
  const matchingRun = experimentId ? runs.find(r => r.run_id === experimentId) : null;
  const continuingSameExperiment = Boolean(matchingRun && ['running', 'started'].includes(matchingRun.status));
  const startedIso = experimentStartedAt || matchingRun?.started_at || null;
  if (startedIso && Number(mandate.duration_limit_minutes) > 0) {
    const startedMs = Date.parse(startedIso);
    if (Number.isFinite(startedMs) && ((nowMs - startedMs) / 60_000) >= mandate.duration_limit_minutes) {
      return {
        allowed: false,
        code: 'mandate_duration_exceeded',
        reason: `Mandate experiment duration cap reached (${mandate.duration_limit_minutes}m from original start)`,
      };
    }
  }
  if (!continuingSameExperiment) {
    const maxConc = Number.isSafeInteger(mandate.resources?.max_concurrency) && mandate.resources.max_concurrency >= 1
      ? mandate.resources.max_concurrency
      : 1;
    if (Number(activeRunCount || 0) >= maxConc) {
      return {
        allowed: false,
        code: 'mandate_concurrency_exceeded',
        reason: `Mandate concurrency limit reached (${activeRunCount}/${maxConc})`,
      };
    }
    if (mandate.frequency_limit && Number(mandate.frequency_limit.max_per_period) >= 1 && Number(mandate.frequency_limit.period_hours) >= 1) {
      const periodMs = mandate.frequency_limit.period_hours * 3_600_000;
      const maxRuns = mandate.frequency_limit.max_per_period;
      const recentRuns = runs.filter(r => (
        !['prepared', 'cancelled_before_start'].includes(r.status)
        && (nowMs - Date.parse(r.started_at || 0)) < periodMs
      ));
      if (recentRuns.length >= maxRuns) {
        return { allowed: false, code: 'mandate_frequency_exhausted', reason: `Mandate frequency cap reached (${recentRuns.length}/${maxRuns} per ${mandate.frequency_limit.period_hours}h)` };
      }
    }
  }
  return { allowed: true, mandate };
}

export function recordMandateRun(cognition, mandateId, {
  run_id = randomUUID(),
  goal_id = null,
  decision_id = null,
  result_id = null,
  evaluation_verdict = null,
  duration_minutes = 0,
  cost_usd = 0,
  status = 'started',
  started_at = null,
  nowIso = new Date().toISOString(),
} = {}) {
  return cognition.store.transaction(() => {
    const current = cognition.store.get(mandateRecords, mandateId);
    if (!current) return null;
    const ledger = current.usage_ledger || { runs: [], total_runs: 0, total_minutes: 0, total_cost_usd: 0 };
    const runs = Array.isArray(ledger.runs) ? [...ledger.runs] : [];
    const idx = runs.findIndex(r => r.run_id === run_id);
    const nextMin = Math.max(0, Number(duration_minutes) || 0);
    const nextCost = Math.max(0, Number(cost_usd) || 0);
    if (idx >= 0) {
      const prev = runs[idx];
      const deltaMin = Math.max(0, nextMin - (Number(prev.duration_minutes) || 0));
      const deltaCost = Math.max(0, nextCost - (Number(prev.cost_usd) || 0));
      runs[idx] = {
        ...prev,
        status,
        ...(goal_id ? { goal_id } : {}),
        ...(decision_id ? { decision_id } : {}),
        ...(result_id ? { result_id } : {}),
        ...(evaluation_verdict ? { evaluation_verdict } : {}),
        duration_minutes: Math.max(Number(prev.duration_minutes) || 0, nextMin),
        cost_usd: Number(Math.max(Number(prev.cost_usd) || 0, nextCost).toFixed(6)),
        updated_at: nowIso,
      };
      return cognition.store.save(mandateRecords, {
        id: current.id,
        usage_ledger: {
          runs: runs.slice(-50),
          total_runs: ledger.total_runs,
          total_minutes: Number(((ledger.total_minutes || 0) + deltaMin).toFixed(2)),
          total_cost_usd: Number(((ledger.total_cost_usd || 0) + deltaCost).toFixed(6)),
        },
        updated_at: nowIso,
      });
    }
    runs.push({
      run_id,
      goal_id,
      ...(decision_id ? { decision_id } : {}),
      ...(result_id ? { result_id } : {}),
      ...(evaluation_verdict ? { evaluation_verdict } : {}),
      status,
      started_at: started_at || nowIso,
      duration_minutes: nextMin,
      cost_usd: Number(nextCost.toFixed(6)),
    });
    return cognition.store.save(mandateRecords, {
      id: current.id,
      usage_ledger: {
        runs: runs.slice(-50),
        total_runs: (ledger.total_runs || 0) + 1,
        total_minutes: Number(((ledger.total_minutes || 0) + nextMin).toFixed(2)),
        total_cost_usd: Number(((ledger.total_cost_usd || 0) + nextCost).toFixed(6)),
      },
      updated_at: nowIso,
    });
  });
}
