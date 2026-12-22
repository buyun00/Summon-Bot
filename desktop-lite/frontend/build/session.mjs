import { replaceExactOnce } from './transform.mjs';

function scopeDatabase(code, label) {
  let out = code;
  out = replaceExactOnce(
    out,
    label,
    'scoped-database-name',
    "  const databaseName = 'summon-state-v1';",
    '  const resolveDatabaseName = () => window.SummonLiteScope?.cacheDatabaseName?.() || null;',
  );
  out = replaceExactOnce(
    out,
    label,
    'guard-reset-history',
    '  function resetHistory(historyEpoch, session = {}) {',
    [
      '  function resetHistory(historyEpoch, session = {}) {',
      '    if (window.SummonLiteScope.isInstalling() || window.SummonLiteScope.isFreezing() || !resolveDatabaseName()) return Promise.resolve(false);',
    ].join('\n'),
  );
  out = replaceExactOnce(
    out,
    label,
    'open-scoped-indexeddb',
    [
      "        if (!window.indexedDB) { void finish(null, '浏览器未提供本地数据库'); }",
      '        else {',
      '          request = window.indexedDB.open(databaseName, 1);',
    ].join('\n'),
    [
      '        const targetDbName = resolveDatabaseName();',
      "        if (!window.indexedDB || !targetDbName) { void finish(null, !targetDbName ? '当前未锁定账号与节点缓存空间' : '浏览器未提供本地数据库'); }",
      '        else {',
      '          request = window.indexedDB.open(targetDbName, 1);',
    ].join('\n'),
  );
  out = replaceExactOnce(
    out,
    label,
    'guard-remove-room',
    '  function removeRoom(key) {',
    [
      '  function removeRoom(key) {',
      '    if (window.SummonLiteScope?.isFreezing?.() || !resolveDatabaseName()) return Promise.resolve();',
    ].join('\n'),
  );
  out = replaceExactOnce(
    out,
    label,
    'guard-write-entry',
    [
      '  function write(store, key, record, validate) {',
      '    const capturedGeneration = generation, barrier = resetBarrier;',
    ].join('\n'),
    [
      '  function write(store, key, record, validate) {',
      '    if (window.SummonLiteScope?.isFreezing?.() || !resolveDatabaseName()) return Promise.resolve(false);',
      '    const capturedGeneration = generation, barrier = resetBarrier;',
    ].join('\n'),
  );
  out = replaceExactOnce(
    out,
    label,
    'guard-write-queue',
    '        if (capturedGeneration !== generation) return false;',
    '        if (capturedGeneration !== generation || window.SummonLiteScope?.isFreezing?.()) return false;',
  );
  return out;
}

// Account + Node isolated IndexedDB & reload-freeze guards in cache.js.
export function scopeCache(code, label) {
  let out = scopeDatabase(code, label);
  // Only a completed transaction for this exact record is a durable session write.
  out = replaceExactOnce(out, label, 'session-write-time',
    "readSession: async () => (await read('session', 'current', sessionValid))?.value || null,",
    `readSession: async () => {
      const record = await read('session', 'current', sessionValid);
      return record ? { savedAt: record.savedAt, ...record.value } : null;
    },`);
  out = replaceExactOnce(out, label, 'session-durability',
    "tx = database.transaction(store, writing ? 'readwrite' : 'readonly');",
    "tx = database.transaction(store, writing ? 'readwrite' : 'readonly', writing && store === 'session' ? { durability: 'strict' } : {});");
  for (const guard of ['pendingLatest.get(queueKey) !== record', 'capturedGeneration !== generation || pendingLatest.get(queueKey) !== record']) {
    out = replaceExactOnce(out, label, 'superseded-session', `if (${guard}) return true;`, `if (${guard}) return store !== 'session';`);
  }
  out = replaceExactOnce(out, label, 'session-commit',
    "            await transact(store, key, record, true);",
    `            if (store === 'session' && (database.name !== resolveDatabaseName() || capturedGeneration !== generation)) return false;
            await transact(store, key, record, true);
            if (store === 'session' && (capturedGeneration !== generation || pendingLatest.get(queueKey) !== record || database?.name !== resolveDatabaseName())) return false;`);
  out = replaceExactOnce(out, label, 'volatile-session',
    "        } else {\n          memory.set(queueKey, record);",
    "        } else {\n          memory.set(queueKey, record);\n          if (store === 'session') return false;");
  out = replaceExactOnce(
    out,
    label,
    'expose-close-handle',
    [
      '  window.SummonCache = Object.freeze({',
      '    ready, applySync, resetHistory, removeRoom: id => removeRoom(nodeKey(id)),',
    ].join('\n'),
    [
      '  function close() {',
      '    generation++;',
      '    pendingLatest.clear();',
      '    memory.clear();',
      '    try { database?.close(); } catch {}',
      '    database = null;',
      '    storageStatus.persistent = false;',
      '  }',
      '  window.SummonCache = Object.freeze({',
      '    ready, close, applySync, resetHistory, removeRoom: id => removeRoom(nodeKey(id)),',
      '    get sessionObserved() { return sessionObserved; },',
    ].join('\n'),
  );
  return out;
}

// Scoped hubCrossReplies, broken-target send lock, and 20 MiB Hub upload limits in app/state.js.
export function scopeState(code, label) {
  let out = code;
  out = replaceExactOnce(
    out,
    label,
    'scoped-hub-cross-replies',
    '  exitingHubItems:new Map(), hubIdeaBusy:new Set(), hubCrossReply:null, draftIdeaTweak:null,',
    [
      '  exitingHubItems:new Map(), hubIdeaBusy:new Set(), hubCrossReplies:{},',
      '  get hubCrossReply() { return this.hubCrossReplies[composerKey(this.roomId)] ?? null; },',
      '  set hubCrossReply(val) { const k = composerKey(this.roomId); if (val) this.hubCrossReplies[k] = val; else delete this.hubCrossReplies[k]; },',
      '  draftIdeaTweak:null,',
    ].join('\n'),
  );
  out = replaceExactOnce(
    out,
    label,
    'hub-upload-cap-and-broken-cross-reply-guard',
    [
      'export const attachmentLimit = 8, attachmentMaxBytes = 100 * 1024 * 1024, attachmentStreamThreshold = 5 * 1024 * 1024;',
      '',
      'export const attachmentDrafts = (roomId = ui.roomId) => ui.draftAttachments[composerKey(roomId)] || [];',
      '',
      'const attachmentBusy = (roomId = ui.roomId) => attachmentDrafts(roomId).some(item => item.status !== ' + "'ready'" + ');',
      '',
      'export const sendBusy = (roomId = ui.roomId) => !ui.protocolReady || ui.sendingRooms.has(composerKey(roomId)) || attachmentBusy(roomId);',
    ].join('\n'),
    [
      'export function isBrokenCrossReply(cr) {',
      '  if (!cr || typeof cr !== "object") return true;',
      '  if (cr.invalid || typeof cr.roomId !== "string" || !cr.roomId.trim()) return true;',
      '  if (ui.stateSnapshot || ui.protocolReady) {',
      '    const target = roomById(cr.roomId);',
      '    if (!target || isArchivedRoom(target) || isSummonHubRoom(target)) return true;',
      '  }',
      '  return false;',
      '}',
      '',
      'export const attachmentLimit = 8, attachmentMaxBytes = 20 * 1024 * 1024, attachmentStreamThreshold = 1024 * 1024;',
      '',
      'export const attachmentDrafts = (roomId = ui.roomId) => ui.draftAttachments[composerKey(roomId)] || [];',
      '',
      "const attachmentBusy = (roomId = ui.roomId) => attachmentDrafts(roomId).some(item => item.status !== 'ready');",
      '',
      'export const sendBusy = (roomId = ui.roomId) => !ui.protocolReady || ui.sendingRooms.has(composerKey(roomId)) || attachmentBusy(roomId) || Boolean(isSummonHubRoom(roomId) && ui.hubCrossReplies[composerKey(roomId)] && isBrokenCrossReply(ui.hubCrossReplies[composerKey(roomId)]));',
    ].join('\n'),
  );
  return out;
}

const snapshotHubCrossRepliesSource = [
  'export function clientSessionSnapshot() {',
  '  const drafts = { ...ui.drafts };',
  '  const targets = { ...ui.draftTargets };',
  '  const references = { ...ui.draftReferences };',
  '  const replies = { ...ui.draftReplies };',
  '  const tasks = { ...ui.draftTaskByRoom };',
  '  const rawAttachments = { ...ui.draftAttachments };',
  '  for (const map of [ui.canvasDesignModeByRoom, ui.canvasPrefillByRoom]) {',
  '    for (const [ck, mode] of Object.entries(map || {})) {',
  '      const saved = mode?.savedDraft;',
  '      if (!saved) continue;',
  "      drafts[ck] = saved.text || '';",
  '      targets[ck] = Array.isArray(saved.targets) ? saved.targets : [];',
  '      references[ck] = Array.isArray(saved.references) ? saved.references : [];',
  '      rawAttachments[ck] = Array.isArray(saved.attachments) ? saved.attachments : [];',
  '      if (saved.reply) replies[ck] = saved.reply;',
  '      else delete replies[ck];',
  '      if (saved.task) tasks[ck] = saved.task;',
  '      else delete tasks[ck];',
  '    }',
  '  }',
  '  const attachments = Object.fromEntries(Object.entries(rawAttachments).map(([id, items]) => [id, (items || []).map(({ preview, ...item }) => item)]));',
  '  const localMessages = Object.fromEntries(Object.entries(ui.localMessages).map(([id, entries]) => [id, Object.values(entries)]));',
  '  return { nodeId:activeNodeId(), tasks, historyEpoch:ui.historyEpoch, roomId:ui.roomId, mobileRoom:ui.mobileRoom, drafts, targets,',
  '    references, attachments, localMessages, replies };',
  '}',
].join('\n');

const snapshotHubCrossRepliesLite = [
  'function serializeHubCrossReplies(source = ui.hubCrossReplies) {',
  '  const out = {};',
  '  for (const [k, cr] of Object.entries(source || {})) {',
  '    if (!cr || typeof cr !== "object") continue;',
  '    out[k] = {',
  '      roomId: typeof cr.roomId === "string" ? cr.roomId : "",',
  '      roomName: typeof cr.roomName === "string" ? cr.roomName : "",',
  '      messageId: cr.messageId || null,',
  '      taskId: cr.taskId || null,',
  '      senderId: cr.senderId || null,',
  '      senderName: typeof cr.senderName === "string" ? cr.senderName : "",',
  '      preview: typeof cr.preview === "string" ? cr.preview : "",',
  '      hubKey: cr.hubKey || null,',
  '      ...(cr.invalid ? { invalid: true, error: cr.error || "" } : {}),',
  '    };',
  '  }',
  '  return out;',
  '}',
  '',
  'export function clientSessionSnapshot() {',
  '  const drafts = { ...ui.drafts };',
  '  const targets = { ...ui.draftTargets };',
  '  const references = { ...ui.draftReferences };',
  '  const replies = { ...ui.draftReplies };',
  '  const tasks = { ...ui.draftTaskByRoom };',
  '  const rawAttachments = { ...ui.draftAttachments };',
  '  for (const map of [ui.canvasDesignModeByRoom, ui.canvasPrefillByRoom]) {',
  '    for (const [ck, mode] of Object.entries(map || {})) {',
  '      const saved = mode?.savedDraft;',
  '      if (!saved) continue;',
  "      drafts[ck] = saved.text || '';",
  '      targets[ck] = Array.isArray(saved.targets) ? saved.targets : [];',
  '      references[ck] = Array.isArray(saved.references) ? saved.references : [];',
  '      rawAttachments[ck] = Array.isArray(saved.attachments) ? saved.attachments : [];',
  '      if (saved.reply) replies[ck] = saved.reply;',
  '      else delete replies[ck];',
  '      if (saved.task) tasks[ck] = saved.task;',
  '      else delete tasks[ck];',
  '    }',
  '  }',
  '  const attachments = Object.fromEntries(Object.entries(rawAttachments).map(([id, items]) => [id, (items || []).map(({ preview, ...item }) => item)]));',
  '  const localMessages = Object.fromEntries(Object.entries(ui.localMessages).map(([id, entries]) => [id, Object.values(entries)]));',
  '  return { nodeId:activeNodeId(), tasks, historyEpoch:ui.historyEpoch, roomId:ui.roomId, mobileRoom:ui.mobileRoom, drafts, targets,',
  '    references, attachments, localMessages, replies, hubCrossReplies:serializeHubCrossReplies(),',
  '    userId:window.SummonLiteScope.getScope().userId, creatingRoom:ui.creatingRoom, draftWorkspaceIds:ui.draftWorkspaceIds };',
  '}',
].join('\n');

const restoreScopedNodeAndCrossRepliesLite = [
  'function restoreHubCrossReplies(rawMap) {',
  '  const restored = {};',
  '  for (const [key, cr] of Object.entries(rawMap || {})) {',
  '    if (cr === null || cr === undefined) continue;',
  '    const validObj = cr && typeof cr === "object" && !Array.isArray(cr);',
  '    const roomId = validObj && typeof cr.roomId === "string" ? cr.roomId.trim() : "";',
  '    if (!validObj || !roomId || cr.invalid) {',
  '      restored[key] = {',
  '        invalid: true,',
  '        roomId,',
  '        roomName: validObj && typeof cr.roomName === "string" && cr.roomName ? cr.roomName : "原群",',
  '        messageId: validObj ? (cr.messageId || null) : null,',
  '        taskId: validObj ? (cr.taskId || null) : null,',
  '        senderId: null,',
  '        senderName: validObj && typeof cr.senderName === "string" ? cr.senderName : "",',
  '        preview: validObj && typeof cr.preview === "string" && cr.preview ? cr.preview : "跨群回复目标恢复失败",',
  '        hubKey: validObj ? (cr.hubKey || null) : null,',
  '        error: (validObj && cr.error) || "跨群回复目标恢复失败，已保留草稿并阻止误发，请点右侧 × 解除后再处理",',
  '      };',
  '      continue;',
  '    }',
  '    restored[key] = {',
  '      roomId,',
  '      roomName: typeof cr.roomName === "string" && cr.roomName ? cr.roomName : "群聊",',
  '      messageId: cr.messageId || null,',
  '      taskId: cr.taskId || null,',
  '      senderId: cr.senderId || null,',
  '      senderName: typeof cr.senderName === "string" && cr.senderName ? cr.senderName : "伙伴",',
  '      preview: typeof cr.preview === "string" && cr.preview ? cr.preview : "提问",',
  '      hubKey: cr.hubKey || null,',
  '      hubItem: null,',
  '    };',
  '  }',
  '  return restored;',
  '}',
  '',
  'export function restoreClientSession(saved) {',
  '  if (!saved || typeof saved !== "object") return;',
  '  const current = activeNodeId();',
  '  let owner = saved.nodeId;',
  '  if (owner === undefined) owner = current;',
  '  if (!current || owner !== current) return;',
  '  ui.roomId = saved.roomId ?? ui.roomId; ui.mobileRoom = !!saved.mobileRoom;',
  '  const scoped = values => Object.fromEntries(Object.entries(values || {}).map(([key, value]) =>',
  "    [key.startsWith('[') ? key : composerKey(key, owner), value]).filter(([k]) => {",
  '      try { const [n, r] = JSON.parse(k); return n === current && typeof r === "string" && r.length > 0; } catch { return false; }',
  '    }));',
  '  ui.drafts = scoped(saved.drafts); ui.draftTargets = scoped(saved.targets); ui.draftReferences = scoped(saved.references);',
  '  ui.draftReplies = scoped(saved.replies); ui.draftTaskByRoom = scoped(saved.tasks);',
  '  ui.hubCrossReplies = restoreHubCrossReplies(scoped(saved.hubCrossReplies));',
  '  ui.creatingRoom = !!saved.creatingRoom;',
  '  ui.draftWorkspaceIds = Array.isArray(saved.draftWorkspaceIds) ? saved.draftWorkspaceIds : [];',
].join('\n');

// Persist hubCrossReplies with drafts, reject cross-node writes on pagehide, and guard failed restores in app/session.js.
export function scopeDrafts(code, label) {
  let out = code;
  out = replaceExactOnce(
    out,
    label,
    'snapshot-hub-cross-replies',
    snapshotHubCrossRepliesSource,
    snapshotHubCrossRepliesLite,
  );
  const persistStart = out.indexOf('export function persistClientSession() {');
  const persistEnd = out.indexOf('export function restoreClientSession(saved) {');
  if (persistStart < 0 || persistEnd <= persistStart) throw new Error('Missing Lite session persistence anchors');
  out = replaceExactOnce(out, label, 'commit-scoped-snapshot',
    out.slice(persistStart, persistEnd),
    `import { saveSnapshot } from '../lite-session.js';

export function persistClientSession(force = false) {
  if (sessionPersistTimer) { clearTimeout(sessionPersistTimer); sessionPersistTimer = 0; }
  return saveSnapshot(clientSessionSnapshot, updateDraftKey, force === true);
}

`);
  out = replaceExactOnce(
    out,
    label,
    'restore-scoped-node-and-cross-replies',
    [
      'export function restoreClientSession(saved) {',
      '  if (!saved) return;',
      '  let owner = saved.nodeId;',
      '  if (owner === undefined) {',
      '    owner = activeNodeId();',
      "    try { owner = localStorage.getItem('summon:hub:active-node:v1') ?? owner; } catch {}",
      '  }',
      '  if (owner === activeNodeId()) { ui.roomId = saved.roomId ?? ui.roomId; ui.mobileRoom = !!saved.mobileRoom; }',
      '  const scoped = values => Object.fromEntries(Object.entries(values || {}).map(([key, value]) =>',
      "    [key.startsWith('[') ? key : composerKey(key, owner), value]));",
      '  ui.drafts = scoped(saved.drafts); ui.draftTargets = scoped(saved.targets); ui.draftReferences = scoped(saved.references);',
      '  ui.draftReplies = scoped(saved.replies); ui.draftTaskByRoom = scoped(saved.tasks);',
    ].join('\n'),
    restoreScopedNodeAndCrossRepliesLite,
  );
  return out;
}

// All composer fields, including an empty reply map, come from one snapshot.
export function restoreRoomData(code, label) {
  let out = "import { restoreSnapshot } from '../lite-session.js';\n" + code;
  out = replaceExactOnce(out, label, 'restore-one-snapshot',
    `    let savedUpdateSession;
    try { savedUpdateSession = JSON.parse(sessionStorage.getItem(updateDraftKey) || localStorage.getItem(updateDraftKey) || 'null'); } catch {}
    if (generation === ui.nodeGeneration && cached) ui.historyEpoch = cached.snapshot.historyEpoch ?? null;
    restoreClientSession(session);
    if (savedUpdateSession) restoreClientSession({ ...session, ...savedUpdateSession, attachments: { ...session?.attachments, ...savedUpdateSession.attachments } });`,
    `    if (generation !== ui.nodeGeneration) return;
    if (cached) ui.historyEpoch = cached.snapshot.historyEpoch ?? null;
    restoreSnapshot(session, updateDraftKey, restoreClientSession);`);
  return replaceExactOnce(out, label, 'clear-only-after-commit',
    `    const saved = await persistClientSession();
    if (saved && cache?.status.persistent) {
      try { sessionStorage.removeItem(updateDraftKey); localStorage.removeItem(updateDraftKey); } catch {}
    }`,
    '    if (generation === ui.nodeGeneration) await persistClientSession();');
}
