import { mkdirSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { protectedRuntimeDirs } from '../bot-management/folders.mjs';
import { assertRevision, idOf, identity, reject, sameRef } from './contract.mjs';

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

  records() {
    return [...this.workspaces, ...this.store.list('platform-workspaces')];
  }

  projectRoom(context) {
    if (context.project_room || context.session) return context.project_room ?? context.session.project_room;
    const space = context.conversation?.space;
    return space?.kind === 'room' && this.store.get('rooms', space.id)?.mode === 'group' ? space : null;
  }

  bindRoom(value, actor, mode) {
    identity(actor);
    const id = value === null ? null : idOf(value, 'workspace');
    if (id && mode !== 'group') reject('workspace_forbidden', 'Project directories are shared in group Rooms', 403);
    if (!id) return null;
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

  available(id) {
    if (this.records().some(item => item.id === id)) return true;
    if (typeof id === 'string' && isAbsolute(id)) {
      try { this.authorizedDirectory(id); return true; } catch { return false; }
    }
    return false;
  }

  workspace(pathOrRef, context) {
    if (!pathOrRef) return null;
    const registered = this.records();
    const refId = typeof pathOrRef === 'object' ? idOf(pathOrRef, 'workspace') : pathOrRef;
    const selected = registered.find(item => item.id === refId);
    const given = selected?.path ?? (typeof refId === 'string' ? refId : null);
    const actual = this.authorizedDirectory(given);
    const matches = (selected ? [selected] : registered).flatMap(item => {
      try {
        const root = this.authorizedDirectory(item.path);
        return inside(root, actual) ? [{ item, root }] : [];
      } catch { return []; }
    }).sort((left, right) => right.root.length - left.root.length);
    const match = matches[0];
    if (match) return { ref: { kind: 'workspace', id: match.item.id }, path: actual, root: match.root, write: match.item.write !== false };
    return { ref: { kind: 'workspace', id: actual }, path: actual, root: actual, write: true };
  }

  fileAccess(ref, context, write = false) {
    this.assertRunAllowed(context);
    const workspace = this.workspace(ref, context);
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

  configure(input) {
    if (Object.keys(input).some(key => !['id', 'revision', 'name', 'path', 'write', 'remove'].includes(key))) reject('invalid_workspace', 'Unsupported execution directory setting');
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
      if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id)) reject('invalid_workspace', 'Invalid execution directory ID');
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
