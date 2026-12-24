import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { protectedRuntimeDirs } from '../bot-management/folders.mjs';
import { detectPlaintextSecret } from '../shared/redaction.mjs';
import { assertRevision, idOf, identity, reject, sameRef } from './contract.mjs';

export const ROOM_WORKSPACE_PREFIX = 'ws-room-';
const SAFE_ROOM_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,119}$/;

// Unified per-file mutex + atomic tmp+rename writer for Room workspace docs/ (shared by foreground save_file & background RoomDreamer).
const roomDocLocks = new Map();
const docSleepBuf = new Int32Array(new SharedArrayBuffer(4));

function sleepShortSync(ms) {
  try { Atomics.wait(docSleepBuf, 0, 0, Math.max(1, ms)); } catch {}
}

function docLockKey(absPath) {
  const norm = resolve(absPath);
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

export function runWithRoomDocLock(absPath, fn) {
  const key = docLockKey(absPath);
  const prev = roomDocLocks.get(key) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  // Swallow rejection on the internal cleanup chain so caller-caught failures NEVER trigger UnhandledPromiseRejection.
  const tail = next.then(() => {}, () => {}).finally(() => {
    if (roomDocLocks.get(key) === tail) roomDocLocks.delete(key);
  });
  roomDocLocks.set(key, tail);
  return next;
}

export async function writeRoomDocAtomic(roomWorkspacePath, relDocPath, content, { expectedMtimeMs = null, redact = null } = {}) {
  const docsRoot = resolve(roomWorkspacePath, 'docs');
  const rawRel = String(relDocPath || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  const stripped = rawRel.toLowerCase().startsWith('docs/') ? rawRel.slice(5) : rawRel;
  if (!stripped || stripped.includes('..') || /[\\:\0]/.test(stripped)) {
    return { ok: false, reason: 'invalid_doc_path' };
  }
  const absTarget = resolve(docsRoot, stripped);
  if (!absTarget.startsWith(docsRoot + sep)) {
    return { ok: false, reason: 'path_outside_docs' };
  }
  const text = typeof content === 'string' ? content.replace(/\r\n/g, '\n') : '';
  if (!text.trim() || text.includes('\0')) {
    return { ok: false, reason: 'invalid_content' };
  }
  const secretHit = redact?.detectSecret
    ? redact.detectSecret(text, { strict: false })
    : detectPlaintextSecret(text, { strict: false });
  if (secretHit) {
    return { ok: false, reason: 'plaintext_secret_forbidden', secret_label: secretHit.label };
  }

  return runWithRoomDocLock(absTarget, () => {
    const fileExists = existsSync(absTarget);
    if (expectedMtimeMs !== null && expectedMtimeMs !== undefined) {
      if (expectedMtimeMs === 0) {
        if (fileExists) {
          return { ok: false, conflict: true, mtime_ms: statSync(absTarget).mtimeMs };
        }
      } else if (!fileExists) {
        // File existed when snapshot was read, then was concurrently deleted -> abort stale write instead of resurrecting!
        return { ok: false, conflict: true, deleted: true };
      } else {
        const currentMtime = statSync(absTarget).mtimeMs;
        if (Math.abs(currentMtime - expectedMtimeMs) > 0.5) {
          return { ok: false, conflict: true, mtime_ms: currentMtime };
        }
      }
    }
    const payload = text.endsWith('\n') ? text : `${text}\n`;
    mkdirSync(dirname(absTarget), { recursive: true });
    const tmpFile = `${absTarget}.tmp.${process.pid}.${randomBytes(4).toString('hex')}`;
    writeFileSync(tmpFile, payload, 'utf8');
    let lastErr = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      try {
        renameSync(tmpFile, absTarget);
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(err?.code) || attempt >= 5) break;
        sleepShortSync(20 * (attempt + 1));
      }
    }
    if (lastErr) {
      try { rmSync(tmpFile, { force: true }); } catch {}
      throw lastErr;
    }
    const st = statSync(absTarget);
    return {
      ok: true,
      path: `docs/${stripped}`,
      abs_path: absTarget,
      size: st.size,
      mtime_ms: st.mtimeMs,
      revision: Math.round(st.mtimeMs * 1000),
    };
  });
}

export function roomWorkspaceId(roomId) {
  const id = typeof roomId === 'string' ? roomId.trim() : '';
  if (!id || !SAFE_ROOM_ID_RE.test(id)) reject('invalid_workspace', 'Invalid Room ID for room workspace');
  return `${ROOM_WORKSPACE_PREFIX}${id}`;
}

export function isRoomWorkspaceId(value) {
  return typeof value === 'string' && value.startsWith(ROOM_WORKSPACE_PREFIX) && value.length > ROOM_WORKSPACE_PREFIX.length;
}

export function roomIdFromWorkspaceId(value) {
  if (!isRoomWorkspaceId(value)) return null;
  const id = value.slice(ROOM_WORKSPACE_PREFIX.length).trim();
  return SAFE_ROOM_ID_RE.test(id) ? id : null;
}

export function roomWorkspaceDir(dataRoot, roomId) {
  const id = typeof roomId === 'string' ? roomId.trim() : '';
  if (!id || !SAFE_ROOM_ID_RE.test(id)) reject('invalid_workspace', 'Invalid Room ID for room workspace');
  return join(resolve(dataRoot), 'workspace', 'rooms', id);
}

function readMarkdownHeadingSync(absPath) {
  let fd = null;
  try {
    fd = openSync(absPath, 'r');
    const buf = Buffer.alloc(512);
    const bytesRead = readSync(fd, buf, 0, buf.length, 0);
    if (!bytesRead) return '';
    const head = buf.subarray(0, bytesRead).toString('utf8').replace(/^\uFEFF/, '');
    for (const rawLine of head.split(/\r?\n/)) {
      const m = rawLine.trim().match(/^#{1,3}\s+(.+)$/);
      if (m) return m[1].replace(/\s+/g, ' ').trim().slice(0, 120);
    }
  } catch {
    return '';
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch {}
    }
  }
  return '';
}

export function listRoomWorkspaceDocs(roomWorkspacePath, { maxFiles = 24, maxDepth = 4 } = {}) {
  if (typeof roomWorkspacePath !== 'string' || !roomWorkspacePath.trim()) return { docs: [], total: 0 };
  const docsDir = join(resolve(roomWorkspacePath), 'docs');
  if (!existsSync(docsDir)) return { docs: [], total: 0 };
  const entries = [];
  const walk = (dir, relBase, depth) => {
    if (depth > maxDepth) return;
    let items;
    try { items = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of items) {
      if (!entry?.name || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      if (entry.isSymbolicLink()) continue;
      const full = join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(full, rel, depth + 1);
      } else if (entry.isFile()) {
        try {
          const st = statSync(full);
          entries.push({ path: `docs/${rel}`, abs: full, size: st.size, mtime_ms: st.mtimeMs });
        } catch {}
      }
    }
  };
  walk(docsDir, '', 0);
  entries.sort((a, b) => a.path.localeCompare(b.path));
  const total = entries.length;
  const docs = entries.slice(0, maxFiles).map(item => {
    const title = /\.(?:md|markdown)$/i.test(item.path) ? readMarkdownHeadingSync(item.abs) : '';
    return {
      path: item.path,
      ...(title ? { title } : {}),
      size: item.size,
      mtime_ms: item.mtime_ms,
    };
  });
  return { docs, total };
}

const inside = (root, path) => {
  const part = relative(root, path);
  return !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`);
};

export class ProjectWorkspaces {
  constructor({ store, dataRoot, releaseRoot, workspaces, emit, assertRunAllowed, getFiles }) {
    Object.assign(this, { store, dataRoot, releaseRoot, workspaces, emit, assertRunAllowed, getFiles });
  }

  ensureDefault() {
    const dir = join(this.dataRoot, 'workspace');
    try {
      mkdirSync(join(dir, 'scripts'), { recursive: true });
      mkdirSync(join(dir, 'rooms'), { recursive: true });
    } catch {}
    const existing = this.store.get('platform-workspaces', 'ws-summon-home') ||
      this.records().find(item => {
        try { return relative(this.authorizedDirectory(item.path), realpathSync(dir)) === ''; } catch { return false; }
      });
    if (existing) return existing;
    try {
      return this.configure({ id: 'ws-summon-home', name: 'Summon 工作区', path: dir, write: true });
    } catch {
      return null;
    }
  }

  ensureRoomWorkspace(roomOrId) {
    const room = typeof roomOrId === 'string' ? this.store.get('rooms', roomOrId) : roomOrId;
    const roomId = typeof roomOrId === 'string' ? roomOrId.trim() : String(room?.id || '').trim();
    if (!roomId || !SAFE_ROOM_ID_RE.test(roomId)) return null;
    const dir = roomWorkspaceDir(this.dataRoot, roomId);
    try {
      mkdirSync(dir, { recursive: true });
      mkdirSync(join(dir, 'docs'), { recursive: true });
      mkdirSync(join(dir, 'refs'), { recursive: true });
      mkdirSync(join(dir, 'artifacts'), { recursive: true });
    } catch {}
    const actual = existsSync(dir) ? (() => { try { return realpathSync(dir); } catch { return resolve(dir); } })() : resolve(dir);
    return {
      id: roomWorkspaceId(roomId),
      kind: 'workspace',
      role: 'room_default',
      room_workspace: true,
      room_id: roomId,
      name: room?.name ? `${room.name} · 群工作区` : '群工作区',
      path: actual,
      write: true,
    };
  }

  roomWorkspaceDescriptor(roomOrId) {
    const room = typeof roomOrId === 'string' ? this.store.get('rooms', roomOrId) : roomOrId;
    if (!room?.id) return null;
    return this.ensureRoomWorkspace(room);
  }

  attachedWorkspaceDescriptors(roomOrId) {
    const room = typeof roomOrId === 'string' ? this.store.get('rooms', roomOrId) : roomOrId;
    if (!room) return [];
    const rawList = Array.isArray(room.attached_workspaces) ? room.attached_workspaces : [];
    const registered = this.records();
    const seen = new Set();
    const out = [];
    for (const ref of rawList) {
      const id = typeof ref === 'string' ? ref : ref?.id;
      if (!id || isRoomWorkspaceId(id) || seen.has(id)) continue;
      const found = registered.find(item => item.id === id);
      if (!found) continue;
      seen.add(id);
      out.push({
        id: found.id,
        kind: 'workspace',
        role: 'attached',
        name: found.name,
        path: found.path,
        write: found.write !== false,
      });
    }
    return out;
  }

  roomWorkspaces(roomOrId) {
    const room = typeof roomOrId === 'string' ? this.store.get('rooms', roomOrId) : roomOrId;
    if (!room) return { roomWorkspace: null, attachedWorkspaces: [], all: [] };
    const roomWorkspace = this.ensureRoomWorkspace(room);
    const attachedWorkspaces = this.attachedWorkspaceDescriptors(room);
    const all = [
      ...(roomWorkspace ? [roomWorkspace] : []),
      ...attachedWorkspaces,
    ];
    return { roomWorkspace, attachedWorkspaces, all };
  }

  roomWorkspaceDocs(roomOrId, options = {}) {
    const desc = this.roomWorkspaceDescriptor(roomOrId);
    if (!desc?.path) return { workspace_id: null, root: null, docs: [], total: 0 };
    const listed = listRoomWorkspaceDocs(desc.path, options);
    return { workspace_id: desc.id, root: desc.path, ...listed };
  }

  records() {
    return [...this.workspaces, ...this.store.list('platform-workspaces')]
      .filter(item => !isRoomWorkspaceId(item?.id));
  }

  projectRoom(context) {
    if (context?.project_room || context?.session) return context.project_room ?? context.session.project_room;
    const space = context?.conversation?.space;
    return space?.kind === 'room' && this.store.get('rooms', space.id) ? space : null;
  }

  bindRoom(value, actor, mode) {
    identity(actor);
    const id = value === null ? null : idOf(value, 'workspace');
    if (id && mode !== 'group') reject('workspace_forbidden', 'Attached project directories are shared in group Rooms', 403);
    if (!id || isRoomWorkspaceId(id)) return null;
    const existingById = this.records().find(item => item.id === id);
    if (existingById) return { kind: 'workspace', id: existingById.id };
    const actual = this.authorizedDirectory(id);
    const existingByPath = this.records().find(item => {
      try { return relative(this.authorizedDirectory(item.path), actual) === ''; } catch { return false; }
    });
    if (existingByPath) return { kind: 'workspace', id: existingByPath.id };
    const saved = this.configure({ name: basename(actual) || actual, path: actual, write: true });
    return { kind: 'workspace', id: saved.id };
  }

  bindAttached(values, actor, mode) {
    identity(actor);
    if (values === null || values === undefined) return [];
    const items = Array.isArray(values) ? values : [values];
    if (items.length > 16) reject('invalid_workspace', 'Attach at most 16 project directories to one Room');
    const seen = new Set();
    const out = [];
    for (const item of items) {
      if (item === null || item === undefined || item === '') continue;
      const bound = this.bindRoom(item, actor, mode);
      if (!bound || seen.has(bound.id)) continue;
      seen.add(bound.id);
      out.push(bound);
    }
    return out;
  }

  protectedDirectories() {
    return protectedRuntimeDirs(this.dataRoot, this.releaseRoot);
  }

  authorizedDirectory(path) {
    if (typeof path !== 'string' || !isAbsolute(path)) reject('workspace_forbidden', 'Select an absolute host directory path', 403);
    let actual;
    try { actual = realpathSync(path); } catch { reject('workspace_not_found', 'The execution directory is unavailable', 404); }
    const dataRootReal = (() => { try { return realpathSync(this.dataRoot); } catch { return resolve(this.dataRoot); } })();
    const protectedDirectories = this.protectedDirectories();
    const isDataRootItself = relative(dataRootReal, actual) === '';
    if (!statSync(actual).isDirectory() || isDataRootItself || protectedDirectories.some(dir => {
      let root;
      try { root = realpathSync(dir); } catch { root = resolve(dir); }
      return inside(root, actual);
    })) reject('workspace_forbidden', 'This directory is a protected Summon runtime directory', 403);
    return actual;
  }

  #canAccessRoomWorkspace(targetRoomId, actor, context = null) {
    const room = this.store.get('rooms', targetRoomId);
    if (!room) return { allowed: false, write: false, room: null };
    if (!actor || actor.kind === 'user' || actor.kind === 'platform' || actor.kind === 'system') {
      return { allowed: true, write: !room.archivedAt, room };
    }
    const activeWorkingRoom = context?.session?.origin_room?.kind === 'room'
      ? context.session.origin_room.id
      : (context?.session?.space?.kind === 'room'
        ? context.session.space.id
        : (context?.conversation?.space?.kind === 'room' ? context.conversation.space.id : null));
    if (room.members?.includes(actor.id)) {
      const canWrite = !room.archivedAt && (!activeWorkingRoom || activeWorkingRoom === targetRoomId);
      return { allowed: true, write: canWrite, room };
    }
    // Ordinary same-user group rooms (including archived) are readable read-only across rooms;
    // direct messages (mode === 'direct') remain strictly restricted to participants.
    if (actor.kind === 'bot' && room.mode === 'group') {
      return { allowed: true, write: false, room };
    }
    return { allowed: false, write: false, room };
  }

  available(id, actor = null, context = null) {
    if (isRoomWorkspaceId(id)) {
      const targetRoomId = roomIdFromWorkspaceId(id);
      if (!targetRoomId) return false;
      return this.#canAccessRoomWorkspace(targetRoomId, actor, context).allowed;
    }
    if (this.records().some(item => item.id === id)) return true;
    if (typeof id === 'string' && isAbsolute(id)) {
      try { this.authorizedDirectory(id); return true; } catch { return false; }
    }
    return false;
  }

  workspace(pathOrRef, context) {
    if (!pathOrRef) return null;
    const refId = typeof pathOrRef === 'object' ? idOf(pathOrRef, 'workspace') : pathOrRef;
    if (isRoomWorkspaceId(refId)) {
      const targetRoomId = roomIdFromWorkspaceId(refId);
      if (!targetRoomId) reject('workspace_not_found', 'Room workspace not found', 404);
      const access = this.#canAccessRoomWorkspace(targetRoomId, context?.actor || null, context);
      if (!access.room) reject('workspace_not_found', 'Room workspace not found', 404);
      if (!access.allowed) reject('workspace_forbidden', 'This Room workspace is unavailable to the caller', 403);
      const ensured = this.ensureRoomWorkspace(access.room);
      return {
        ref: { kind: 'workspace', id: ensured.id },
        path: ensured.path,
        root: ensured.path,
        write: access.write,
        name: ensured.name,
        role: 'room_default',
        room_workspace: true,
        room_id: targetRoomId,
      };
    }
    const registered = this.records();
    const selected = registered.find(item => item.id === refId);
    const given = selected?.path ?? (typeof refId === 'string' ? refId : null);
    const actual = this.authorizedDirectory(given);
    const roomsBase = resolve(this.dataRoot, 'workspace', 'rooms');
    if (inside(roomsBase, actual) && actual !== roomsBase) {
      const rel = relative(roomsBase, actual);
      const firstSeg = rel.split(sep)[0];
      if (firstSeg && SAFE_ROOM_ID_RE.test(firstSeg)) {
        const room = this.store.get('rooms', firstSeg);
        if (room) {
          const access = this.#canAccessRoomWorkspace(firstSeg, context?.actor || null, context);
          if (!access.allowed) reject('workspace_forbidden', 'This Room workspace is unavailable to the caller', 403);
          const ensured = this.ensureRoomWorkspace(room);
          return {
            ref: { kind: 'workspace', id: ensured.id },
            path: actual,
            root: ensured.path,
            write: access.write,
            name: ensured.name,
            role: 'room_default',
            room_workspace: true,
            room_id: firstSeg,
          };
        }
      }
    }
    const matches = (selected ? [selected] : registered).flatMap(item => {
      try {
        const root = this.authorizedDirectory(item.path);
        return inside(root, actual) ? [{ item, root }] : [];
      } catch { return []; }
    }).sort((left, right) => right.root.length - left.root.length);
    const match = matches[0];
    if (match) {
      return {
        ref: { kind: 'workspace', id: match.item.id },
        path: actual,
        root: match.root,
        write: match.item.write !== false,
        name: match.item.name,
        role: 'attached',
      };
    }
    return { ref: { kind: 'workspace', id: actual }, path: actual, root: actual, write: true, name: basename(actual) || actual, role: 'attached' };
  }

  fileAccess(ref, context, write = false) {
    this.assertRunAllowed(context);
    const workspace = this.workspace(ref, context);
    const session = context.session;
    workspace.path_policy = session?.path_policy ?? session?.workspace?.path_policy;
    if (session && sameRef(ref, session.workspace_ref)) {
      workspace.root = session.workspace.path;
      workspace.write &&= session.workspace.write;
    } else if (session && Array.isArray(session.mounted_workspaces)) {
      const mounted = session.mounted_workspaces.find(item => item?.id && item.id === workspace.ref?.id);
      if (mounted) {
        workspace.root = mounted.path || workspace.root;
        workspace.write &&= mounted.write !== false;
      }
    }
    if (write && !workspace.write)
      reject('workspace_forbidden', 'The project directory is read-only', 403);
    return workspace;
  }

  configure(input) {
    if (Object.keys(input).some(key => !['id', 'revision', 'name', 'path', 'write', 'remove'].includes(key))) reject('invalid_workspace', 'Unsupported execution directory setting');
    if (isRoomWorkspaceId(input.id)) reject('workspace_forbidden', 'Room default workspaces are managed automatically per Room', 403);
    if (input.remove === true) {
      if (!input.id) reject('invalid_workspace', 'Provide workspace id to remove');
      if (input.id === 'ws-summon-home') reject('workspace_forbidden', 'Summon’s default workspace cannot be removed', 403);
      return this.store.transaction(() => {
        const previous = this.store.get('platform-workspaces', input.id);
        if (!previous) reject('workspace_not_found', 'Workspace not found', 404);
        if (input.revision !== undefined) assertRevision(previous.revision, input.revision);
        this.store.remove('platform-workspaces', input.id);
        this.emit('workspace', { id: input.id, removed: true });
        return { id: input.id, kind: 'workspace', removed: true };
      });
    }
    return this.store.transaction(() => {
      const id = input.id || randomUUID();
      if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id) || isRoomWorkspaceId(id)) reject('invalid_workspace', 'Invalid execution directory ID');
      const previous = this.store.get('platform-workspaces', id);
      if (previous) {
        if (input.revision !== undefined) assertRevision(previous.revision, input.revision);
      } else if (input.revision !== undefined) assertRevision(null, input.revision);
      const rawPath = input.path ?? previous?.path;
      const path = this.authorizedDirectory(rawPath);
      const name = input.name ?? previous?.name ?? (basename(path) || path);
      if (typeof name !== 'string' || !name.trim() || name.length > 120) reject('invalid_workspace', 'An execution directory name is required');
      if (input.write !== undefined && typeof input.write !== 'boolean') reject('invalid_workspace', 'Invalid write authorization');
      const write = input.write ?? previous?.write ?? true;
      const saved = this.store.save('platform-workspaces', { id, kind: 'workspace', name: name.trim(), path, write,
        revision: (previous?.revision ?? 0) + 1 });
      this.emit('workspace', saved);
      return saved;
    });
  }

  entries(args, context) {
    const workspace = this.fileAccess(args.ref, context);
    return this.getFiles().listWorkspace(args, workspace, this.protectedDirectories(), () => {
      if (this.fileAccess(args.ref, context).root !== workspace.root) reject('workspace_changed', 'The project directory has moved', 409);
    });
  }

  async streamFile(workspaceId, path, context, options = {}) {
    const ref = { kind: 'workspace', id: workspaceId };
    if (!this.available(workspaceId, context.actor, context)) {
      reject('workspace_forbidden', 'Workspace is unavailable or access was revoked', 403);
    }
    const workspace = this.fileAccess(ref, context);
    return this.getFiles().streamWorkspaceFile(path, workspace, this.protectedDirectories(), options);
  }
}
