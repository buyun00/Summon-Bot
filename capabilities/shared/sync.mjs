import { randomUUID } from 'node:crypto';

const STATE_COLLECTIONS = ['bots', 'archivedBots', 'rooms', 'shelvedRooms', 'archivedRooms', 'executions', 'files', 'wakeups', 'connections'];
const ROOM_COLLECTIONS = ['messages', 'tasks'];
const emptyPatch = () => ({ values: {}, collections: {} });
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
const atPath = (value, path) => path.split('.').reduce((parent, key) => parent?.[key], value);

// A transport page belongs to one captured snapshot or patch. A client only
// advances its existing cursor after it has received the matching end frame.
export function* syncPages(value) {
  const { snapshot, patch, ...header } = value;
  const field = snapshot ? 'snapshot' : 'patch';
  const line = item => JSON.stringify(item) + '\n';
  function* branch(path, data, depth = 0) {
    if (Array.isArray(data) && data.length) {
      for (let index = 0; index < data.length; index += 64)
        yield line({ path, append: data.slice(index, index + 64) });
    } else if (data && typeof data === 'object' && !Array.isArray(data) && depth > 0 && Object.keys(data).length) {
      for (const [key, child] of Object.entries(data)) yield* branch([...path, key], child, depth - 1);
    } else yield line({ path, value: data });
  }
  yield line({ header, field });
  for (const [key, data] of Object.entries(snapshot || patch)) {
    const depth = field === 'patch' && key === 'collections' ? 2 : 0;
    yield* branch([key], data, depth);
  }
  yield line({ end: value.sync.cursor });
}

// Group scalar/object branches separately from record collections. In particular,
// changing a lane counter never resends runtime.jobs or the entire instance snapshot.
function valuesOf(snapshot, collectionPaths) {
  const values = {};
  const walk = (value, prefix = '') => {
    for (const [key, child] of Object.entries(value || {})) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (collectionPaths.includes(path)) continue;
      if (collectionPaths.some(collection => collection.startsWith(`${path}.`))) walk(child, path);
      else values[path] = child;
    }
  };
  walk(snapshot);
  return values;
}

function collectionDiff(before, after, update) {
  const beforeMap = new Map(before.map(record => [record.id, record]));
  const afterIds = new Set(after.map(record => record.id));
  const upserts = [], updates = [];
  for (const record of after) {
    const old = beforeMap.get(record.id);
    if (equal(old, record)) continue;
    if (update && old) updates.push(update(old, record));
    else upserts.push(record);
  }
  const removed = before.filter(record => !afterIds.has(record.id)).map(record => record.id);
  const order = after.map(record => record.id);
  const reordered = !equal(before.map(record => record.id), order);
  if (!upserts.length && !updates.length && !removed.length && !reordered) return null;
  return { upserts, removed, ...(reordered && { order }), ...(updates.length && { updates }) };
}

function taskUpdate(before, current) {
  const values = {}, removedKeys = [], lists = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(current)])) {
    if (equal(before[key], current[key])) continue;
    if (!Object.hasOwn(current, key)) removedKeys.push(key);
    else if (['steps','sessions','handoffs'].includes(key) && [before[key], current[key]].every(items =>
      Array.isArray(items) && items.every(item => typeof item?.id === 'string') && new Set(items.map(item => item.id)).size === items.length)) {
      lists[key] = collectionDiff(before[key], current[key]);
    } else values[key] = current[key];
  }
  return { id: current.id, values, removedKeys, lists };
}

function diffSnapshots(previous, current, collectionPaths) {
  const patch = emptyPatch();
  const beforeValues = valuesOf(previous, collectionPaths);
  const afterValues = valuesOf(current, collectionPaths);
  for (const path of new Set([...Object.keys(beforeValues), ...Object.keys(afterValues)])) {
    if (!equal(beforeValues[path], afterValues[path])) patch.values[path] = afterValues[path] ?? null;
  }
  for (const path of collectionPaths) {
    const before = atPath(previous, path) || [];
    const after = atPath(current, path) || [];
    const change = collectionDiff(before, after, path === 'tasks' ? taskUpdate : null);
    if (!change) continue;
    if (path === 'tasks') patch.taskPatches = [change];
    else patch.collections[path] = change;
  }
  return patch;
}

function combinePatches(patches, current, taskDeltas) {
  const result = emptyPatch();
  const collections = new Map();
  const taskPatches = [];
  for (const patch of patches) {
    if (patch.taskPatches) taskPatches.push(...patch.taskPatches);
    Object.assign(result.values, patch.values);
    for (const [path, changes] of Object.entries(patch.collections)) {
      let combined = collections.get(path);
      if (!combined) collections.set(path, combined = { upserts: new Map(), removed: new Set() });
      for (const id of changes.removed) {
        combined.upserts.delete(id);
        combined.removed.add(id);
      }
      for (const record of changes.upserts) {
        combined.removed.delete(record.id);
        combined.upserts.set(record.id, record);
      }
      if (changes.order) combined.order = changes.order;
    }
  }
  for (const [path, combined] of collections) result.collections[path] = {
    upserts: [...combined.upserts.values()], removed: [...combined.removed],
    ...(combined.order ? { order: combined.order } : {}),
  };
  if (taskPatches.length) {
    // An old journal revision may have replaced the entire array. In that case
    // use the current array once, including every subsequent task change.
    if (!taskDeltas || 'tasks' in result.values || JSON.stringify(taskPatches).length >= JSON.stringify(current.tasks).length)
      result.values.tasks = current.tasks;
    else result.taskPatches = taskPatches;
  }
  return result;
}

function readCursor(cursor) {
  if (typeof cursor !== 'string' || !cursor || cursor.length > 2048 || !/^[\w-]+$/.test(cursor)) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    return value && value.v === 1 && typeof value.s === 'string' && typeof value.e === 'string'
      && Number.isSafeInteger(value.r) && value.r >= 1 ? value : null;
  } catch { return null; }
}

/** In-memory incremental transport cache; never writes to SQLite or modifies business records. */
export class IncrementalSync {
  constructor({ historyLimit = 512, maxScopeBytes = 4 * 1024 * 1024, maxScopes = 32 } = {}) {
    this.historyLimit = Math.max(1, Math.min(4096, Math.floor(Number(historyLimit) || 512)));
    this.maxScopeBytes = Math.max(256 * 1024, Math.floor(Number(maxScopeBytes) || 4 * 1024 * 1024));
    this.maxScopes = Math.max(4, Math.min(256, Math.floor(Number(maxScopes) || 32)));
    this.scopes = new Map();
  }

  touchScope(scope, state) {
    this.scopes.delete(scope);
    this.scopes.set(scope, state);
    if (this.scopes.size > this.maxScopes) {
      for (const key of this.scopes.keys()) {
        if (key !== 'state') {
          this.scopes.delete(key);
          if (this.scopes.size <= this.maxScopes) break;
        }
      }
    }
  }

  respond(scope, snapshot, since, { taskDeltas = false } = {}) {
    const collectionPaths = scope === 'state' ? STATE_COLLECTIONS
      : scope.startsWith('room:') ? ROOM_COLLECTIONS : null;
    if (!collectionPaths) throw new TypeError('Unknown incremental sync scope');
    // Normalize once so undefined fields cannot differ from their JSON representation.
    const serialized = JSON.stringify(snapshot);
    let normalized;
    const current = () => normalized ??= JSON.parse(serialized);

    let state = this.scopes.get(scope);
    if (!state) {
      state = { epoch: randomUUID(), revision: 1, snapshot: serialized, patches: [], totalBytes: 0 };
      this.touchScope(scope, state);
    } else if (state.snapshot !== serialized) {
      const patch = diffSnapshots(JSON.parse(state.snapshot), current(), collectionPaths);
      if (patch.taskPatches || Object.keys(patch.values).length || Object.keys(patch.collections).length) {
        state.revision += 1;
        const bytes = Buffer.byteLength(JSON.stringify(patch));
        state.patches.push({ revision: state.revision, bytes, patch });
        state.totalBytes += bytes;
        while (state.patches.length > this.historyLimit || state.totalBytes > this.maxScopeBytes) {
          const dropped = state.patches.shift();
          if (!dropped) break;
          state.totalBytes = Math.max(0, state.totalBytes - dropped.bytes);
        }
      }
      state.snapshot = serialized;
      this.touchScope(scope, state);
    } else {
      this.touchScope(scope, state);
    }

    const cursor = Buffer.from(JSON.stringify({ v: 1, s: scope, e: state.epoch, r: state.revision })).toString('base64url');
    const sync = { version: 1, scope, cursor, reset: false };
    const requested = readCursor(since);
    const reset = () => ({ sync: { ...sync, reset: true }, snapshot: current() });
    if (!requested || requested.s !== scope || requested.e !== state.epoch || requested.r > state.revision) return reset();
    if (requested.r === state.revision) return { sync, patch: emptyPatch() };

    const budget = Buffer.byteLength(serialized);
    const patches = [];
    let bytes = 0;
    let revision = requested.r;
    for (const entry of state.patches) {
      if (entry.revision <= requested.r) continue;
      if (entry.revision > state.revision) break;
      revision++;
      bytes += entry.bytes;
      if (entry.revision !== revision || bytes > budget) return reset();
      patches.push(entry.patch);
    }
    if (revision !== state.revision) return reset();
    return { sync, patch: combinePatches(patches, current(), taskDeltas) };
  }
}
