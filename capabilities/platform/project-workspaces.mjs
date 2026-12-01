import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { protectedRuntimeDirs } from '../bot-management/folders.mjs';
import { assertRevision, idOf, identity, reject, sameRef } from './contract.mjs';

const inside = (root, path) => {
  const part = relative(root, path);
  return !isAbsolute(part) && part !== '..' && !part.startsWith(`..${sep}`);
};

export function ensureDefaultWorkspace(platform) {
  const dir = join(platform.dataRoot, 'workspace');
  try {
    mkdirSync(join(dir, 'scripts'), { recursive: true });
  } catch {}
  const existing = platform.store.get('platform-workspaces', 'ws-summon-home') ||
    platform.workspaceRecords().find(item => {
      try { return relative(platform.authorizedDirectory(item.path), realpathSync(dir)) === ''; } catch { return false; }
    });
  if (existing) return existing;
  try {
    return platform.configureWorkspace({ id: 'ws-summon-home', name: 'Summon 工作区', path: dir, write: true });
  } catch {
    return null;
  }
}

export function workspaceRecords(platform) {
  return [...platform.workspaces, ...platform.store.list('platform-workspaces')];
}

export function projectRoom(platform, context) {
  if (context.project_room || context.session) return context.project_room ?? context.session.project_room;
  const space = context.conversation?.space;
  return space?.kind === 'room' && platform.store.get('rooms', space.id)?.mode === 'group' ? space : null;
}

export function bindRoomWorkspace(platform, value, actor, mode) {
  const principal = identity(actor);
  const id = value === null ? null : idOf(value, 'workspace');
  if (id && mode !== 'group') reject('workspace_forbidden', 'Project directories are shared in group Rooms', 403);
  if (!id) return null;
  const existingById = platform.workspaceRecords().find(item => item.id === id);
  if (existingById) return { kind: 'workspace', id: existingById.id };
  const actual = platform.authorizedDirectory(id);
  const existingByPath = platform.workspaceRecords().find(item => {
    try { return relative(platform.authorizedDirectory(item.path), actual) === ''; } catch { return false; }
  });
  if (existingByPath) return { kind: 'workspace', id: existingByPath.id };
  const saved = platform.configureWorkspace({ name: basename(actual) || actual, path: actual, write: true });
  return { kind: 'workspace', id: saved.id };
}

export function protectedRuntimeDirectories(platform) {
  return protectedRuntimeDirs(platform.dataRoot, platform.releaseRoot);
}

export function authorizedDirectory(platform, path) {
  if (typeof path !== 'string' || !isAbsolute(path)) reject('workspace_forbidden', 'Select an absolute host directory path', 403);
  let actual;
  try { actual = realpathSync(path); } catch { reject('workspace_not_found', 'The execution directory is unavailable', 404); }
  const dataRootReal = (() => { try { return realpathSync(platform.dataRoot); } catch { return resolve(platform.dataRoot); } })();
  const protectedDirectories = platform.protectedRuntimeDirectories();
  const isDataRootItself = relative(dataRootReal, actual) === '';
  if (!statSync(actual).isDirectory() || isDataRootItself || protectedDirectories.some(dir => {
    let root;
    try { root = realpathSync(dir); } catch { root = resolve(dir); }
    return inside(root, actual);
  })) reject('workspace_forbidden', 'This directory is a protected Summon runtime directory', 403);
  return actual;
}

export function workspaceAvailable(platform, id) {
  if (platform.workspaceRecords().some(item => item.id === id)) return true;
  if (typeof id === 'string' && isAbsolute(id)) {
    try { platform.authorizedDirectory(id); return true; } catch { return false; }
  }
  return false;
}

export function workspace(platform, pathOrRef, context) {
  if (!pathOrRef) return null;
  const registered = platform.workspaceRecords();
  const refId = typeof pathOrRef === 'object' ? idOf(pathOrRef, 'workspace') : pathOrRef;
  const selected = registered.find(item => item.id === refId);
  const given = selected?.path ?? (typeof refId === 'string' ? refId : null);
  const actual = platform.authorizedDirectory(given);
  const matches = (selected ? [selected] : registered).flatMap(item => {
    try {
      const root = platform.authorizedDirectory(item.path);
      return inside(root, actual) ? [{ item, root }] : [];
    } catch { return []; }
  }).sort((left, right) => right.root.length - left.root.length);
  const match = matches[0];
  if (match) return { ref: { kind: 'workspace', id: match.item.id }, path: actual, root: match.root, write: match.item.write !== false };
  return { ref: { kind: 'workspace', id: actual }, path: actual, root: actual, write: true };
}

export function projectFileAccess(platform, ref, context, write = false) {
  platform.assertRunAllowed(context);
  const workspace = platform.workspace(ref, context);
  const session = context.session;
  workspace.path_policy = session?.path_policy ?? session?.workspace?.path_policy;
  if (session && sameRef(ref, session.workspace_ref)) {
    workspace.root = session.workspace.path;
    workspace.write &&= session.workspace.write;
  }
  if (write && !workspace.write)
    reject('workspace_forbidden', 'The project directory is read-only', 403);
  return workspace;
}

export function projectFileDirectories(platform) {
  return platform.protectedRuntimeDirectories();
}

export function configureWorkspace(platform, input) {
  if (Object.keys(input).some(key => !['id', 'revision', 'name', 'path', 'write', 'remove'].includes(key))) reject('invalid_workspace', 'Unsupported execution directory setting');
  if (input.remove === true) {
    if (!input.id) reject('invalid_workspace', 'Provide workspace id to remove');
    if (input.id === 'ws-summon-home') reject('workspace_forbidden', 'Summon’s default workspace cannot be removed', 403);
    return platform.store.transaction(() => {
      const previous = platform.store.get('platform-workspaces', input.id);
      if (!previous) reject('workspace_not_found', 'Workspace not found', 404);
      if (input.revision !== undefined) assertRevision(previous.revision, input.revision);
      platform.store.remove('platform-workspaces', input.id);
      platform.emit('workspace', { id: input.id, removed: true });
      return { id: input.id, kind: 'workspace', removed: true };
    });
  }
  return platform.store.transaction(() => {
    const id = input.id || randomUUID();
    if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id)) reject('invalid_workspace', 'Invalid execution directory ID');
    const previous = platform.store.get('platform-workspaces', id);
    if (previous) {
      if (input.revision !== undefined) assertRevision(previous.revision, input.revision);
    } else if (input.revision !== undefined) assertRevision(null, input.revision);
    const rawPath = input.path ?? previous?.path;
    const path = platform.authorizedDirectory(rawPath);
    const name = input.name ?? previous?.name ?? (basename(path) || path);
    if (typeof name !== 'string' || !name.trim() || name.length > 120) reject('invalid_workspace', 'An execution directory name is required');
    if (input.write !== undefined && typeof input.write !== 'boolean') reject('invalid_workspace', 'Invalid write authorization');
    const write = input.write ?? previous?.write ?? true;
    const saved = platform.store.save('platform-workspaces', { id, kind: 'workspace', name: name.trim(), path, write,
      revision: (previous?.revision ?? 0) + 1 });
    platform.emit('workspace', saved);
    return saved;
  });
}

export function workspaceEntries(platform, args, context) {
  const workspace = platform.projectFileAccess(args.ref, context);
  return platform.files.listWorkspace(args, workspace, platform.projectFileDirectories(), () => {
    if (platform.projectFileAccess(args.ref, context).root !== workspace.root) reject('workspace_changed', 'The project directory has moved', 409);
  });
}

export async function streamWorkspaceFile(platform, workspaceId, path, context, options = {}) {
  const ref = { kind: 'workspace', id: workspaceId };
  if (!platform.workspaceAvailable(workspaceId, context.actor, context)) {
    reject('workspace_forbidden', 'Workspace is unavailable or access was revoked', 403);
  }
  const workspace = platform.projectFileAccess(ref, context);
  return platform.files.streamWorkspaceFile(path, workspace, platform.projectFileDirectories(), options);
}
