(() => {
  'use strict';

  const stateScope = 'state';
  const roomScope = id => 'room:' + id;
  const roomPrefix = roomScope('');
  const databaseName = 'summon-state-v1';
  const collectionPaths = {
    state: ['bots', 'archivedBots', 'rooms', 'shelvedRooms', 'archivedRooms', 'executions', 'files', 'wakeups', 'connections'],
    room: ['messages'],
  };
  const valuePaths = {
    state: ['historyEpoch', 'modelSettings', 'limits', 'protocolVersion', 'onboarding', 'roles', 'engines', 'userProfile', 'hostExperience', 'uiPreferences', 'openIdeas', 'mandates', 'fieldSummary', 'proactiveSettings'],
    room: ['historyEpoch', 'room', 'cursor', 'activities', 'suspendedRuns', 'goal', 'tasks', 'work_state'],
  };
  const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const copy = value => typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
  const getPath = (value, path) => path.split('.').reduce((parent, key) => object(parent) && own(parent, key) ? parent[key] : undefined, value);
  const kindOf = scope => scope === stateScope ? 'state'
    : typeof scope === 'string' && scope.startsWith(roomPrefix) && scope.length > roomPrefix.length ? 'room' : null;
  const validId = id => typeof id === 'string' && id.length > 0;
  const validatedSnapshots = new WeakMap(); // snapshot -> scope

  function collectionValid(items) {
    if (!Array.isArray(items)) return false;
    const ids = new Set();
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!object(item) || !validId(item.id) || ids.has(item.id)) return false;
      ids.add(item.id);
    }
    return true;
  }

  function snapshotValid(snapshot, scope) {
    if (object(snapshot) && validatedSnapshots.get(snapshot) === scope) return true;
    const kind = kindOf(scope);
    if (!kind || !object(snapshot)) return false;
    if (kind === 'state' && (snapshot.protocolVersion !== 3 || !Array.isArray(snapshot.bots) || !Array.isArray(snapshot.rooms))) return false;
    if (kind === 'room' && (!object(snapshot.room) || snapshot.room.id !== scope.slice(roomPrefix.length) || !Number.isSafeInteger(snapshot.room.revision)
      || !Array.isArray(snapshot.room.pins) || !Array.isArray(snapshot.messages))) return false;
    const ok = valuePaths[kind].every(path => {
      const value = getPath(snapshot, path);
      if (value === undefined) return true;
      if (path === 'historyEpoch' || path === 'cursor') return value === null || validId(value);
      if (path === 'protocolVersion') return value === 3;
      if (path === 'activities' || path === 'suspendedRuns' || path === 'roles' || path === 'engines' || path === 'tasks' || path === 'openIdeas' || path === 'mandates') return Array.isArray(value);
      if (path === 'onboarding' || path === 'goal' || path === 'work_state' || path === 'proactiveSettings' || path === 'fieldSummary' || path === 'hostExperience') return value === null || object(value);
      return object(value);
    }) && collectionPaths[kind].every(path => {
      const value = getPath(snapshot, path);
      return value === undefined || collectionValid(value);
    });
    if (ok) validatedSnapshots.set(snapshot, scope);
    return ok;
  }

  // Structural-sharing path write: shallow-copies only containers along the mutated path.
  function putPath(target, path, value) {
    if (!path.includes('.')) {
      target[path] = value;
      return;
    }
    const parts = path.split('.');
    const key = parts.pop();
    let parent = target;
    for (const part of parts) {
      if (!object(parent[part])) throw new Error('同步字段的父对象不存在');
      parent[part] = { ...parent[part] };
      parent = parent[part];
    }
    parent[key] = value;
  }

  function applyCollection(current, change) {
    if (!collectionValid(current) || !collectionValid(change.upserts) || !Array.isArray(change.removed) || change.removed.some(id => !validId(id)) || new Set(change.removed).size !== change.removed.length) throw new Error('无效的同步集合');
    if (!change.upserts.length && !change.removed.length && !own(change, 'order')) return current;
    const records = new Map(current.map(item => [item.id, item]));
    const removed = new Set(change.removed);
    if (change.upserts.some(item => removed.has(item.id))) throw new Error('同步记录同时被删除和修改');
    const idsChanged = removed.size > 0 || change.upserts.some(item => !records.has(item.id));
    if (idsChanged && !own(change, 'order')) throw new Error('同步记录变化后缺少完整顺序');
    for (const id of removed) records.delete(id);
    for (const item of change.upserts) records.set(item.id, item);
    let items = [...records.values()];
    if (own(change, 'order')) {
      if (!Array.isArray(change.order) || change.order.length !== records.size || new Set(change.order).size !== records.size || change.order.some(id => !validId(id) || !records.has(id))) throw new Error('无效的同步顺序');
      items = change.order.map(id => records.get(id));
    }
    return items;
  }

  function applyTaskChanges(tasks, change) {
    const updated = new Map();
    for (const item of change.updates || []) {
      const task = tasks.find(t => t.id === item.id);
      if (!task || !object(item.values) || !object(item.lists) || !Array.isArray(item.removedKeys)) throw new Error('任务增量缺少基础记录');
      const next = { ...task, ...item.values };
      for (const key of item.removedKeys) delete next[key];
      for (const [key, delta] of Object.entries(item.lists)) {
        if (!['steps', 'sessions', 'handoffs'].includes(key)) throw new Error('未知的任务集合');
        next[key] = applyCollection(task[key] || [], delta);
      }
      updated.set(item.id, next);
    }
    return applyCollection(tasks.map(task => updated.get(task.id) || task), change);
  }

  function applySync(previous, response) {
    const sync = response?.sync, kind = kindOf(sync?.scope);
    if (!object(response) || !object(sync) || sync.version !== 1 || !kind || !validId(sync.cursor) || typeof sync.reset !== 'boolean') throw new Error('无效的同步响应');
    if (sync.reset) {
      if (!snapshotValid(response.snapshot, sync.scope)) throw new Error('无效的完整同步数据');
      return response.snapshot;
    }
    if (!snapshotValid(previous, sync.scope) || !object(response.patch)) throw new Error('缺少增量同步的完整基础数据');
    if (own(response, 'historyEpoch') && (previous.historyEpoch ?? null) !== response.historyEpoch) throw new Error('历史已清空，需要重新读取完整数据');
    const patch = response.patch;
    if (Object.keys(patch).some(key => !['values', 'collections'].includes(key) && !(kind === 'room' && key === 'taskPatches'))) throw new Error('未知的同步操作');
    if (!object(patch.values) || !object(patch.collections)) throw new Error('无效的增量同步数据');

    const valueEntries = Object.entries(patch.values);
    const collectionEntries = Object.entries(patch.collections);
    const taskPatches = Array.isArray(patch.taskPatches) ? patch.taskPatches : [];

    // O(1) empty-patch short-circuit: zero cloning, zero re-validation!
    if (!valueEntries.length && !collectionEntries.length && !taskPatches.length) {
      return previous;
    }

    // Structural-sharing shallow clone: only replace touched fields/collections.
    const result = { ...previous };
    for (const [path, value] of valueEntries) {
      if (!valuePaths[kind].includes(path)) throw new Error('未知的同步字段');
      putPath(result, path, value);
    }
    for (const [path, change] of collectionEntries) {
      if (!collectionPaths[kind].includes(path) || !object(change) || Object.keys(change).some(key => !['upserts', 'removed', 'order'].includes(key))) throw new Error('未知的同步集合');
      const current = getPath(result, path) ?? [];
      putPath(result, path, applyCollection(current, change));
    }
    if (taskPatches.length) {
      let nextTasks = result.tasks || [];
      for (const change of taskPatches) nextTasks = applyTaskChanges(nextTasks, change);
      result.tasks = nextTasks;
    }
    if (!snapshotValid(result, sync.scope)) throw new Error('增量同步结果不完整');
    return result;
  }

  const memory = new Map();
  const queues = new Map();
  const pendingLatest = new Map(); // store:key -> latest queued write record
  const debouncedWrites = new Map(); // store:key -> { store, key, validate, generation, timer, maxTimer }
  const removedRooms = new Set();
  const storageStatus = { persistent: false, error: null };
  const SNAPSHOT_DEBOUNCE_MS = 1200;
  const SNAPSHOT_MAX_WAIT_MS = 4000;
  let database = null, opening = null, retryAt = 0, generation = 0, resetBarrier = Promise.resolve(), pendingReset = null;
  let sessionObserved = false;

  function cancelDebouncedWrite(queueKey) {
    const entry = debouncedWrites.get(queueKey);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    if (entry.maxTimer) clearTimeout(entry.maxTimer);
    debouncedWrites.delete(queueKey);
  }

  function cancelAllDebouncedWrites() {
    for (const key of [...debouncedWrites.keys()]) cancelDebouncedWrite(key);
  }

  function flushDebouncedWrite(queueKey) {
    const entry = debouncedWrites.get(queueKey);
    if (!entry) return Promise.resolve(false);
    cancelDebouncedWrite(queueKey);
    if (entry.generation !== generation) return Promise.resolve(false);
    const latest = pendingLatest.get(queueKey);
    if (!latest) return Promise.resolve(false);
    return write(entry.store, entry.key, latest, entry.validate);
  }

  function flushAllDebouncedWrites() {
    for (const key of [...debouncedWrites.keys()]) void flushDebouncedWrite(key);
  }

  function clearPersistedHistory(db, record) {
    return new Promise((resolve, reject) => {
      let tx;
      const finish = error => { clearTimeout(timer); error ? reject(error) : resolve(); };
      const timer = setTimeout(() => { try { tx?.abort(); } catch {} finish(new Error('清除历史缓存超时')); }, 2500);
      try {
        tx = db.transaction(['state', 'rooms', 'session'], 'readwrite');
        for (const name of ['state', 'rooms', 'session']) tx.objectStore(name).clear();
        tx.objectStore('session').put(record, 'current');
        tx.oncomplete = () => finish();
        tx.onerror = tx.onabort = () => finish(tx.error || new Error('无法清除历史缓存'));
      } catch (error) { finish(error); }
    });
  }

  function resetHistory(historyEpoch, session = {}) {
    cancelAllDebouncedWrites();
    const pending = [...queues.values()], previousBarrier = resetBarrier;
    generation++; memory.clear(); pendingLatest.clear();
    const record = { schema: 1, savedAt: Date.now(), value: { ...copy(session), historyEpoch } };
    const reset = previousBarrier.then(async () => {
      await Promise.allSettled(pending);
      memory.clear(); removedRooms.clear(); pendingLatest.clear();
      memory.set('session:current', record);
      pendingReset = record;
      if (database) {
        try {
          await clearPersistedHistory(database, record);
          pendingReset = null;
          sessionObserved = true;
        } catch (error) { unavailable(error); }
      }
      return true;
    });
    resetBarrier = reset.catch(() => {});
    return reset;
  }

  function recordError(error) {
    storageStatus.error = String(error?.message || error || '浏览器本地存储不可用');
  }
  function unavailable(error) {
    recordError(error);
    storageStatus.persistent = false;
    retryAt = Date.now() + 2500;
    try { database?.close(); } catch { /* Already closed. */ }
    database = null;
  }

  function ready() {
    if (opening) return opening;
    if (database || Date.now() < retryAt) return Promise.resolve({ ...storageStatus });
    opening = new Promise(resolve => {
      let request, settled = false;
      const finish = async (db, error) => {
        if (settled) { try { db?.close(); } catch { /* Late open. */ } return; }
        settled = true; clearTimeout(timer);
        if (db) {
          if (pendingReset) {
            try {
              const record = memory.get('session:current') || pendingReset;
              await clearPersistedHistory(db, record);
              pendingReset = null;
              sessionObserved = true;
            } catch (error) {
              db.close();
              unavailable(error);
              resolve({ ...storageStatus });
              return;
            }
          }
          database = db; storageStatus.persistent = true; storageStatus.error = null;
          // Free any duplicate full-snapshot copies held in fallback memory once IDB is ready.
          for (const k of [...memory.keys()]) if (k !== 'session:current') memory.delete(k);
          db.onversionchange = () => unavailable('本地存储版本已更新');
          db.onclose = () => { if (database === db) unavailable('本地存储连接已关闭'); };
        } else unavailable(error);
        resolve({ ...storageStatus });
      };
      const timer = setTimeout(() => finish(null, '打开本地存储超时'), 1500);
      try {
        if (!window.indexedDB) { void finish(null, '浏览器未提供本地数据库'); }
        else {
          request = window.indexedDB.open(databaseName, 1);
          request.onupgradeneeded = () => {
            const db = request.result;
            for (const store of ['state', 'rooms', 'session']) if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
          };
          request.onsuccess = () => void finish(request.result);
          request.onerror = () => void finish(null, request.error || '无法打开本地存储');
          request.onblocked = () => void finish(null, '本地存储正在被其他页面更新');
        }
      } catch (error) { void finish(null, error); }
    }).finally(() => { opening = null; });
    return opening;
  }

  function transact(store, key, value, writing) {
    return new Promise((resolve, reject) => {
      let tx, result, settled = false;
      const finish = (error) => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        if (error) reject(error); else resolve(result);
      };
      const timer = setTimeout(() => {
        try { tx?.abort(); } catch { /* Transaction may already have finished. */ }
        finish(new Error('本地存储操作超时'));
      }, 2500);
      try {
        tx = database.transaction(store, writing ? 'readwrite' : 'readonly');
        const records = tx.objectStore(store);
        const request = !writing ? records.get(key) : value === undefined ? records.delete(key) : records.put(value, key);
        request.onsuccess = () => { result = request.result; };
        request.onerror = () => finish(request.error || new Error('本地存储读写失败'));
        tx.oncomplete = () => finish();
        tx.onerror = () => finish(tx.error || new Error('本地存储事务失败'));
        tx.onabort = () => finish(tx.error || new Error('本地存储事务取消'));
      } catch (error) { finish(error); }
    });
  }

  function serialize(store, key, action) {
    const queueKey = `${store}:${key}`;
    const next = (queues.get(queueKey) || Promise.resolve()).then(action, action);
    queues.set(queueKey, next);
    next.finally(() => { if (queues.get(queueKey) === next) queues.delete(queueKey); }).catch(() => {});
    return next;
  }

  function recordValid(record, scope) {
    return object(record) && record.schema === 1 && Number.isFinite(record.savedAt) && (record.cursor === null || validId(record.cursor)) && snapshotValid(record.snapshot, scope);
  }

  async function read(store, key, validate) {
    const capturedGeneration = generation, barrier = resetBarrier;
    return serialize(store, key, async () => {
      try {
        await barrier;
        if (capturedGeneration !== generation || store === 'rooms' && removedRooms.has(key)) return null;
        await ready();
        const memoryKey = `${store}:${key}`;
        let record = pendingLatest.get(memoryKey) || memory.get(memoryKey);
        if (database) {
          try {
            const saved = await transact(store, key, undefined, false);
            if (store === 'session') sessionObserved = true;
            if (validate(saved) && (!record || saved.savedAt >= record.savedAt)) {
              record = saved;
            }
          } catch (error) { recordError(error); }
        }
        return capturedGeneration === generation && validate(record) ? record : null;
      } catch { return null; }
    });
  }

  function removeRoom(key) {
    const [node, id] = JSON.parse(key);
    return Promise.all([removeRoomRecord(key), removeRoomRecord(JSON.stringify([node, ['canvas', id]]))]);
  }

  function removeRoomRecord(key) {
    const capturedGeneration = generation, barrier = resetBarrier;
    const queueKey = `rooms:${key}`;
    cancelDebouncedWrite(queueKey);
    pendingLatest.delete(queueKey);
    return serialize('rooms', key, async () => {
      await barrier;
      if (capturedGeneration !== generation) return;
      removedRooms.add(key);
      memory.delete(queueKey);
      if (!database) return;
      try { await transact('rooms', key, undefined, true); } catch (error) { recordError(error); }
    });
  }

  function write(store, key, record, validate) {
    const capturedGeneration = generation, barrier = resetBarrier;
    try {
      if (!validate(record)) return Promise.resolve(false);
    } catch { return Promise.resolve(false); }
    const queueKey = `${store}:${key}`;
    pendingLatest.set(queueKey, record);
    return serialize(store, key, async () => {
      try {
        await barrier;
        if (capturedGeneration !== generation) return false;
        // Coalesce superseded intermediate snapshots: only persist the latest record.
        if (pendingLatest.get(queueKey) !== record) return true;
        await ready();
        if (capturedGeneration !== generation || pendingLatest.get(queueKey) !== record) return true;
        if (store === 'rooms') removedRooms.delete(key);
        if (database) {
          try {
            if (store === 'session' && !sessionObserved && sessionValid(await transact(store, key, undefined, false))) return false;
            await transact(store, key, record, true);
            if (store === 'session') {
              sessionObserved = true;
              memory.set(queueKey, record);
            }
          } catch (error) { recordError(error); return false; }
        } else {
          memory.set(queueKey, record);
        }
        if (pendingLatest.get(queueKey) === record) pendingLatest.delete(queueKey);
        return true;
      } catch { return false; }
    });
  }

  function writeDebounced(store, key, record, validate) {
    const capturedGeneration = generation;
    try {
      if (!validate(record)) return Promise.resolve(false);
    } catch { return Promise.resolve(false); }
    const queueKey = `${store}:${key}`;
    if (store === 'rooms') removedRooms.delete(key);
    pendingLatest.set(queueKey, record);
    const existing = debouncedWrites.get(queueKey);
    if (existing && existing.generation === capturedGeneration) {
      if (existing.timer) clearTimeout(existing.timer);
      existing.validate = validate;
      existing.timer = setTimeout(() => { void flushDebouncedWrite(queueKey); }, SNAPSHOT_DEBOUNCE_MS);
      return Promise.resolve(true);
    }
    cancelDebouncedWrite(queueKey);
    const entry = {
      store,
      key,
      validate,
      generation: capturedGeneration,
      timer: setTimeout(() => { void flushDebouncedWrite(queueKey); }, SNAPSHOT_DEBOUNCE_MS),
      maxTimer: setTimeout(() => { void flushDebouncedWrite(queueKey); }, SNAPSHOT_MAX_WAIT_MS),
    };
    debouncedWrites.set(queueKey, entry);
    return Promise.resolve(true);
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flushAllDebouncedWrites);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) flushAllDebouncedWrites();
    });
  }

  const snapshotRecord = value => ({ schema: 1, savedAt: Date.now(), snapshot: value?.snapshot, cursor: value?.cursor ?? null });
  const sessionValid = record => object(record) && record.schema === 1 && Number.isFinite(record.savedAt) && object(record.value);
  const nodeKey = id => JSON.stringify([window.SummonHub?.state?.activeNodeId ?? null, id]);
  // Store canvas sources separately from message snapshots, in the same scoped
  // database so logout, history resets and room removal cover both records.
  const canvasKey = id => nodeKey(['canvas', id]);
  const canvasValid = record => object(record) && record.schema === 1 && Number.isFinite(record.savedAt)
    && typeof record.scope === 'string' && Array.isArray(record.pages)
    && record.pages.every(page => object(page) && typeof page.file === 'string'
      && typeof page.html === 'string' && page.html.length > 0
      && Number.isFinite(page.mtime) && Number.isFinite(page.size));
  window.SummonCache = Object.freeze({
    ready, applySync, resetHistory, removeRoom: id => removeRoom(nodeKey(id)),
    readCanvas: (id, scope) => read('rooms', canvasKey(id), record => canvasValid(record) && record.scope === scope),
    writeCanvas: (id, scope, pages) => write('rooms', canvasKey(id), { schema: 1, savedAt: Date.now(), scope, pages }, canvasValid),
    removeCanvas: id => removeRoomRecord(canvasKey(id)),
    get status() { return { ...storageStatus }; },
    readState: () => read('state', nodeKey('state'), record => recordValid(record, stateScope)),
    writeState: value => writeDebounced('state', nodeKey('state'), snapshotRecord(value), record => recordValid(record, stateScope)),
    readRoom: roomId => validId(roomId) ? read('rooms', nodeKey(roomId), record => recordValid(record, roomScope(roomId))) : Promise.resolve(null),
    writeRoom: (roomId, value) => validId(roomId) ? writeDebounced('rooms', nodeKey(roomId), snapshotRecord(value), record => recordValid(record, roomScope(roomId))) : Promise.resolve(false),
    flushPending: flushAllDebouncedWrites,
    readSession: async () => (await read('session', 'current', sessionValid))?.value || null,
    writeSession: value => write('session', 'current', { schema: 1, savedAt: Date.now(), value }, sessionValid),
  });
})();
