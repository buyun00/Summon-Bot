function parseFactPayload(message) {
  const raw = message?.content?.[0]?.text;
  if (typeof raw !== 'string' || !raw.startsWith('{')) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

const DELTA_SUFFIX = '_delta';

export const DELTA_FACT_TYPES = new Set([
  'origin_work_status',
  'room_tasks',
  'room_state_summary',
  'room_shared_results',
  'room_peer_activities',
  'workbench_live',
  'cognition_context',
  'active_tensions',
]);

export function isDeltaFactType(type) {
  return typeof type === 'string' && type.endsWith(DELTA_SUFFIX) && DELTA_FACT_TYPES.has(type.slice(0, -DELTA_SUFFIX.length));
}

export function baseFactTypeOf(type) {
  if (typeof type !== 'string') return null;
  if (DELTA_FACT_TYPES.has(type)) return type;
  if (isDeltaFactType(type)) return type.slice(0, -DELTA_SUFFIX.length);
  return null;
}

export function deltaGroupKey(parsed) {
  const base = baseFactTypeOf(parsed?.type);
  if (!base) return null;
  switch (base) {
    case 'origin_work_status':
      return `origin_work_status:${parsed.origin_room?.id ?? ''}:${parsed.origin_message_id ?? ''}`;
    case 'room_tasks':
      return `room_tasks:${parsed.room?.id ?? ''}`;
    case 'room_state_summary':
      return `room_state_summary:${parsed.room_id ?? ''}`;
    case 'room_shared_results':
      return `room_shared_results:${parsed.room ?? ''}`;
    case 'room_peer_activities':
      return `room_peer_activities:${parsed.room ?? ''}`;
    case 'workbench_live':
      return 'workbench_live';
    case 'cognition_context':
      return `cognition_context:${parsed.room_id ?? ''}`;
    case 'active_tensions':
      return 'active_tensions';
    default:
      return null;
  }
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (a == null || b == null || typeof a !== typeof b) return false;
  if (typeof a !== 'object') return false;
  const aArr = Array.isArray(a);
  const bArr = Array.isArray(b);
  if (aArr !== bArr) return false;
  if (aArr) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.hasOwn(b, k) || !deepEqual(a[k], b[k])) return false;
  }
  return true;
}

function cloneJson(val) {
  if (val == null || typeof val !== 'object') return val;
  try { return JSON.parse(JSON.stringify(val)); } catch { return val; }
}

function itemKeyOf(item, keySpec) {
  if (!item || typeof item !== 'object') return String(item ?? '');
  if (typeof keySpec === 'function') return String(keySpec(item));
  return String(item[keySpec] ?? '');
}

function diffObjectFields(prevObj, nextObj, idField, { nestedLists = null, ignoreKeys = null, normalizeFields = null } = {}) {
  const patch = {};
  let changed = false;
  const allKeys = new Set([...Object.keys(prevObj || {}), ...Object.keys(nextObj || {})]);
  for (const key of allKeys) {
    if (key === idField || ignoreKeys?.has(key)) continue;
    const prevVal = prevObj?.[key];
    const nextVal = nextObj?.[key];
    const norm = normalizeFields?.[key];
    const cmpPrev = norm ? norm(prevVal) : prevVal;
    const cmpNext = norm ? norm(nextVal) : nextVal;
    if (deepEqual(cmpPrev, cmpNext)) continue;
    if (nestedLists && nestedLists[key]) {
      const nestedDiff = diffKeyedList(prevVal || [], nextVal || [], nestedLists[key]);
      if (nestedDiff) {
        patch[`${key}_delta`] = nestedDiff;
        changed = true;
      }
      continue;
    }
    patch[key] = nextVal === undefined ? null : nextVal;
    changed = true;
  }
  if (!changed) return null;
  return { [idField]: nextObj[idField], ...patch };
}

function applyObjectPatch(prevObj, patchObj, idField, { nestedLists = null } = {}) {
  const next = { ...prevObj };
  for (const [key, val] of Object.entries(patchObj)) {
    if (key === idField) continue;
    if (nestedLists && key.endsWith('_delta')) {
      const baseKey = key.slice(0, -6);
      if (nestedLists[baseKey]) {
        next[baseKey] = applyKeyedListDelta(next[baseKey] || [], val, nestedLists[baseKey]);
        continue;
      }
    }
    if (val === null) delete next[key];
    else next[key] = cloneJson(val);
  }
  return next;
}

function diffKeyedList(prevList, nextList, spec) {
  const {
    key: keySpec,
    idField,
    nestedLists = null,
    appendOnly = false,
    omitRemoved = false,
    ignoreItemKeys = null,
    normalizeFields = null,
    ignoreSettledItem = null,
  } = spec;
  const prevMap = new Map();
  for (const item of (Array.isArray(prevList) ? prevList : [])) {
    prevMap.set(itemKeyOf(item, keySpec), item);
  }
  const nextMap = new Map();
  const added = [];
  const updated = [];
  for (const item of (Array.isArray(nextList) ? nextList : [])) {
    const k = itemKeyOf(item, keySpec);
    nextMap.set(k, item);
    if (!prevMap.has(k)) {
      if (!ignoreSettledItem?.(item)) added.push(item);
    } else if (!appendOnly) {
      const prevItem = prevMap.get(k);
      if (ignoreSettledItem?.(prevItem) && ignoreSettledItem?.(item)) continue;
      if (!deepEqual(prevItem, item)) {
        if (idField && typeof item === 'object' && item !== null) {
          const patch = diffObjectFields(prevItem, item, idField, {
            nestedLists,
            ignoreKeys: ignoreItemKeys,
            normalizeFields,
          });
          if (patch) updated.push(patch);
        } else {
          updated.push(item);
        }
      }
    }
  }
  const removed = [];
  if (!appendOnly && !omitRemoved) {
    for (const [k, prevItem] of prevMap.entries()) {
      if (!nextMap.has(k) && !ignoreSettledItem?.(prevItem)) removed.push(k);
    }
  }
  if (!added.length && !updated.length && !removed.length) return null;
  return {
    ...(added.length ? { added } : {}),
    ...(updated.length ? { updated } : {}),
    ...(removed.length ? { removed } : {}),
  };
}

function applyKeyedListDelta(prevList, delta, spec) {
  if (!delta || typeof delta !== 'object') return Array.isArray(prevList) ? prevList : [];
  const { key: keySpec, idField, nestedLists = null } = spec;
  const removedSet = new Set((delta.removed || []).map(String));
  const updatedByKey = new Map();
  for (const upd of (delta.updated || [])) {
    updatedByKey.set(itemKeyOf(upd, idField || keySpec), upd);
  }
  const out = [];
  const seen = new Set();
  for (const item of (Array.isArray(prevList) ? prevList : [])) {
    const k = itemKeyOf(item, keySpec);
    if (removedSet.has(k)) continue;
    seen.add(k);
    if (updatedByKey.has(k)) {
      const upd = updatedByKey.get(k);
      if (idField && typeof item === 'object' && item !== null && typeof upd === 'object' && upd !== null) {
        out.push(applyObjectPatch(item, upd, idField, { nestedLists }));
      } else {
        out.push(cloneJson(upd));
      }
    } else {
      out.push(item);
    }
  }
  for (const add of (delta.added || [])) {
    const k = itemKeyOf(add, keySpec);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(cloneJson(add));
  }
  return out;
}

const LIVE_EXEC_STATUSES = new Set(['opening', 'running', 'submitted', 'queued', 'waiting', 'needs_input', 'awaiting_input']);
const ACTIVE_OR_FAILED_EXEC_STATUSES = new Set(['opening', 'running', 'submitted', 'queued', 'waiting', 'needs_input', 'awaiting_input', 'failed']);
const normalizeTaskSessionStatus = status => (['opening', 'submitted', 'queued'].includes(status) ? 'running' : status);
const normalizeTaskLiveness = liveness => (liveness && typeof liveness === 'object'
  ? { state: liveness.state ?? null, live_session_count: liveness.live_session_count ?? 0 }
  : liveness);

const FACT_SPECS = {
  origin_work_status: {
    headerKeys: ['origin_room', 'origin_message_id'],
    scalarKeys: ['original_question'],
    lists: {
      sessions: {
        key: 'session_id',
        idField: 'session_id',
        ignoreSettledItem: s => s?.engine === 'exec' && !LIVE_EXEC_STATUSES.has(s?.status),
      },
    },
  },
  room_tasks: {
    headerKeys: ['room'],
    scalarKeys: [],
    lists: {
      tasks: {
        key: 'id',
        idField: 'id',
        normalizeFields: {
          liveness: normalizeTaskLiveness,
        },
        nestedLists: {
          steps: { key: 'id', idField: 'id' },
          sessions: {
            key: 'id',
            idField: 'id',
            ignoreItemKeys: new Set(['updated_at']),
            normalizeFields: { status: normalizeTaskSessionStatus },
            ignoreSettledItem: s => s?.engine === 'exec' && !ACTIVE_OR_FAILED_EXEC_STATUSES.has(s?.status),
          },
        },
      },
      idle_members: { key: 'id', idField: 'id' },
      exclusive_resources: { key: item => `${item?.resource ?? ''}:${item?.session_id ?? ''}` },
    },
  },
  room_state_summary: {
    headerKeys: ['room_id'],
    scalarKeys: ['room_name', 'room_lifecycle', 'promoted_at', 'horizon', 'lead_bot_id', 'stop_epoch', 'inference_speed', 'pending_governance_notices_total'],
    lists: {
      member_focus: { key: 'id', idField: 'id' },
      members: { key: 'id', idField: 'id' },
      matters: {
        key: 'goal_id',
        idField: 'goal_id',
        nestedLists: {
          active_sessions: { key: 'session_id', idField: 'session_id' },
          recent_deliverables: { key: 'result_id', idField: 'result_id' },
        },
      },
      pending_governance_notices: { key: 'id', idField: 'id' },
      standalone_sessions: { key: 'session_id', idField: 'session_id' },
      decisions: { key: 'id', idField: 'id' },
      open_questions: { key: 'id', idField: 'id' },
      open_prompts: { key: 'message_id', idField: 'message_id' },
      blocked_dispatches: { key: 'id', idField: 'id' },
    },
  },
  room_shared_results: {
    headerKeys: ['room'],
    scalarKeys: [],
    lists: {
      room_files: { key: 'id', idField: 'id' },
      peer_completed_sessions: {
        key: 'id',
        idField: 'id',
        ignoreSettledItem: s => s?.engine === 'exec' && !s?.finding,
      },
    },
  },
  room_peer_activities: {
    headerKeys: ['room'],
    scalarKeys: ['latest_activity_seq'],
    lists: {
      active_workspace_sessions: { key: item => `${item?.session_id ?? ''}:${item?.workspace ?? ''}:${item?.engine ?? ''}` },
      activities: { key: 'seq', idField: 'seq', omitRemoved: true },
    },
  },
  workbench_live: {
    headerKeys: [],
    scalarKeys: [],
    lists: {
      engines: { key: 'id', idField: 'id' },
      warm_sessions: { key: 'id', idField: 'id', ignoreItemKeys: new Set(['updated_at']) },
    },
  },
  cognition_context: {
    headerKeys: ['room_id'],
    scalarKeys: [],
    lists: {
      instructions: { key: 'id', idField: 'id' },
      preferences: { key: 'id', idField: 'id' },
      counterexamples: { key: 'id', idField: 'id' },
      related_cases: { key: 'id', idField: 'id' },
    },
  },
  active_tensions: {
    headerKeys: [],
    scalarKeys: [],
    lists: {
      items: { key: 'id', idField: 'id', ignoreItemKeys: new Set(['energy']) },
    },
  },
};

export function applyStateDelta(prevState, deltaPayload) {
  const base = baseFactTypeOf(deltaPayload?.type);
  const spec = base ? FACT_SPECS[base] : null;
  if (!spec || !prevState) return cloneJson(deltaPayload);
  const next = cloneJson(prevState);
  for (const key of spec.scalarKeys) {
    if (Object.hasOwn(deltaPayload, key)) {
      if (deltaPayload[key] === null) delete next[key];
      else next[key] = cloneJson(deltaPayload[key]);
    }
  }
  for (const [listKey, listSpec] of Object.entries(spec.lists)) {
    const dKey = `${listKey}_delta`;
    if (deltaPayload[dKey]) {
      const updated = applyKeyedListDelta(next[listKey] || [], deltaPayload[dKey], listSpec);
      if (updated.length) next[listKey] = updated;
      else delete next[listKey];
    }
  }
  return next;
}

export function computeStateDelta(prevState, nextState) {
  const base = baseFactTypeOf(nextState?.type);
  const spec = base ? FACT_SPECS[base] : null;
  if (!spec || !prevState) return { kind: 'baseline', payload: nextState };
  const delta = { type: `${base}${DELTA_SUFFIX}` };
  for (const hk of spec.headerKeys) {
    if (nextState[hk] !== undefined) delta[hk] = nextState[hk];
  }
  let hasChange = false;
  for (const key of spec.scalarKeys) {
    const pv = prevState[key];
    const nv = nextState[key];
    if (key === 'latest_activity_seq') continue;
    if (!deepEqual(pv, nv)) {
      delta[key] = nv === undefined ? null : nv;
      hasChange = true;
    }
  }
  for (const [listKey, listSpec] of Object.entries(spec.lists)) {
    const diff = diffKeyedList(prevState[listKey] || [], nextState[listKey] || [], listSpec);
    if (diff) {
      delta[`${listKey}_delta`] = diff;
      hasChange = true;
    }
  }
  if (!hasChange) return { kind: 'unchanged', payload: null };
  if (base === 'room_peer_activities' && nextState.latest_activity_seq != null) {
    delta.latest_activity_seq = nextState.latest_activity_seq;
  }
  const deltaText = JSON.stringify(delta);
  const fullText = JSON.stringify(nextState);
  if (deltaText.length >= Math.floor(fullText.length * 0.78)) {
    return { kind: 'baseline', payload: nextState };
  }
  return { kind: 'delta', payload: delta, text: deltaText };
}

export function reconstructStateMap(messages) {
  const states = new Map();
  for (const msg of (Array.isArray(messages) ? messages : [])) {
    if (!msg?.runtime_fact) continue;
    const parsed = parseFactPayload(msg);
    const group = deltaGroupKey(parsed);
    if (!group) continue;
    if (isDeltaFactType(parsed.type)) {
      const cur = states.get(group);
      if (cur) states.set(group, applyStateDelta(cur, parsed));
    } else {
      states.set(group, cloneJson(parsed));
    }
  }
  return states;
}

export function projectDeltaMessage(msg, stateMap) {
  const parsed = parseFactPayload(msg);
  const group = deltaGroupKey(parsed);
  if (!group || isDeltaFactType(parsed.type)) return { action: 'pass', message: msg };
  const prev = stateMap.get(group);
  if (!prev) {
    stateMap.set(group, cloneJson(parsed));
    return { action: 'baseline', message: msg };
  }
  const res = computeStateDelta(prev, parsed);
  if (res.kind === 'unchanged') {
    return { action: 'skip', message: null };
  }
  if (res.kind === 'baseline') {
    stateMap.set(group, cloneJson(parsed));
    return { action: 'baseline', message: msg };
  }
  stateMap.set(group, applyStateDelta(prev, res.payload));
  return {
    action: 'delta',
    message: {
      ...msg,
      content: [{ type: 'text', text: res.text }],
    },
  };
}

/**
 * Collapses delta chains [baseline, delta1, ..., deltaN] in a transcript during compaction
 * so deduplicating superseded facts NEVER leaves orphaned deltas without their baseline.
 */
export function collapseDeltaGroupsInTranscript(transcript, tail) {
  const tailBaselineGroups = new Set();
  for (const msg of (Array.isArray(tail) ? tail : [])) {
    if (!msg?.runtime_fact) continue;
    const parsed = parseFactPayload(msg);
    const group = deltaGroupKey(parsed);
    if (group && !isDeltaFactType(parsed.type)) tailBaselineGroups.add(group);
  }

  const groupMeta = new Map();
  for (let i = 0; i < transcript.length; i++) {
    const msg = transcript[i];
    if (!msg?.runtime_fact || msg.static_prefix_fact || msg.origin_event_ids?.length) continue;
    const parsed = parseFactPayload(msg);
    const group = deltaGroupKey(parsed);
    if (!group) continue;
    let entry = groupMeta.get(group);
    if (!entry) {
      entry = { count: 0, lastIndex: i, state: null, lastMsg: msg };
      groupMeta.set(group, entry);
    }
    entry.count++;
    entry.lastIndex = i;
    entry.lastMsg = msg;
    if (isDeltaFactType(parsed.type)) {
      if (entry.state) entry.state = applyStateDelta(entry.state, parsed);
    } else {
      entry.state = cloneJson(parsed);
    }
  }

  let removed = 0;
  const result = [];
  for (let i = 0; i < transcript.length; i++) {
    const msg = transcript[i];
    if (msg?.runtime_fact && !msg.static_prefix_fact && !msg.origin_event_ids?.length) {
      const parsed = parseFactPayload(msg);
      const group = deltaGroupKey(parsed);
      if (group && groupMeta.has(group)) {
        const entry = groupMeta.get(group);
        if (tailBaselineGroups.has(group) || !entry.state) {
          removed++;
          continue;
        }
        if (entry.count > 1) {
          if (i !== entry.lastIndex) {
            removed++;
            continue;
          }
          result.push({
            ...entry.lastMsg,
            content: [{ type: 'text', text: JSON.stringify(entry.state) }],
          });
          continue;
        }
      }
    }
    result.push(msg);
  }
  return { messages: result, removed };
}
