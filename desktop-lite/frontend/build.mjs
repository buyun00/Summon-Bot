import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const frontendSrcDir = dirname(fileURLToPath(import.meta.url));
const liteDir = resolve(frontendSrcDir, '..');
const repoRoot = resolve(liteDir, '..');
const webFrontendDir = join(repoRoot, 'web', 'frontend');
const webAssetsManifestPath = join(repoRoot, 'web', 'backend', 'frontend-assets.mjs');
const releaseJsonPath = join(repoRoot, 'release.json');
const distDir = join(liteDir, 'dist');

function normalizeLf(text) {
  return String(text).replace(/\r\n/g, '\n');
}

function replaceExactOnce(content, fileLabel, stepLabel, target, replacement) {
  const normTarget = normalizeLf(target);
  const normReplacement = normalizeLf(replacement);
  const firstIdx = content.indexOf(normTarget);
  if (firstIdx === -1) {
    throw new Error(`[lite-frontend-build] Transform failed in ${fileLabel} (${stepLabel}): target anchor not found.`);
  }
  const secondIdx = content.indexOf(normTarget, firstIdx + normTarget.length);
  if (secondIdx !== -1) {
    throw new Error(`[lite-frontend-build] Transform failed in ${fileLabel} (${stepLabel}): target anchor matched multiple times.`);
  }
  return content.slice(0, firstIdx) + normReplacement + content.slice(firstIdx + normTarget.length);
}

async function copyDirectoryRecursive(srcDir, destDir) {
  await mkdir(destDir, { recursive: true });
  const entries = await readdir(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = join(srcDir, entry.name);
    const destPath = join(destDir, entry.name);
    if (entry.isDirectory()) {
      await copyDirectoryRecursive(srcPath, destPath);
    } else if (entry.isFile()) {
      await copyFile(srcPath, destPath);
    }
  }
}

async function transformDistFile(relPath, transformFn) {
  const absPath = join(distDir, relPath);
  const raw = await readFile(absPath, 'utf8');
  const normalized = normalizeLf(raw);
  const next = await transformFn(normalized, relPath.replace(/\\/g, '/'));
  if (next === normalized) {
    throw new Error(`[lite-frontend-build] Transform produced no changes for ${relPath}`);
  }
  await writeFile(absPath, next, 'utf8');
}

async function collectFiles(dir) {
  const out = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await collectFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

async function readReleaseMeta() {
  const raw = await readFile(releaseJsonPath, 'utf8');
  const parsed = JSON.parse(raw);
  if (typeof parsed?.version !== 'string' || !parsed.version.trim()) {
    throw new Error('[lite-frontend-build] release.json is missing a valid version string.');
  }
  return {
    version: parsed.version.trim(),
    buildNumber: Number.isInteger(parsed.buildNumber) ? parsed.buildNumber : 0,
  };
}

async function build() {
  const webStat = await stat(webFrontendDir).catch(() => null);
  if (!webStat?.isDirectory()) {
    throw new Error(`[lite-frontend-build] Missing upstream web/frontend directory at ${webFrontendDir}`);
  }

  const releaseMeta = await readReleaseMeta();

  await rm(distDir, { recursive: true, force: true });
  await copyDirectoryRecursive(webFrontendDir, distDir);

  // 1. Write release metadata and copy clean Lite module boundary replacements.
  await writeFile(
    join(distDir, 'lite-release.js'),
    `window.__SUMMON_LITE_RELEASE__ = Object.freeze(${JSON.stringify(releaseMeta)});\n`,
    'utf8',
  );

  const moduleOverlays = [
    ['lite-bootstrap.js', 'lite-bootstrap.js'],
    ['lite-hub.js', 'hub.js'],
    ['lite-onboarding.js', 'onboarding.js'],
    ['lite-clients.js', 'clients.js'],
    ['lite-preview.js', 'lite-preview.js'],
    ['lite.css', 'lite.css'],
  ];
  for (const [srcName, destName] of moduleOverlays) {
    const srcContent = normalizeLf(await readFile(join(frontendSrcDir, srcName), 'utf8'));
    await writeFile(join(distDir, destName), srcContent, 'utf8');
  }

  // 2. Build-time SVG sprite injection + Lite script/style assembly in index.html.
  const rawSprite = normalizeLf(await readFile(join(webFrontendDir, 'icons', 'ai-brands.svg'), 'utf8'));
  const hiddenSprite = replaceExactOnce(
    rawSprite,
    'icons/ai-brands.svg',
    'hide-root-svg',
    '<svg ',
    '<svg aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden;pointer-events:none;fill:currentColor;stroke:none" ',
  );

  await transformDistFile('index.html', (html, label) => {
    let out = html;
    out = replaceExactOnce(out, label, 'document-title', '<title>Summon Bot</title>', '<title>Summon Bot Lite</title>');
    out = replaceExactOnce(
      out,
      label,
      'inject-lite-bootstrap',
      '  <script defer src="/hub.js"></script>',
      [
        '  <link rel="stylesheet" href="/lite.css">',
        '  <script src="/lite-release.js"></script>',
        '  <script src="/lite-bootstrap.js"></script>',
        '  <script defer src="/hub.js"></script>',
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'inject-lite-preview',
      '  <script type="module" src="/app.js"></script>',
      [
        '  <script type="module" src="/lite-preview.js"></script>',
        '  <script type="module" src="/app.js"></script>',
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'suppress-full-client-download-banner-button',
      '<button type="button" data-action="client-downloads" data-protocol-download hidden>客户端下载</button>',
      '<span data-protocol-download hidden></span>',
    );
    out = replaceExactOnce(out, label, 'inject-model-icon-sprite', '<!-- MODEL_ICON_SPRITE -->', hiddenSprite);
    return out;
  });

  // 3. Account + Node isolated IndexedDB & reload-freeze guards in cache.js.
  await transformDistFile('cache.js', (code, label) => {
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
        '    if (window.SummonLiteScope?.isFreezing?.() || !resolveDatabaseName()) return Promise.resolve(false);',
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
      ].join('\n'),
    );
    return out;
  });

  // 4. Scoped hubCrossReplies, broken-target send lock, and 20 MiB Hub upload limits in app/state.js.
  await transformDistFile('app/state.js', (code, label) => {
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
  });

  // 5. Persist hubCrossReplies with drafts, reject cross-node writes on pagehide, and guard failed restores in app/session.js.
  await transformDistFile('app/session.js', (code, label) => {
    let out = code;
    out = replaceExactOnce(
      out,
      label,
      'snapshot-hub-cross-replies',
      [
        'export function clientSessionSnapshot() {',
        '  const attachments = Object.fromEntries(Object.entries(ui.draftAttachments).map(([id, items]) => [id, items.map(({ preview, ...item }) => item)]));',
        '  const localMessages = Object.fromEntries(Object.entries(ui.localMessages).map(([id, entries]) => [id, Object.values(entries)]));',
        '  return { nodeId:activeNodeId(), tasks:ui.draftTaskByRoom, historyEpoch:ui.historyEpoch, roomId:ui.roomId, mobileRoom:ui.mobileRoom, drafts:ui.drafts, targets:ui.draftTargets,',
        '    references:ui.draftReferences, attachments, localMessages, replies:ui.draftReplies };',
        '}',
      ].join('\n'),
      [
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
        '  const attachments = Object.fromEntries(Object.entries(ui.draftAttachments).map(([id, items]) => [id, items.map(({ preview, ...item }) => item)]));',
        '  const localMessages = Object.fromEntries(Object.entries(ui.localMessages).map(([id, entries]) => [id, Object.values(entries)]));',
        '  return { nodeId:activeNodeId(), tasks:ui.draftTaskByRoom, historyEpoch:ui.historyEpoch, roomId:ui.roomId, mobileRoom:ui.mobileRoom, drafts:ui.drafts, targets:ui.draftTargets,',
        '    references:ui.draftReferences, attachments, localMessages, replies:ui.draftReplies, hubCrossReplies:serializeHubCrossReplies() };',
        '}',
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'block-pagehide-write-during-freeze',
      [
        'export function schedulePersistClientSession(delay = 500) {',
        '  if (!ui.cacheReady || !globalThis.SummonCache) return;',
        '  if (sessionPersistTimer) clearTimeout(sessionPersistTimer);',
        '  sessionPersistTimer = setTimeout(() => {',
        '    sessionPersistTimer = 0;',
        '    persistClientSession();',
        '  }, delay);',
        '}',
        'export function persistClientSession() {',
        '  if (sessionPersistTimer) { clearTimeout(sessionPersistTimer); sessionPersistTimer = 0; }',
        '  if (!ui.cacheReady || !globalThis.SummonCache) return;',
      ].join('\n'),
      [
        'function canPersistCurrentNodeSession() {',
        '  if (window.SummonLiteScope?.isFreezing?.()) return false;',
        '  const current = activeNodeId();',
        '  const locked = window.SummonLiteScope?.getScope?.()?.nodeId ?? null;',
        '  return Boolean(current && locked && current === locked);',
        '}',
        '',
        'export function schedulePersistClientSession(delay = 500) {',
        '  if (!ui.cacheReady || !globalThis.SummonCache || !canPersistCurrentNodeSession()) return;',
        '  if (sessionPersistTimer) clearTimeout(sessionPersistTimer);',
        '  sessionPersistTimer = setTimeout(() => {',
        '    sessionPersistTimer = 0;',
        '    persistClientSession();',
        '  }, delay);',
        '}',
        'export function persistClientSession() {',
        '  if (sessionPersistTimer) { clearTimeout(sessionPersistTimer); sessionPersistTimer = 0; }',
        '  if (!ui.cacheReady || !globalThis.SummonCache || !canPersistCurrentNodeSession()) return;',
      ].join('\n'),
    );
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
      [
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
      ].join('\n'),
    );
    return out;
  });

  // 6. Isolate session & update-draft snapshots by node and bind reply targets strictly to their draft source snapshot in app/room-data.js.
  await transformDistFile('app/room-data.js', (code, label) => {
    let out = code;
    out = replaceExactOnce(
      out,
      label,
      'node-isolated-draft-source-session-restore',
      [
        '  const cache = globalThis.SummonCache, generation = ui.nodeGeneration;',
        '  try {',
        '    await cache?.ready();',
        '    const [cached, session] = await Promise.all([cache?.readState(), cache?.readSession()]);',
        '    let savedUpdateSession;',
        "    try { savedUpdateSession = JSON.parse(sessionStorage.getItem(updateDraftKey) || localStorage.getItem(updateDraftKey) || 'null'); } catch {}",
        '    if (generation === ui.nodeGeneration && cached) ui.historyEpoch = cached.snapshot.historyEpoch ?? null;',
        '    restoreClientSession(session);',
        '    if (savedUpdateSession) restoreClientSession({ ...session, ...savedUpdateSession, attachments: { ...session?.attachments, ...savedUpdateSession.attachments } });',
      ].join('\n'),
      [
        '  const cache = globalThis.SummonCache, generation = ui.nodeGeneration;',
        '  let keepUpdateDraftStorage = false;',
        '  try {',
        '    await cache?.ready();',
        '    const [cached, session] = await Promise.all([cache?.readState(), cache?.readSession()]);',
        '    let savedUpdateSession;',
        '    const rawUpdateDraft = sessionStorage.getItem(updateDraftKey) || localStorage.getItem(updateDraftKey) || "";',
        '    if (rawUpdateDraft) {',
        '      try { savedUpdateSession = JSON.parse(rawUpdateDraft); } catch { keepUpdateDraftStorage = true; }',
        '    }',
        '    if (rawUpdateDraft && !keepUpdateDraftStorage && savedUpdateSession !== null && (typeof savedUpdateSession !== "object" || Array.isArray(savedUpdateSession))) {',
        '      keepUpdateDraftStorage = true;',
        '      savedUpdateSession = null;',
        '    }',
        '    if (generation === ui.nodeGeneration && cached) ui.historyEpoch = cached.snapshot.historyEpoch ?? null;',
        '    const currentNode = activeNodeId();',
        '    if (!currentNode && rawUpdateDraft) keepUpdateDraftStorage = true;',
        '    const isPlainRecord = value => Boolean(value && typeof value === "object" && !Array.isArray(value));',
        '    const hasOwn = (obj, prop) => Boolean(obj && Object.prototype.hasOwnProperty.call(obj, prop));',
        '    const scopedFields = ["drafts", "targets", "references", "attachments", "localMessages", "replies", "tasks", "hubCrossReplies"];',
        '    const inspectNodeSnapshot = snap => {',
        '      if (!currentNode || !isPlainRecord(snap)) return { matchesCurrent: false, hasForeign: false };',
        '      let hasCurrent = false, hasForeign = false;',
        '      const implicitOwner = snap.nodeId === undefined ? currentNode : snap.nodeId;',
        '      for (const field of scopedFields) {',
        '        const map = snap[field];',
        '        if (!isPlainRecord(map)) continue;',
        '        for (const key of Object.keys(map)) {',
        '          if (key.startsWith("[")) {',
        '            try {',
        '              const [n, r] = JSON.parse(key);',
        '              if (typeof r === "string" && r.length > 0) {',
        '                if (n === currentNode) hasCurrent = true;',
        '                else if (n) hasForeign = true;',
        '              }',
        '            } catch {}',
        '          } else if (key.length > 0) {',
        '            if (implicitOwner === currentNode) hasCurrent = true;',
        '            else if (implicitOwner) hasForeign = true;',
        '          }',
        '        }',
        '      }',
        '      if (snap.nodeId !== undefined) {',
        '        return { matchesCurrent: snap.nodeId === currentNode, hasForeign: snap.nodeId !== currentNode || hasForeign };',
        '      }',
        '      return { matchesCurrent: !(hasForeign && !hasCurrent), hasForeign };',
        '    };',
        '    const scopeNodeEntries = (rawMap, ownerNode) => {',
        '      if (!currentNode || !isPlainRecord(rawMap)) return {};',
        '      const out = {};',
        '      for (const [key, value] of Object.entries(rawMap)) {',
        '        const scopedKey = key.startsWith("[") ? key : JSON.stringify([ownerNode, key]);',
        '        try {',
        '          const [n, r] = JSON.parse(scopedKey);',
        '          if (n === currentNode && typeof r === "string" && r.length > 0) out[scopedKey] = value;',
        '        } catch {}',
        '      }',
        '      return out;',
        '    };',
        '    const baseInfo = inspectNodeSnapshot(session);',
        '    const updateInfo = inspectNodeSnapshot(savedUpdateSession);',
        '    if (updateInfo.hasForeign) keepUpdateDraftStorage = true;',
        '    const baseForNode = baseInfo.matchesCurrent ? session : null;',
        '    const updateForNode = updateInfo.matchesCurrent ? savedUpdateSession : null;',
        '    if (baseForNode && updateForNode) {',
        '      const baseOwner = baseForNode.nodeId === undefined ? currentNode : baseForNode.nodeId;',
        '      const updateOwner = updateForNode.nodeId === undefined ? currentNode : updateForNode.nodeId;',
        '      const updateScopedDrafts = hasOwn(updateForNode, "drafts") && isPlainRecord(updateForNode.drafts)',
        '        ? scopeNodeEntries(updateForNode.drafts, updateOwner)',
        '        : null;',
        '      const updateHasForeignDraftOnly = Boolean(',
        '        updateScopedDrafts &&',
        '        updateForNode.nodeId === undefined &&',
        '        Object.keys(updateForNode.drafts).length > 0 &&',
        '        Object.keys(updateScopedDrafts).length === 0',
        '      );',
        '      const draftFromUpdate = Boolean(updateScopedDrafts && !updateHasForeignDraftOnly);',
        '      const draftSource = draftFromUpdate ? updateForNode : baseForNode;',
        '      const draftSourceOwner = draftFromUpdate ? updateOwner : baseOwner;',
        '      const pickCompanionMap = field => {',
        '        if (draftFromUpdate) return scopeNodeEntries(draftSource[field], draftSourceOwner);',
        '        if (hasOwn(updateForNode, field) && isPlainRecord(updateForNode[field])) {',
        '          return scopeNodeEntries(updateForNode[field], updateOwner);',
        '        }',
        '        return scopeNodeEntries(draftSource[field], draftSourceOwner);',
        '      };',
        '      restoreClientSession({',
        '        ...baseForNode,',
        '        ...updateForNode,',
        '        nodeId: currentNode,',
        '        roomId: updateForNode.roomId ?? baseForNode.roomId,',
        '        mobileRoom: updateForNode.mobileRoom ?? baseForNode.mobileRoom,',
        '        historyEpoch: updateForNode.historyEpoch ?? baseForNode.historyEpoch,',
        '        outbound: draftFromUpdate ? (hasOwn(updateForNode, "outbound") ? updateForNode.outbound : undefined) : (updateForNode.outbound ?? baseForNode.outbound),',
        '        drafts: draftFromUpdate ? updateScopedDrafts : scopeNodeEntries(baseForNode.drafts, baseOwner),',
        '        hubCrossReplies: pickCompanionMap("hubCrossReplies"),',
        '        replies: pickCompanionMap("replies"),',
        '        tasks: pickCompanionMap("tasks"),',
        '        targets: pickCompanionMap("targets"),',
        '        references: pickCompanionMap("references"),',
        '        attachments: {',
        '          ...scopeNodeEntries(baseForNode.attachments, baseOwner),',
        '          ...scopeNodeEntries(updateForNode.attachments, updateOwner),',
        '        },',
        '        localMessages: hasOwn(updateForNode, "localMessages") && isPlainRecord(updateForNode.localMessages)',
        '          ? scopeNodeEntries(updateForNode.localMessages, updateOwner)',
        '          : scopeNodeEntries(baseForNode.localMessages, baseOwner),',
        '      });',
        '    } else if (updateForNode) {',
        '      const updateOwner = updateForNode.nodeId === undefined ? currentNode : updateForNode.nodeId;',
        '      restoreClientSession({',
        '        ...updateForNode,',
        '        nodeId: currentNode,',
        '        drafts: scopeNodeEntries(updateForNode.drafts, updateOwner),',
        '        hubCrossReplies: scopeNodeEntries(updateForNode.hubCrossReplies, updateOwner),',
        '        replies: scopeNodeEntries(updateForNode.replies, updateOwner),',
        '        tasks: scopeNodeEntries(updateForNode.tasks, updateOwner),',
        '        targets: scopeNodeEntries(updateForNode.targets, updateOwner),',
        '        references: scopeNodeEntries(updateForNode.references, updateOwner),',
        '        attachments: scopeNodeEntries(updateForNode.attachments, updateOwner),',
        '        localMessages: scopeNodeEntries(updateForNode.localMessages, updateOwner),',
        '      });',
        '    } else if (baseForNode) {',
        '      const baseOwner = baseForNode.nodeId === undefined ? currentNode : baseForNode.nodeId;',
        '      restoreClientSession({',
        '        ...baseForNode,',
        '        nodeId: currentNode,',
        '        drafts: scopeNodeEntries(baseForNode.drafts, baseOwner),',
        '        hubCrossReplies: scopeNodeEntries(baseForNode.hubCrossReplies, baseOwner),',
        '        replies: scopeNodeEntries(baseForNode.replies, baseOwner),',
        '        tasks: scopeNodeEntries(baseForNode.tasks, baseOwner),',
        '        targets: scopeNodeEntries(baseForNode.targets, baseOwner),',
        '        references: scopeNodeEntries(baseForNode.references, baseOwner),',
        '        attachments: scopeNodeEntries(baseForNode.attachments, baseOwner),',
        '        localMessages: scopeNodeEntries(baseForNode.localMessages, baseOwner),',
        '      });',
        '    }',
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'skip-clearing-update-draft-when-parse-failed-or-foreign',
      '    if (saved && cache?.status.persistent) {',
      '    if (saved && cache?.status.persistent && !keepUpdateDraftStorage) {',
    );
    return out;
  });

  // 7. Visual warning banner & placeholder for unrestorable hubCrossReply in app/composer.js.
  await transformDistFile('app/composer.js', (code, label) => {
    let out = code;
    out = replaceExactOnce(
      out,
      label,
      'composer-cross-room-quote-broken-state',
      [
        '  if (isSummonHubRoom(room) && ui.hubCrossReply) {',
        '    const cr = ui.hubCrossReply;',
        '    inlineQuoteItems.push(`<div class="composer-inline-quote is-reply is-cross-room">',
        '      <div class="composer-quote-body">',
        '        <span class="task-anchor-badge">回原群</span>',
        '        <span class="composer-quote-author">${esc(cr.roomName)} · ${esc(cr.senderName)}：</span>',
        '        <span class="composer-quote-text">${esc(cr.preview)}</span>',
        '      </div>',
        '      <button type="button" class="icon-button composer-quote-close" data-action="cancel-hub-cross-reply" aria-label="取消回复原群">${icon(\'close\', 14)}</button>',
        '    </div>`);',
        '  }',
      ].join('\n'),
      [
        '  if (isSummonHubRoom(room) && ui.hubCrossReply) {',
        '    const cr = ui.hubCrossReply;',
        '    const targetRoom = cr.roomId ? (state.rooms || []).find(r => r.id === cr.roomId && !r.archived_at) : null;',
        '    const broken = Boolean(cr.invalid || !cr.roomId || ((ui.stateSnapshot || ui.protocolReady) && (!targetRoom || isSummonHubRoom(targetRoom))));',
        '    inlineQuoteItems.push(`<div class="composer-inline-quote is-reply is-cross-room${broken ? " is-broken" : ""}"${broken ? \' role="alert"\' : ""}>',
        '      <div class="composer-quote-body">',
        '        <span class="task-anchor-badge">${broken ? "目标失效" : "回原群"}</span>',
        '        <span class="composer-quote-author">${esc(cr.roomName || "原群")}${!broken && cr.senderName ? " · " + esc(cr.senderName) : ""}：</span>',
        '        <span class="composer-quote-text">${esc(broken ? (cr.error || "原跨群回复目标无法恢复（原群不存在或已归档），已保留草稿并阻止误发，点右侧 × 解除") : cr.preview)}</span>',
        '      </div>',
        '      <button type="button" class="icon-button composer-quote-close" data-action="cancel-hub-cross-reply" aria-label="取消回复原群">${icon(\'close\', 14)}</button>',
        '    </div>`);',
        '  }',
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'composer-cross-room-placeholder',
      [
        '  const composerPlaceholder = isSummonHubRoom(room) && ui.hubCrossReply',
        '    ? `直接回复到「${ui.hubCrossReply.roomName}」…`',
      ].join('\n'),
      [
        '  const composerPlaceholder = isSummonHubRoom(room) && ui.hubCrossReply',
        '    ? (ui.hubCrossReply.invalid || ((ui.stateSnapshot || ui.protocolReady) && !(state.rooms || []).some(r => r.id === ui.hubCrossReply.roomId && !r.archived_at))',
        '        ? "跨群回复目标已失效，草稿已保留（点上方 × 解除锁定）"',
        '        : `直接回复到「${ui.hubCrossReply.roomName}」…`)',
      ].join('\n'),
    );
    return out;
  });

  // 8. Block accidental mis-send when hubCrossReply target cannot be restored & pin nodeId in app/send-message.js.
  await transformDistFile('app/send-message.js', (code, label) => {
    let out = code;
    out = replaceExactOnce(
      out,
      label,
      'import-activeNodeId-and-isBrokenCrossReply',
      [
        'import {',
        '  DRAFT_ROOM_ID, attachmentDrafts, composerKey, eggBotMember, isSummonHubRoom, messageRef,',
        '  newClientId, roomById, roomPath, sendBusy, state, ui,',
        "} from './state.js';",
      ].join('\n'),
      [
        'import {',
        '  DRAFT_ROOM_ID, activeNodeId, attachmentDrafts, composerKey, eggBotMember, isBrokenCrossReply,',
        '  isSummonHubRoom, messageRef, newClientId, roomById, roomPath, sendBusy, state, ui,',
        "} from './state.js';",
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'guard-cross-reply-submit-and-pin-node',
      [
        '  const room = roomById(form.dataset.roomId);',
        '  if (!room || sendBusy(room.id)) return;',
        "  const editor = $('#message-input', form);",
        '  const { text, mentionIds } = readComposerEditor(editor);',
        '  const attachments = attachmentDrafts(room.id), references = ui.draftReferences[composerKey(room.id)] || [];',
        '  if (!text.trim() && !attachments.length && !references.length) return;',
        '  reportComposingSignal(room.id, false);',
        '  closeComposerMentionPopover();',
        '  if (isSummonHubRoom(room) && ui.hubCrossReply) {',
        '    const target = ui.hubCrossReply;',
        '    const crossPayload = crossRoomReplyPayload(target, text, references, attachments);',
        '    const sendKey = composerKey(room.id);',
        '    ui.sendingRooms.add(sendKey);',
        '    render();',
        '    try {',
        "      await api(roomPath(target.roomId) + '/messages', 'POST', crossPayload);",
        '      for (const item of attachments) if (item.preview) URL.revokeObjectURL(item.preview);',
        "      ui.drafts[sendKey] = ''; ui.draftTargets[sendKey] = []; ui.draftAttachments[sendKey] = []; ui.draftReferences[sendKey] = [];",
        '      ui.hubCrossReply = null;',
      ].join('\n'),
      [
        '  const room = roomById(form.dataset.roomId);',
        '  if (room && isSummonHubRoom(room) && ui.hubCrossReply && isBrokenCrossReply(ui.hubCrossReply)) {',
        '    throw new Error(ui.hubCrossReply.error || `无法恢复原群「${ui.hubCrossReply.roomName || "未知群聊"}」回复目标，已保留草稿并阻止误发；请点取消跨群回复后再处理。`);',
        '  }',
        '  if (!room || sendBusy(room.id)) return;',
        '  const pinnedNodeId = activeNodeId();',
        "  const editor = $('#message-input', form);",
        '  const { text, mentionIds } = readComposerEditor(editor);',
        '  const attachments = attachmentDrafts(room.id), references = ui.draftReferences[composerKey(room.id, pinnedNodeId)] || [];',
        '  if (!text.trim() && !attachments.length && !references.length) return;',
        '  reportComposingSignal(room.id, false);',
        '  closeComposerMentionPopover();',
        '  if (isSummonHubRoom(room) && ui.hubCrossReply) {',
        '    const target = ui.hubCrossReply;',
        '    if (isBrokenCrossReply(target)) {',
        '      throw new Error(target.error || "跨群回复目标已失效，已保留草稿并阻止误发。");',
        '    }',
        '    const crossPayload = crossRoomReplyPayload(target, text, references, attachments);',
        '    const sendKey = composerKey(room.id, pinnedNodeId);',
        '    ui.sendingRooms.add(sendKey);',
        '    render();',
        '    try {',
        "      await api(roomPath(target.roomId) + '/messages', 'POST', crossPayload, { nodeId: pinnedNodeId });",
        '      for (const item of attachments) if (item.preview) URL.revokeObjectURL(item.preview);',
        "      ui.drafts[sendKey] = ''; ui.draftTargets[sendKey] = []; ui.draftAttachments[sendKey] = []; ui.draftReferences[sendKey] = [];",
        '      delete ui.hubCrossReplies[sendKey];',
      ].join('\n'),
    );
    return out;
  });

  // 9. App lifecycle hooks: session flush exposure, offline node waiting & recovery, pending room jump after reload.
  await transformDistFile('app.js', (code, label) => {
    let out = code;
    out = replaceExactOnce(
      out,
      label,
      'expose-flush-session',
      'window.SummonOpenSettings = openSettingsModal;',
      'window.SummonOpenSettings = openSettingsModal;\nwindow.SummonLiteFlushSession = persistClientSession;',
    );
    out = replaceExactOnce(
      out,
      label,
      'hub-callbacks-offline-and-update',
      [
        '  onNodesUpdated: () => {',
        '    ui.lastSidebarHtml = null;',
        '    closeFloatingMenus();',
        '    renderTopbar();',
        '    refreshOpenSettingsBody();',
        '    if (!window.SummonHub.onlineNodes().length) render();',
        '  },',
      ].join('\n'),
      [
        '  onNodesUpdated: () => {',
        '    ui.lastSidebarHtml = null;',
        '    closeFloatingMenus();',
        '    renderTopbar();',
        '    refreshOpenSettingsBody();',
        '    render();',
        '  },',
        '  onActiveNodeAvailability: online => {',
        '    if (!online) {',
        "      setProtocol(false, window.SummonHub.offlineNotice?.() || '工作电脑当前离线，正在等待恢复连接。草稿和待确认的发送已保留。');",
        '      void persistClientSession();',
        '    } else {',
        '      void refresh(true);',
        '    }',
        '  },',
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'consume-pending-cross-node-jump-and-guard-interval',
      [
        '  await restoreCachedState();',
        '  await refresh();',
        '  if (isPresenceWindowFocused()) handleWindowPresenceChange(true);',
        "  if (new URLSearchParams(location.search).get('onboarding') === 'preview') {",
        '    window.SummonOnboarding?.startPreview?.();',
        '  }',
        '}',
        '',
        'void startApp();',
        'setInterval(() => { if (!ui.streamConnected && navigator.onLine && !document.hidden) syncActiveView(); }, 3000);',
      ].join('\n'),
      [
        '  await restoreCachedState();',
        '  const pendingJump = window.SummonLiteScope?.consumePendingRoomJump?.(',
        '    window.SummonHub?.state?.user?.id,',
        '    window.SummonHub?.state?.activeNodeId,',
        '  );',
        '  if (pendingJump?.roomId) {',
        '    ui.creatingRoom = false;',
        '    ui.roomId = pendingJump.roomId;',
        "    ui.view = 'chat';",
        '    ui.mobileRoom = true;',
        '  }',
        '  await refresh();',
        '  if (pendingJump?.roomId && roomById(pendingJump.roomId)) {',
        '    await selectRoom(pendingJump.roomId, null, { highlightMessageId: pendingJump.highlightMessageId });',
        '  }',
        '  if (isPresenceWindowFocused()) handleWindowPresenceChange(true);',
        '}',
        '',
        'void startApp();',
        'setInterval(() => { if (!ui.streamConnected && navigator.onLine && !document.hidden && window.SummonHub?.activeNodeOnline?.()) syncActiveView(); }, 3000);',
      ].join('\n'),
    );
    return out;
  });

  // 10. Full-page reload on cross-node selectRoom & keep room-scoped hubCrossReply intact on same-node room switch.
  await transformDistFile('app/navigation.js', (code, label) => {
    let out = code;
    out = replaceExactOnce(
      out,
      label,
      'import-activeNodeId-in-navigation',
      'import { DRAFT_ROOM_ID, botById, composerKey, roomById, state, ui } from \'./state.js\';',
      'import { DRAFT_ROOM_ID, activeNodeId, botById, composerKey, roomById, state, ui } from \'./state.js\';',
    );
    out = replaceExactOnce(
      out,
      label,
      'pin-draft-group-node',
      [
        '  const generation = ui.nodeGeneration;',
        '  const attachedWorkspaces = Array.isArray(ui.draftWorkspaceIds) ? ui.draftWorkspaceIds.filter(Boolean) : [];',
        '  try {',
        "    const room = await api('/api/rooms', 'POST', {",
        '      members: [],',
        "      mode: 'group',",
        '      auto_title: true,',
        '      skip_welcome: true,',
        '      ...(attachedWorkspaces.length ? { attached_workspaces: attachedWorkspaces } : {}),',
        '    });',
      ].join('\n'),
      [
        '  const generation = ui.nodeGeneration, pinnedNodeId = activeNodeId();',
        '  const attachedWorkspaces = Array.isArray(ui.draftWorkspaceIds) ? ui.draftWorkspaceIds.filter(Boolean) : [];',
        '  try {',
        "    const room = await api('/api/rooms', 'POST', {",
        '      members: [],',
        "      mode: 'group',",
        '      auto_title: true,',
        '      skip_welcome: true,',
        '      ...(attachedWorkspaces.length ? { attached_workspaces: attachedWorkspaces } : {}),',
        '    }, { nodeId: pinnedNodeId });',
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'pin-draft-group-queue-node',
      '    const entry = queueLocalMessage(room.id, { text, mentions, references: [], attachments: [] }, []);',
      '    const entry = queueLocalMessage(room.id, { text, mentions, references: [], attachments: [] }, [], pinnedNodeId);',
    );
    out = replaceExactOnce(
      out,
      label,
      'cross-node-reload-and-preserve-cross-reply',
      [
        '  if (nodeId && hub && nodeId !== hub.state.activeNodeId) {',
        '    const switched = await hub.switchNode(nodeId, { refresh: false });',
        '    if (!switched || nodeId !== hub.state.activeNodeId) return;',
        '    resetNodeView(nodeId);',
        "    ui.navigationSeq++; ui.creatingRoom = false; ui.roomId = id; ui.view = 'chat'; ui.mobileRoom = true;",
        '    ui.menu = null; ui.hubCrossReply = null; ui.draftIdeaTweak = null; ui.detailOpen = false; ui.profileBotId = null; ui.avatarEditing = false;',
        "    ui.roomSuspendedRuns = []; ui.roomActivities = []; ui.roomTasks = []; ui.roomWorkState = null; ui.workMenuOpen = false; ui.roomDrawerMode = 'plan'; ui.openRoomExecution = null; ui.activityTickerIndex = 0;",
        "    location.hash = 'chat';",
        '    render();',
        '    await refresh(true);',
        '    recordRoomOpenedPresence(id);',
        '    focusHighlightedMessage();',
        '    return;',
        '  }',
        "  ui.navigationSeq++; ui.creatingRoom = false; ui.roomId = id; ui.view = 'chat'; ui.mobileRoom = true;",
        '  ui.menu = null; ui.hubCrossReply = null; ui.draftIdeaTweak = null; ui.detailOpen = false; ui.profileBotId = null; ui.avatarEditing = false;',
      ].join('\n'),
      [
        '  if (nodeId && hub && nodeId !== hub.state.activeNodeId) {',
        '    await hub.switchNodeAndSelectRoom(nodeId, id, { highlightMessageId });',
        '    return;',
        '  }',
        "  ui.navigationSeq++; ui.creatingRoom = false; ui.roomId = id; ui.view = 'chat'; ui.mobileRoom = true;",
        '  ui.menu = null; ui.draftIdeaTweak = null; ui.detailOpen = false; ui.profileBotId = null; ui.avatarEditing = false;',
      ].join('\n'),
    );
    return out;
  });

  // 11. Active-node offline handshake guard (never call /api/bootstrap on an offline pinned work PC).
  await transformDistFile('app/sync.js', (code, label) => {
    return replaceExactOnce(
      code,
      label,
      'active-node-online-handshake-check',
      [
        '    if (!hub.onlineNodes().length || !hub.state.activeNodeId) {',
        '      ui.protocolReady = false;',
        "      ui.protocolNotice = '';",
        '      ui.streamConnected = hub.state.sseConnected;',
        '      return false;',
        '    }',
      ].join('\n'),
      [
        '    if (!hub.state.activeNodeId || !hub.activeNodeOnline?.()) {',
        '      ui.protocolReady = false;',
        "      ui.protocolNotice = '';",
        '      ui.streamConnected = hub.state.sseConnected;',
        "      showConnection(hub.offlineNotice?.() || '', { skipRender: true });",
        '      return false;',
        '    }',
      ].join('\n'),
    );
  });

  // 12. Unauthorized / session_changed handling & Lite protocol copy in app/client.js.
  await transformDistFile('app/client.js', (code, label) => {
    let out = code;
    out = replaceExactOnce(
      out,
      label,
      'unauthorized-and-session-changed-reload',
      [
        '      if (response.status === 401 && currentNode()) {',
        "        if (window.SummonHub?.state?.mode === 'hub') {",
        "          window.SummonHub.openAuthOverlay({ mode: 'login', dismissible: false });",
        "          throw new Error('请重新登录 Summon Bot 账号');",
        '        }',
        '        location.reload();',
        "        throw new Error('请重新输入访问 Token');",
        '      }',
      ].join('\n'),
      [
        '      if (response.status === 401 && currentNode()) {',
        '        void window.SummonHub?.handleUnauthorized?.();',
        "        throw new Error('请重新登录 Summon Bot 账号');",
        '      }',
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'handle-409-session-changed',
      '      const code = data.code ?? data.error?.code;',
      [
        '      const code = data.code ?? data.error?.code;',
        "      if (response.status === 409 && code === 'session_changed') {",
        '        void window.SummonHub?.handleUnauthorized?.();',
        "        throw Object.assign(new Error('账号会话已切换，正在重新加载'), { code, status: 409 });",
        '      }',
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'hide-protocol-download-button',
      "  $('[data-protocol-download]', banner).hidden = !ui.protocolNotice || navigator.onLine === false;",
      "  const dlEl = $('[data-protocol-download]', banner); if (dlEl) dlEl.hidden = true;",
    );
    out = replaceExactOnce(
      out,
      label,
      'lite-protocol-mismatch-copy',
      "  if (expected > protocolVersion) return '此页面需要更新。刷新页面后可继续操作，草稿会保留。';",
      "  if (expected > protocolVersion) return '远端工作电脑协议版本较新，请升级 Summon Bot Lite 客户端。草稿会保留。';",
    );
    return out;
  });

  // 13. Keep cached rooms & drafts mounted when the pinned work PC goes offline in app/chat.js.
  await transformDistFile('app/chat.js', (code, label) => {
    let out = code;
    out = replaceExactOnce(
      out,
      label,
      'keep-cached-rooms-when-active-node-offline',
      '  if (window.SummonHub?.state?.initialized && !window.SummonHub.onlineNodes().length) {',
      '  if (window.SummonHub?.state?.initialized && !window.SummonHub.activeNodeOnline?.() && !state.rooms.length) {',
    );
    out = replaceExactOnce(
      out,
      label,
      'draft-node-picker-with-pinned-offline-node',
      [
        '  const hubOnlineNodes = window.SummonHub?.onlineNodes?.() || [];',
        '  const draftNodePicker = hubOnlineNodes.length > 1',
        '    ? `<label class="draft-ws-pill has-value" style="gap:6px"><span>电脑：</span><select data-hub-select="active-node" aria-label="选择建群电脑" style="border:0;background:transparent;color:inherit;font:inherit;outline:none">${hubOnlineNodes.map(n => `<option value="${esc(n.id)}" ${n.id === window.SummonHub.state.activeNodeId ? \'selected\' : \'\'}>${esc(n.name)}${n.isLocal ? \'（本机）\' : \'\'}</option>`).join(\'\')}</select></label>`',
        "    : '';",
      ].join('\n'),
      [
        '  const hubOnlineNodes = window.SummonHub?.onlineNodes?.() || [];',
        '  const pinnedNode = window.SummonHub?.activeNode?.() || null;',
        '  const pickerNodes = pinnedNode && !pinnedNode.online && hubOnlineNodes.length >= 1 ? [pinnedNode, ...hubOnlineNodes] : hubOnlineNodes;',
        '  const draftNodePicker = pickerNodes.length > 1',
        '    ? `<label class="draft-ws-pill has-value" style="gap:6px"><span>电脑：</span><select data-hub-select="active-node" aria-label="选择建群电脑" style="border:0;background:transparent;color:inherit;font:inherit;outline:none">${pickerNodes.map(n => `<option value="${esc(n.id)}" ${n.id === window.SummonHub.state.activeNodeId ? \'selected\' : \'\'} ${!n.online ? \'disabled\' : \'\'}>${esc(n.name)}${!n.online ? \'（离线 · 等待恢复）\' : \'\'}</option>`).join(\'\')}</select></label>`',
        "    : '';",
      ].join('\n'),
    );
    return out;
  });

  // 14. Enforce Hub maxUploadMb (20 MiB) & raw binary stream upload in app/attachments.js.
  await transformDistFile('app/attachments.js', (code, label) => {
    let out = code;
    out = replaceExactOnce(
      out,
      label,
      'dynamic-hub-max-upload-size-check',
      '    if (file.size > attachmentMaxBytes) { toast(`${file.name} 超过 100 MB，请选择小一些的文件。`, true); continue; }',
      [
        '    const maxMb = Number(window.SummonHub?.state?.maxUploadMb) || Math.round(attachmentMaxBytes / (1024 * 1024));',
        '    const maxBytes = maxMb * 1024 * 1024;',
        '    if (file.size > maxBytes) { toast(`${file.name} 超过中枢 ${maxMb} MB 上传上限，请选择小一些的文件。`, true); continue; }',
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'stream-upload-node-url-and-framing-safety',
      [
        '    const mimeType = item.file.type || \'application/octet-stream\';',
        '    const useStream = item.file.size > attachmentStreamThreshold || /^(?:video|audio)\\//i.test(mimeType);',
        '    let attachment;',
        '    if (useStream) {',
        "      const baseUrl = window.SummonHub?.apiPath?.('/api/attachments', nodeId) || '/api/attachments';",
        "      const sep = baseUrl.includes('?') ? '&' : '?';",
        "      const targetUrl = `${baseUrl}${sep}name=${encodeURIComponent(item.name || 'attachment')}`;",
        '      const response = await fetch(targetUrl, {',
        "        method: 'POST',",
        '        headers: {',
        "          'X-Summon-Protocol': String(protocolVersion),",
        "          'X-Summon-Client-Id': item.key,",
        "          'Content-Type': mimeType,",
        "          'X-Attachment-Name': encodeURIComponent(item.name || 'attachment'),",
        '        },',
        '        body: item.file,',
        '      });',
        '      const data = await response.json().catch(() => ({}));',
        '      if (!response.ok) throw new Error(data?.error?.message || data?.error || `附件上传失败（${response.status}）`);',
        '      attachment = data;',
      ].join('\n'),
      [
        '    const maxMb = Number(window.SummonHub?.state?.maxUploadMb) || Math.round(attachmentMaxBytes / (1024 * 1024));',
        '    if (item.file.size > maxMb * 1024 * 1024) throw new Error(`文件超过中枢 ${maxMb} MB 上传限制`);',
        "    const mimeType = item.file.type || 'application/octet-stream';",
        '    const useStream = item.file.size > attachmentStreamThreshold || /^(?:video|audio)\\//i.test(mimeType);',
        '    let attachment;',
        '    if (useStream) {',
        "      const baseUrl = window.SummonHub.apiPath('/api/attachments', nodeId);",
        "      const sep = baseUrl.includes('?') ? '&' : '?';",
        "      const targetUrl = `${baseUrl}${sep}name=${encodeURIComponent(item.name || 'attachment')}`;",
        "      const streamContentType = /^application\\/json\\b/i.test(mimeType) ? 'application/octet-stream' : mimeType;",
        '      const response = await fetch(targetUrl, {',
        "        method: 'POST',",
        '        headers: {',
        "          'X-Summon-Protocol': String(protocolVersion),",
        "          'X-Summon-Client-Id': item.key,",
        "          'Content-Type': streamContentType,",
        "          'X-Attachment-Name': encodeURIComponent(item.name || 'attachment'),",
        '        },',
        '        body: item.file,',
        '      });',
        '      const data = await response.json().catch(() => ({}));',
        "      if (response.status === 401 || (response.status === 409 && data?.code === 'session_changed')) {",
        '        void window.SummonHub?.handleUnauthorized?.();',
        "        throw new Error('请重新登录 Summon Bot 账号');",
        '      }',
        '      if (response.status === 413) throw new Error(data?.error?.message || data?.error || `文件超过中枢 ${maxMb} MB 上传上限`);',
        '      if (!response.ok) throw new Error(data?.error?.message || data?.error || `附件上传失败（${response.status}）`);',
        '      attachment = data;',
      ].join('\n'),
    );
    return out;
  });

  // 15. Update native file drop size message in app/editor-events.js (consistent 20 MB copy).
  await transformDistFile('app/editor-events.js', (code, label) => {
    return replaceExactOnce(
      code,
      label,
      'drop-max-bytes-copy',
      "      toast(`${meta?.name || '文件'} 超过 100 MB，请选择小一些的文件。`, true);",
      "      toast(`${meta?.name || '文件'} 超过中枢 20 MB 上传上限，请选择小一些的文件。`, true);",
    );
  });

  // 16. Route open-attachment through in-app SummonLitePreview (no window.open('_blank')) in app/actions/room.js.
  await transformDistFile('app/actions/room.js', (code, label) => {
    return replaceExactOnce(
      code,
      label,
      'in-app-attachment-preview',
      [
        "  async 'open-attachment'({ element }) {",
        "    const url = element?.dataset?.url || '';",
        "    const view = element?.dataset?.view || '';",
        "    const fileId = element?.dataset?.fileId || '';",
        "    const name = element?.dataset?.name || 'file';",
        '    if (window.SummonDesktop?.openAttachment && url) {',
        '      try {',
        '        await window.SummonDesktop.openAttachment({ url, name });',
        '      } catch (error) {',
        "        const message = String(error?.message || '').replace(/^Error invoking remote method '[^']+':\\s*(?:Error:\\s*)?/i, '').trim();",
        "        toast(message || '无法使用默认程序打开文件', true);",
        '      }',
        '      return;',
        '    }',
        "    if (fileId) return openReference({ kind: 'file', id: fileId });",
        "    if (view) { window.open(view, '_blank', 'noopener,noreferrer'); return; }",
        "    if (url) { window.open(url, '_blank', 'noopener,noreferrer'); return; }",
        '    return;',
        '  },',
      ].join('\n'),
      [
        "  async 'open-attachment'({ element }) {",
        "    const url = element?.dataset?.url || '';",
        "    const view = element?.dataset?.view || '';",
        "    const fileId = element?.dataset?.fileId || '';",
        "    const name = element?.dataset?.name || 'file';",
        '    if (window.SummonLitePreview?.openAttachment) {',
        '      return window.SummonLitePreview.openAttachment({ url, view, fileId, name, openReference });',
        '    }',
        "    if (fileId) return openReference({ kind: 'file', id: fileId });",
        '  },',
      ].join('\n'),
    );
  });

  // 17. Workspace live-file preview & direct same-origin /nodes/... <a download> in app/references.js.
  await transformDistFile('app/references.js', (code, label) => {
    return replaceExactOnce(
      code,
      label,
      'workspace-file-in-app-preview-and-direct-download',
      [
        "    const imageExts = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);",
        "    const textExts = new Set(['.txt', '.md', '.markdown', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.html', '.htm', '.xml', '.yml', '.yaml', '.csv', '.py', '.sh', '.ps1', '.swift', '.kt', '.java', '.go', '.rs', '.c', '.h', '.cpp', '.sql', '.log', '.toml', '.ini', '.env']);",
        "    let previewHtml = '';",
        '    if (imageExts.has(ext)) {',
        '      previewHtml = `<div class="ws-preview-box"><img class="ws-preview-image" src="${esc(previewUrl)}" alt="${esc(fileName)}"></div>`;',
        '    } else if (textExts.has(ext) && contentLength <= 131072) {',
        '      try {',
        '        const res = await fetch(previewUrl);',
        '        if (res.ok) previewHtml = `<pre class="execution-output ws-preview-text">${esc(await res.text())}</pre>`;',
        '      } catch {}',
        '    }',
        "    return openModal('工作区活文件', ws?.name || ref.workspace_id,",
        '      `<p><strong>${esc(fileName)}</strong></p><p><small>${esc(ref.path)}</small></p>` +',
        '      previewHtml +',
        '      `<div style="display:flex;gap:10px;margin-top:14px">',
        '         <a class="primary-button" href="${esc(previewUrl)}" target="_blank" rel="noopener noreferrer">新标签页预览</a>',
        '         <a class="secondary-button" href="${esc(downloadUrl)}" download="${esc(fileName)}">流式下载</a>',
        '       </div>`);',
      ].join('\n'),
      [
        "    const imageExts = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.apng']);",
        "    const videoExts = new Set(['.mp4', '.webm', '.mov', '.m4v']);",
        "    const audioExts = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac']);",
        "    const textExts = new Set(['.txt', '.md', '.markdown', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.css', '.html', '.htm', '.svg', '.xml', '.yml', '.yaml', '.csv', '.py', '.sh', '.ps1', '.swift', '.kt', '.java', '.go', '.rs', '.c', '.h', '.cpp', '.sql', '.log', '.toml', '.ini', '.env']);",
        "    let previewHtml = '';",
        '    if (imageExts.has(ext)) {',
        '      previewHtml = `<div class="ws-preview-box"><img class="ws-preview-image" src="${esc(previewUrl)}" alt="${esc(fileName)}"></div>`;',
        '    } else if (videoExts.has(ext)) {',
        '      previewHtml = `<div class="lite-preview-media"><video controls preload="metadata" src="${esc(downloadUrl)}"></video></div>`;',
        '    } else if (audioExts.has(ext)) {',
        '      previewHtml = `<div class="lite-preview-media"><audio controls preload="metadata" src="${esc(downloadUrl)}"></audio></div>`;',
        '    } else if (textExts.has(ext) && contentLength <= 262144) {',
        '      try {',
        '        const res = await fetch(previewUrl);',
        '        if (res.ok) previewHtml = `<pre class="execution-output ws-preview-text">${esc(await res.text())}</pre>`;',
        '      } catch {}',
        '    }',
        "    return openModal('远端工作区活文件', ws?.name || ref.workspace_id,",
        '      `<p><strong>${esc(fileName)}</strong></p><p><small>${esc(ref.path)}</small></p>` +',
        '      previewHtml +',
        '      `<div class="lite-preview-actions">',
        '         <a class="primary-button" href="${esc(downloadUrl)}" download="${esc(fileName)}">下载到当前电脑</a>',
        '       </div>`);',
      ].join('\n'),
    );
  });

  // 18. Remote-only settings panels (no local loopback label, no local onboarding preview, no full-version update guidance).
  await transformDistFile('app/settings.js', (code, label) => {
    let out = code;
    out = replaceExactOnce(
      out,
      label,
      'rename-updates-tab-to-about',
      "  { id: 'updates', title: '更新', icon: 'install' },",
      "  { id: 'updates', title: '关于', icon: 'info' },",
    );
    out = replaceExactOnce(
      out,
      label,
      'settings-node-selector-with-pinned-offline-node',
      [
        'function renderSettingsNodeSelector() {',
        '  const hub = window.SummonHub;',
        '  const online = hub?.onlineNodes?.() || [];',
        "  if (online.length <= 1) return '';",
        '  return `<div class="hub-node-selector-bar"><span>当前配置的电脑：</span><select data-hub-select="active-node" aria-label="切换配置的电脑">${online.map(n => `<option value="${esc(n.id)}" ${n.id === hub.state.activeNodeId ? \'selected\' : \'\'}>${esc(n.name)}${n.isLocal ? \'（本机）\' : \'\'}</option>`).join(\'\')}</select></div>`;',
        '}',
      ].join('\n'),
      [
        'function renderSettingsNodeSelector() {',
        '  const hub = window.SummonHub;',
        '  const online = hub?.onlineNodes?.() || [];',
        '  const pinned = hub?.activeNode?.() || null;',
        '  const list = pinned && !pinned.online && online.length >= 1 ? [pinned, ...online] : online;',
        "  if (list.length <= 1) return '';",
        '  return `<div class="hub-node-selector-bar"><span>当前配置的远程工作电脑：</span><select data-hub-select="active-node" aria-label="切换配置的远程工作电脑">${list.map(n => `<option value="${esc(n.id)}" ${n.id === hub.state.activeNodeId ? \'selected\' : \'\'} ${!n.online ? \'disabled\' : \'\'}>${esc(n.name)}${!n.online ? \'（离线 · 等待恢复）\' : \'\'}</option>`).join(\'\')}</select></div>`;',
        '}',
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'account-host-label',
      '  const hostLabel = location.host || location.origin;',
      "  const hostLabel = 'Summon Bot Lite';",
    );
    out = replaceExactOnce(
      out,
      label,
      'remote-connection-and-workspace-settings',
      [
        '  const isDesktop = Boolean(window.SummonDesktop?.openConnectionSettings);',
        "  const localInstance = document.documentElement.dataset.localInstance === 'true' || location.hostname === '127.0.0.1' || location.hostname === 'localhost';",
        '  const workspaces = state.workspaces || [];',
        "  const hubSection = window.SummonHub?.renderHubSettingsSection?.() || '';",
        '  return `${renderSettingsNodeSelector()}${hubSection}<div class="settings-section">',
        '      <h3 class="settings-group-label">实例</h3>',
        '      <div class="settings-card">',
        '        <div class="settings-row">',
        '          <div class="settings-row-copy">',
        "            <strong>${isDesktop ? (localInstance ? '本机正式实例' : '远程实例') : '当前服务入口'}</strong>",
        "            <small><i class=\"settings-status-dot ${connected ? 'is-ok' : 'is-warn'}\" aria-hidden=\"true\"></i>${esc(location.origin)} · ${connected ? '实时连接正常' : '连接中断'}</small>",
        '          </div>',
        '          <div class="settings-row-actions">',
        '            <button type="button" class="secondary-button small-button" data-action="refresh">重新连接</button>',
        '          </div>',
        '        </div>',
        '      </div>',
        '    </div>',
        '    <div class="settings-section">',
        '      <div class="settings-group-head">',
        '        <h3 class="settings-group-label">凭据保险箱</h3>',
        '      </div>',
        '      <div class="settings-card">',
        '        <div class="settings-row">',
        '          <div class="settings-row-copy">',
        '            <strong>凭据保险箱与隐私输入</strong>',
        '            <small>集中保存账号、密码、链接、Token 与环境变量（本机可看，AI 仅见替代符）</small>',
        '          </div>',
        '          <div class="settings-row-actions">',
        '            <button type="button" class="secondary-button small-button" data-action="open-secret-input" data-secret-tab="vault">${icon(\'shield\', 14)} 打开</button>',
        '          </div>',
        '        </div>',
        '      </div>',
        '    </div>',
        '    <div class="settings-section">',
        '      <div class="settings-group-head">',
        '        <h3 class="settings-group-label">执行目录（Workspace）</h3>',
        '        <button type="button" class="secondary-button small-button" data-action="edit-workspace">${icon(\'plus\', 14)}登记目录</button>',
        '      </div>',
        '      <div class="settings-card">',
        '        ${workspaces.length ? workspaces.map(item => `<div class="settings-row">',
        '          <div class="settings-row-copy">',
        "            <strong>${esc(item.name)} <span class=\"settings-pill\">${item.write ? '可写' : '只读'}</span></strong>",
        '            <small>${esc(item.path)}</small>',
        '          </div>',
        '          ${item.revision != null ? `<button type="button" class="secondary-button small-button" data-action="edit-workspace" data-id="${esc(item.id)}">编辑</button>` : \'\'}',
        '        </div>`).join(\'\') : \'<div class="settings-row"><div class="settings-row-copy"><strong>未登记执行目录</strong><small>登记本机项目目录后，群聊和执行引擎才能读写对应代码库</small></div></div>\'}',
        '      </div>',
        '    </div>`;',
      ].join('\n'),
      [
        '  const activeNode = window.SummonHub?.activeNode?.() || null;',
        "  const activeNodeName = activeNode ? (activeNode.name || activeNode.hostname || '远程工作电脑') : '未选择远程工作电脑';",
        '  const workspaces = state.workspaces || [];',
        "  const hubSection = window.SummonHub?.renderHubSettingsSection?.() || '';",
        '  return `${renderSettingsNodeSelector()}${hubSection}<div class="settings-section">',
        '      <h3 class="settings-group-label">当前会话目标</h3>',
        '      <div class="settings-card">',
        '        <div class="settings-row">',
        '          <div class="settings-row-copy">',
        '            <strong>${esc(activeNodeName)}</strong>',
        '            <small><i class="settings-status-dot ${connected ? \'is-ok\' : \'is-warn\'}" aria-hidden="true"></i>${activeNode ? (activeNode.online ? (connected ? \'远端工作电脑实时连接正常\' : \'正在同步远端工作电脑会话\') : \'远端工作电脑离线，正在等待恢复连接\') : \'等待绑定在线工作电脑\'}</small>',
        '          </div>',
        '          <div class="settings-row-actions">',
        '            <button type="button" class="secondary-button small-button" data-action="refresh">重新同步</button>',
        '          </div>',
        '        </div>',
        '      </div>',
        '    </div>',
        '    <div class="settings-section">',
        '      <div class="settings-group-head">',
        '        <h3 class="settings-group-label">远端凭据保险箱</h3>',
        '      </div>',
        '      <div class="settings-card">',
        '        <div class="settings-row">',
        '          <div class="settings-row-copy">',
        '            <strong>远端工作电脑凭据保险箱与隐私输入</strong>',
        '            <small>加密保存在当前连接的远端工作电脑上，AI 仅见替代符</small>',
        '          </div>',
        '          <div class="settings-row-actions">',
        '            <button type="button" class="secondary-button small-button" data-action="open-secret-input" data-secret-tab="vault" ${!ui.protocolReady ? \'disabled\' : \'\'}>${icon(\'shield\', 14)} 打开</button>',
        '          </div>',
        '        </div>',
        '      </div>',
        '    </div>',
        '    <div class="settings-section">',
        '      <div class="settings-group-head">',
        '        <h3 class="settings-group-label">远端工作电脑执行目录（Workspace）</h3>',
        '        <button type="button" class="secondary-button small-button" data-action="edit-workspace" ${!ui.protocolReady ? \'disabled\' : \'\'}>${icon(\'plus\', 14)}登记远端目录</button>',
        '      </div>',
        '      <div class="settings-card">',
        '        ${workspaces.length ? workspaces.map(item => `<div class="settings-row">',
        '          <div class="settings-row-copy">',
        "            <strong>${esc(item.name)} <span class=\"settings-pill\">${item.write ? '可写' : '只读'}</span></strong>",
        '            <small>${esc(item.path)}</small>',
        '          </div>',
        '          ${item.revision != null ? `<button type="button" class="secondary-button small-button" data-action="edit-workspace" data-id="${esc(item.id)}">编辑</button>` : \'\'}',
        '        </div>`).join(\'\') : \'<div class="settings-row"><div class="settings-row-copy"><strong>远端工作电脑未登记执行目录</strong><small>此处路径均属于当前连接的远端工作电脑文件系统</small></div></div>\'}',
        '      </div>',
        '    </div>`;',
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'about-lite-settings-panel',
      [
        'function renderUpdateSettings() {',
        '  return `<div class="settings-section">',
        '    <h3 class="settings-group-label">客户端下载与更新</h3>',
        '    <div class="settings-card settings-card-clients">',
        '      <div class="client-release-content" id="client-release-content"></div>',
        '    </div>',
        '  </div>',
        '  <div class="settings-section">',
        '    <h3 class="settings-group-label">网页界面与诊断</h3>',
        '    <div class="settings-card">',
        '      <div class="settings-row">',
        '        <div class="settings-row-copy">',
        '          <strong>网页界面</strong>',
        '          <small>版本 ${esc(UI_BUILD)} · 服务端更新后重新加载生效</small>',
        '        </div>',
        '        <button type="button" class="secondary-button small-button" data-action="update-app">重新加载</button>',
        '      </div>',
        '      <div class="settings-row">',
        '        <div class="settings-row-copy">',
        '          <strong>显示诊断信息</strong>',
        '          <small>复制视口、缩放与布局参数用于排查界面问题</small>',
        '        </div>',
        '        <button type="button" class="secondary-button small-button" data-action="copy-display-diagnostics">复制诊断</button>',
        '      </div>',
        '    </div>',
        '  </div>`;',
        '}',
      ].join('\n'),
      [
        'function renderUpdateSettings() {',
        "  const ver = window.SummonLite?.version ? `v${window.SummonLite.version}${window.SummonLite.buildNumber ? ` (${window.SummonLite.buildNumber})` : ''}` : UI_BUILD;",
        '  return `<div class="settings-section">',
        '    <h3 class="settings-group-label">关于 Summon Bot Lite</h3>',
        '    <div class="settings-card">',
        '      <div class="settings-row">',
        '        <div class="settings-row-copy">',
        '          <strong>Summon Bot Lite ${esc(ver)}</strong>',
        '          <small>轻量化远程桌面端 · 通过云端中枢连接并操控你名下的在线工作电脑，当前电脑不运行后台与工作引擎</small>',
        '        </div>',
        '        <button type="button" class="secondary-button small-button" data-action="update-app">重新加载界面</button>',
        '      </div>',
        '      <div class="settings-row">',
        '        <div class="settings-row-copy">',
        '          <strong>显示诊断信息</strong>',
        '          <small>复制视口、缩放与布局参数用于排查界面问题</small>',
        '        </div>',
        '        <button type="button" class="secondary-button small-button" data-action="copy-display-diagnostics">复制诊断</button>',
        '      </div>',
        '    </div>',
        '  </div>`;',
        '}',
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'omit-local-onboarding-preview-in-general-tab',
      [
        '      renderAccountSettings(connected),',
        '      renderHostProfileSettings(),',
        '      renderDisplaySettings(),',
        '      renderOnboardingSettings(),',
      ].join('\n'),
      [
        '      renderAccountSettings(connected),',
        '      renderHostProfileSettings(),',
        '      renderDisplaySettings(),',
      ].join('\n'),
    );
    return out;
  });

  // 19. Document title branding in app/render.js.
  await transformDistFile('app/render.js', (code, label) => {
    return replaceExactOnce(
      code,
      label,
      'lite-document-title',
      "  const next = hasConfirm ? '[待你确认] Summon Bot' : hasReply ? '[等你回复] Summon Bot' : 'Summon Bot';",
      "  const next = hasConfirm ? '[待你确认] Summon Bot Lite' : hasReply ? '[等你回复] Summon Bot Lite' : 'Summon Bot Lite';",
    );
  });

  // 20. CSP script-src-attr 'none' compliance & remove loopback origin fabrication in webhooks.js.
  await transformDistFile('webhooks.js', (code, label) => {
    let out = code;
    out = replaceExactOnce(
      out,
      label,
      'webhooks-preferred-url-no-loopback-origin',
      [
        '  function preferredUrl(item) {',
        '    if (item?.hub_url) return item.hub_url;',
        '    if (item?.short_path) return `${location.origin}${item.short_path}`;',
        '    if (item?.ingest_path) return `${location.origin}${item.ingest_path}`;',
        "    return '';",
        '  }',
      ].join('\n'),
      [
        '  function preferredUrl(item) {',
        '    if (item?.hub_url) return item.hub_url;',
        '    if (item?.short_path) return item.short_path;',
        '    if (item?.ingest_path) return item.ingest_path;',
        "    return '';",
        '  }',
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'webhooks-open-token-csp-autoselect',
      [
        '  function openToken(openModal, res, title) {',
        '    const hook = res?.webhook || {};',
        "    const primaryUrl = res?.hub_url || preferredUrl(hook) || `${location.origin}${res?.ingest_path || ''}`;",
        "    const localUrl = res?.ingest_path ? `${location.origin}${res.ingest_path}` : '';",
        '    const curlExample = res?.curl_example || `curl -X POST "${primaryUrl}" -H "Content-Type: application/json" -H "X-Webhook-Token: ${res.token}" -H "X-Idempotency-Key: evt-001" -d \'{"title":"测试通知","body":"已接入 Summon Bot"}\'`;',
        "    const urlLabel = res?.hub_url ? '公网中枢短链（推荐 · 离线自动补推）' : '入站短链地址（绑定云端中枢后自动获得公网短链）';",
        "    openModal(title, hook.name || '', `",
        '      <div class="webhook-created-box">',
        '        <label class="form-field"><span>${urlLabel}</span><input type="text" readonly value="${esc(primaryUrl)}" onclick="this.select()"></label>',
        '        <label class="form-field"><span>独立 Token（支持 X-Webhook-Token / Bearer / ?token=）</span><input type="text" readonly value="${esc(res.token)}" onclick="this.select()"></label>',
        '        <label class="form-field"><span>调用示例（兼容 JSON 与纯文本）</span><textarea rows="4" readonly onclick="this.select()">${esc(curlExample)}</textarea></label>',
        '        ${res?.hub_url && localUrl ? `<label class="form-field"><span>本机直连地址（可选）</span><input type="text" readonly value="${esc(localUrl)}" onclick="this.select()"></label>` : \'\'}',
        "      </div>`, async () => {}, '我已保存');",
        '  }',
      ].join('\n'),
      [
        '  function openToken(openModal, res, title) {',
        '    const hook = res?.webhook || {};',
        "    const primaryUrl = res?.hub_url || preferredUrl(hook) || res?.ingest_path || '';",
        '    const curlExample = res?.hub_url && res?.curl_example ? res.curl_example : `curl -X POST "${primaryUrl}" -H "Content-Type: application/json" -H "X-Webhook-Token: ${res.token}" -H "X-Idempotency-Key: evt-001" -d \'{"title":"测试通知","body":"已接入 Summon Bot"}\'`;',
        "    const urlLabel = res?.hub_url ? '公网中枢短链（推荐 · 离线自动补推）' : '远端节点入站路径（远端电脑绑定云端中枢后自动获得公网短链）';",
        "    openModal(title, hook.name || '', `",
        '      <div class="webhook-created-box">',
        '        <label class="form-field"><span>${urlLabel}</span><input type="text" readonly value="${esc(primaryUrl)}" data-lite-autoselect="1"></label>',
        '        <label class="form-field"><span>独立 Token（支持 X-Webhook-Token / Bearer / ?token=）</span><input type="text" readonly value="${esc(res.token)}" data-lite-autoselect="1"></label>',
        '        <label class="form-field"><span>调用示例（兼容 JSON 与纯文本）</span><textarea rows="4" readonly data-lite-autoselect="1">${esc(curlExample)}</textarea></label>',
        "      </div>`, async () => {}, '我已保存');",
        '  }',
      ].join('\n'),
    );
    out = replaceExactOnce(
      out,
      label,
      'webhooks-copy-url-no-loopback-origin',
      "    const fullUrl = url || (path ? `${location.origin}${path}` : '');",
      "    const fullUrl = url || path || '';",
    );
    return out;
  });

  // 21. Self-verify generated dist integrity (sprite injection, manifest completeness, CSP inline handler absence).
  const finalIndex = await readFile(join(distDir, 'index.html'), 'utf8');
  if (finalIndex.includes('<!-- MODEL_ICON_SPRITE -->') || !finalIndex.includes('<svg aria-hidden="true"')) {
    throw new Error('[lite-frontend-build] Verification failed: MODEL_ICON_SPRITE was not injected into dist/index.html.');
  }

  const { frontendAssets } = await import(new URL(`file:///${webAssetsManifestPath.replace(/\\/g, '/')}`).href);
  const requiredRelPaths = [
    'index.html',
    'lite-release.js',
    'lite-bootstrap.js',
    'lite-preview.js',
    'lite.css',
    ...[...frontendAssets.values()].map(([rel]) => rel),
  ];
  for (const rel of requiredRelPaths) {
    const s = await stat(join(distDir, rel)).catch(() => null);
    if (!s?.isFile()) {
      throw new Error(`[lite-frontend-build] Verification failed: missing required dist asset ${rel}`);
    }
  }

  const allDistFiles = await collectFiles(distDir);
  for (const file of allDistFiles) {
    if (!/\.(?:html|js|mjs)$/i.test(file)) continue;
    const text = await readFile(file, 'utf8');
    if (/<[a-zA-Z][^>`]*\s+on(?:click|change|input|submit|keydown|keyup|focus|blur)\s*=\s*["']/i.test(text)) {
      throw new Error(`[lite-frontend-build] CSP script-src-attr violation (inline event attribute) in ${relative(distDir, file)}`);
    }
  }

  console.log(`[lite-frontend-build] Built Summon Bot Lite frontend v${releaseMeta.version} (${releaseMeta.buildNumber}) -> ${distDir} (${allDistFiles.length} files).`);
}

await build();
