import { chmod, copyFile, lstat, mkdir, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { closeSync, createReadStream, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, extname, join, posix, resolve } from 'node:path';
import { createAuthorizedDirectory, createPathAccess, samePath } from '../../bot/src/capabilities/file-policy.mjs';
import { documentText } from '../chatroom/document-text.mjs';
import { createThumbnailBuffer } from '../chatroom/attachments.mjs';
import { mediaKindOf, prepareImageForModel, probeImageDimensions, rasterType } from '../shared/media-image.mjs';
import { getVisualShelfSummary } from '../platform/visual-shelf.mjs';
import { assertRevision, keyOf, reject, sameRef } from '../platform/contract.mjs';

export const files = 'platform-files';
export const fileRevisions = 'platform-file-revisions';
const maximumFileBytes = 20 * 1024 * 1024;
const INLINE_TEXT_MAX_BYTES = 16 * 1024;
const SHA256_RE = /^[0-9a-f]{64}$/;

function rejectFileSize(size) {
  reject('file_too_large', `File exceeds the storage size limit of ${maximumFileBytes} bytes`, 413,
    { max_bytes: maximumFileBytes, size_bytes: size });
}

function filePath(value) {
  if (typeof value !== 'string' || !value || value.length > 500 || /[\\:\p{Cc}]/u.test(value) || value.split('/').some(part => !part || part === '.' || part === '..')) {
    reject('invalid_path', 'File path must be a relative path within its space');
  }
  return value;
}

export class Files {
  constructor({ store, room, attachments, dataRoot = null, canReadSpace, canReadRoomHistory = null, canWriteSpace, canReadReference, projectFileAccess = null, projectFileDirectories = null, assertShareable, notify }) {
    Object.assign(this, { store, room, attachments, dataRoot, canReadSpace, canReadRoomHistory, canWriteSpace, canReadReference, projectFileAccess, projectFileDirectories, assertShareable, notify });
    this.modelImgCacheDir = dataRoot
      ? join(resolve(dataRoot), 'capabilities', 'chatroom', 'model-img-cache')
      : (attachments?.root ? join(dirname(attachments.root), 'model-img-cache') : join(tmpdir(), 'summon-model-img-cache'));
    this.blobRoot = dataRoot
      ? join(resolve(dataRoot), 'capabilities', 'chatroom', 'file-blobs')
      : (attachments?.root ? join(dirname(attachments.root), 'file-blobs') : join(tmpdir(), 'summon-file-blobs'));
    store.db.exec(`CREATE INDEX IF NOT EXISTS platform_files_by_space ON records(
      json_extract(data,'$.space.kind'),json_extract(data,'$.space.id'),created_at) WHERE kind='platform-files';
      CREATE INDEX IF NOT EXISTS platform_files_shared ON records(created_at)
      WHERE kind='platform-files' AND json_array_length(json_extract(data,'$.shared_rooms'))>0;
      CREATE INDEX IF NOT EXISTS platform_file_revisions_by_file ON records(
      json_extract(data,'$.file_id'),created_at) WHERE kind='platform-file-revisions'`);
    const metadata = "json_remove(data,'$.content') AS data";
    this.fileMetadata = store.db.prepare(`SELECT ${metadata} FROM records WHERE kind='platform-files' ORDER BY created_at,rowid`);
    this.spaceFileMetadata = store.db.prepare(`SELECT ${metadata} FROM records
      WHERE kind='platform-files' AND json_extract(data,'$.space.kind')=? AND json_extract(data,'$.space.id')=?
      ORDER BY created_at,rowid`);
    this.sharedFileMetadata = store.db.prepare(`SELECT ${metadata} FROM records INDEXED BY platform_files_shared
      WHERE kind='platform-files' AND json_array_length(json_extract(data,'$.shared_rooms'))>0 ORDER BY created_at,rowid`);
    this.fileStamp = store.db.prepare(`SELECT COUNT(*) AS cnt, COALESCE(MAX(updated_at),'') AS max_updated FROM records WHERE kind='platform-files'`);
    this.fileRevisionsByFile = store.db.prepare(`SELECT ${metadata} FROM records
      WHERE kind='platform-file-revisions' AND json_extract(data,'$.file_id')=? ORDER BY created_at DESC,rowid DESC`);
    this._metaCache = null;
  }

  _cachedMetadata() {
    const row = this.fileStamp.get();
    const stamp = `${row?.cnt ?? 0}:${row?.max_updated ?? ''}`;
    if (this._metaCache && this._metaCache.stamp === stamp) return this._metaCache;
    const all = this.fileMetadata.all().map(r => JSON.parse(r.data));
    const bySpace = new Map();
    const shared = [];
    for (const file of all) {
      if (file.space?.kind && file.space?.id) {
        const key = `${file.space.kind}:${file.space.id}`;
        let list = bySpace.get(key);
        if (!list) { list = []; bySpace.set(key, list); }
        list.push(file);
      }
      if (Array.isArray(file.shared_rooms) && file.shared_rooms.length > 0) shared.push(file);
    }
    this._metaCache = { stamp, all, bySpace, shared };
    return this._metaCache;
  }

  get(id) { return this.store.get(files, id); }

  blobPath(sha256) {
    if (typeof sha256 !== 'string' || !SHA256_RE.test(sha256)) {
      reject('file_not_found', 'File content reference is invalid', 404);
    }
    return join(this.blobRoot, sha256.slice(0, 2), sha256);
  }

  writeBlobSync(bytes) {
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes, 'utf8');
    const sha256 = createHash('sha256').update(buf).digest('hex');
    const target = this.blobPath(sha256);
    if (!existsSync(target)) {
      const dir = dirname(target);
      mkdirSync(dir, { recursive: true });
      const temp = join(dir, `.tmp-${randomUUID()}`);
      let committed = false;
      try {
        writeFileSync(temp, buf);
        try {
          renameSync(temp, target);
          committed = true;
        } catch (err) {
          if (existsSync(target)) committed = true;
          else throw err;
        }
      } finally {
        if (!committed) { try { unlinkSync(temp); } catch {} }
        else { try { if (existsSync(temp)) unlinkSync(temp); } catch {} }
      }
    }
    return sha256;
  }

  readBlobSync(sha256) {
    try { return readFileSync(this.blobPath(sha256)); }
    catch (error) {
      if (error.code === 'ENOENT') reject('file_not_found', 'File content is unavailable', 404);
      throw error;
    }
  }

  async readBlob(sha256) {
    try { return await readFile(this.blobPath(sha256)); }
    catch (error) {
      if (error.code === 'ENOENT') reject('file_not_found', 'File content is unavailable', 404);
      throw error;
    }
  }

  async readBlobHeader(sha256, maxBytes = 64) {
    let handle;
    try { handle = await open(this.blobPath(sha256), 'r'); }
    catch (error) {
      if (error.code === 'ENOENT') reject('file_not_found', 'File content is unavailable', 404);
      throw error;
    }
    try {
      const buf = Buffer.alloc(maxBytes);
      const { bytesRead } = await handle.read(buf, 0, maxBytes, 0);
      return buf.subarray(0, bytesRead);
    } finally { await handle.close(); }
  }

  readTextContentSync(file) {
    if (!file) return undefined;
    if (typeof file.content === 'string') return file.content;
    if (file.blob_sha256 && file.blob_encoding === 'utf8') {
      return this.readBlobSync(file.blob_sha256).toString('utf8');
    }
    return undefined;
  }

  async collectWorkspaceFile(source, path, workspace, protectedDirectories) {
    const name = filePath(path);
    const checkPath = createPathAccess({ workspace: workspace.root, projectOnly: true, protectedDirectories, accessPolicy: workspace.path_policy });
    let checked;
    try { checked = await checkPath(name, { file: true }); }
    catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes(error.code)) reject('file_not_found', 'Workspace file is unavailable', 404);
      throw error;
    }
    const handle = await open(checked, 'r');
    try {
      const size = await handle.stat();
      if (!size.isFile() || size.size > maximumFileBytes) rejectFileSize(size.size);
      const actual = await checkPath(name, { file: true });
      const verified = await lstat(actual);
      if (!verified.isFile() || verified.ino !== size.ino || verified.dev !== size.dev || !samePath(actual, checked)) {
        reject('file_source_changed', 'The workspace file changed while it was opened', 409);
      }
      const bytes = Buffer.alloc(size.size);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      const confirmed = await handle.stat();
      if (offset !== bytes.length || confirmed.size !== size.size || confirmed.mtimeMs !== size.mtimeMs) {
        reject('file_source_changed', 'The workspace file changed during reading', 409);
      }
      return { bytes, root: workspace.root, source, path: name, revision: Math.round(confirmed.mtimeMs * 1000) };
    } finally { await handle.close(); }
  }

  async readWorkspace(args, workspace, protectedDirectories, authorize, context = null) {
    const file = await this.collectWorkspaceFile(args.ref, args.path, workspace, protectedDirectories);
    authorize();
    const projection = { ref: args.ref, path: file.path, revision: file.revision, size: file.bytes.length };
    const detectedImage = rasterType(file.bytes);
    if (detectedImage) {
      const dims = probeImageDimensions(file.bytes, detectedImage);
      const wsId = args.ref?.id || workspace.id || null;
      const mtimeMs = Number.isFinite(file.revision) ? Math.round(file.revision / 1000) : null;
      const canonicalRef = { kind: 'workspace_file', workspace_id: wsId, path: file.path };
      const callerRoomId = context?.conversation?.space?.kind === 'room'
        ? context.conversation.space.id
        : (context?.session?.origin_room?.id || context?.project_room?.id || (context?.origin?.space?.kind === 'room' ? context.origin.space.id : null));
      const canReadVisualRef = ref => {
        if (!ref || typeof ref !== 'object') return false;
        if (typeof this.canReadReference === 'function') return Boolean(this.canReadReference(ref, context));
        if (ref.kind === 'file' && ref.id) return this.canRead(ref.id, context);
        if (ref.kind === 'workspace_file' && ref.workspace_id) {
          if (!this.projectFileAccess) return false;
          try { return Boolean(this.projectFileAccess({ kind: 'workspace', id: ref.workspace_id }, context, false)); }
          catch { return false; }
        }
        return false;
      };
      const canReadVisualRoom = rid => (
        this.canReadRoomHistory
          ? this.canReadRoomHistory(context.actor, { kind: 'room', id: rid })
          : this.canReadSpace(context.actor, { kind: 'room', id: rid })
      );
      const visualNotes = getVisualShelfSummary(this.store, canonicalRef, {
        currentMtimeMs: mtimeMs,
        currentRevision: file.revision,
        limit: 3,
        roomId: callerRoomId,
        canReadRef: canReadVisualRef,
        canReadRoom: canReadVisualRoom,
      });
      if (args.cursor != null) reject('file_text_unavailable', 'Images do not have a text cursor', 409);
      return {
        ...projection,
        ref: canonicalRef,
        workspace_id: wsId,
        image_source: 'workspace',
        mimeType: detectedImage,
        ...(dims ? { width: dims.width, height: dims.height } : {}),
        ...(mtimeMs ? { file_updated_at: new Date(mtimeMs).toISOString() } : {}),
        content_status: 'image_handle',
        next_cursor: null,
        ...(visualNotes.length ? { visual_notes: visualNotes } : {}),
        inspect_hint: `图像像素已外挂托管，不占用当前上下文窗口。如需亲眼查看画面、核验布局质感或与参考图并排对比，请调用 summon_inspect_visual({ targets: [${JSON.stringify(canonicalRef)}], question: "..." })；或透传至 summon_open_session({ resource_refs: [${JSON.stringify(canonicalRef)}] })。`,
      };
    }
    let content;
    if (!file.bytes.includes(0)) {
      try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(file.bytes); } catch { content = undefined; }
    }
    return this.pageText(projection, content, args.cursor, args.limit);
  }

  async streamWorkspaceFile(path, workspace, protectedDirectories, { preview = false, thumb = false } = {}) {
    const name = filePath(path);
    const checkPath = createPathAccess({ workspace: workspace.root, projectOnly: true, protectedDirectories, accessPolicy: workspace.path_policy });
    let checked;
    try { checked = await checkPath(name, { file: true, operations: ['read'] }); }
    catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes(error.code)) reject('file_not_found', 'Workspace file is unavailable or moved', 404);
      throw error;
    }
    let info;
    try { info = await stat(checked); }
    catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes(error.code)) reject('file_not_found', 'Workspace file is unavailable or moved', 404);
      throw error;
    }
    if (!info.isFile()) reject('file_not_found', 'Workspace target is not a file', 404);
    const baseName = posix.basename(name);
    const ext = extname(baseName).toLowerCase();
    const previewMimes = {
      '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
      '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
      '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.json': 'application/json; charset=utf-8',
      '.csv': 'text/csv; charset=utf-8', '.js': 'text/plain; charset=utf-8', '.mjs': 'text/plain; charset=utf-8',
      '.ts': 'text/plain; charset=utf-8', '.css': 'text/plain; charset=utf-8', '.py': 'text/plain; charset=utf-8',
      '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
    };
    const isHtml = ext === '.html' || ext === '.htm';
    const encodedName = encodeURIComponent(baseName).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    if (preview && thumb && ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext) && info.size <= 30 * 1024 * 1024) {
      const origBytes = await readFile(checked);
      const detected = rasterType(origBytes);
      if (detected) {
        const wsThumbDir = this.attachments?.root ? join(dirname(this.attachments.root), 'ws-thumbs') : join(tmpdir(), 'summon-ws-thumbs');
        const cacheKey = `${workspace.id || 'ws'}_${Buffer.from(name).toString('base64url').slice(0, 64)}_${Math.floor(info.mtimeMs)}_${info.size}`;
        const thumbBytes = await createThumbnailBuffer(origBytes, detected, cacheKey, wsThumbDir);
        const outBytes = thumbBytes || origBytes;
        const outMime = thumbBytes ? 'image/jpeg' : detected;
        return {
          bytes: outBytes,
          headers: {
            'Content-Type': outMime,
            'Content-Length': String(outBytes.length),
            'Content-Disposition': `inline; filename="file"; filename*=UTF-8''${encodedName}`,
            'Cache-Control': 'private, max-age=300',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "sandbox; default-src 'none'",
            'Referrer-Policy': 'no-referrer',
          },
        };
      }
    }
    const contentType = preview ? (previewMimes[ext] || 'application/octet-stream') : 'application/octet-stream';
    const disposition = preview && previewMimes[ext] ? 'inline' : 'attachment';
    const csp = isHtml && preview
      ? "sandbox allow-scripts allow-forms allow-downloads; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; worker-src blob:; form-action 'none'; frame-ancestors 'self'; base-uri 'none'"
      : "sandbox; default-src 'none'";
    return {
      stream: createReadStream(checked),
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(info.size),
        'Content-Disposition': `${disposition}; filename="file"; filename*=UTF-8''${encodedName}`,
        'Cache-Control': preview && ['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext) ? 'private, max-age=300' : 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Summon-Revision': String(Math.round(info.mtimeMs * 1000)),
        'Content-Security-Policy': csp,
        'Referrer-Policy': 'no-referrer',
      },
    };
  }

  async listWorkspace({ ref, directory = '.', query, cursor, limit = 50 }, workspace, protectedDirectories, authorize) {
    const rawDir = typeof directory === 'string' ? directory.trim() : '.';
    const relative = !rawDir || rawDir === '.' || rawDir === '/' || rawDir === './'
      ? '.'
      : filePath(rawDir.replace(/^\/+/, ''));
    const check = createPathAccess({ workspace: workspace.root, projectOnly: true, protectedDirectories, accessPolicy: workspace.path_policy });
    const target = await check(relative, { directory: true, operations: ['read'] });
    const names = (await readdir(target, { withFileTypes: true })).filter(entry => entry.isDirectory() || entry.isFile() || entry.isSymbolicLink())
      .map(entry => entry.name).filter(name => !query || name.toLowerCase().includes(query.trim().toLowerCase())).sort();
    const items = [];
    let more = false;
    for (const name of names) {
      const path = relative === '.' ? name : posix.join(relative, name);
      if (cursor && path <= cursor) continue;
      try {
        filePath(path);
        const checked = await check(path, { operations: ['read'] });
        const info = await stat(checked);
        if (!info.isDirectory() && !info.isFile()) continue;
        if (items.length === limit) { more = true; break; }
        items.push({
          name,
          path,
          kind: info.isDirectory() ? 'directory' : 'file',
          mtime_ms: Math.round(info.mtimeMs),
          size: info.isFile() ? info.size : 0,
          read: info.isDirectory() ? { ref, directory: path } : { ref, path },
        });
      } catch (error) {
        if (error.status === 400 || error.status === 403 || ['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR'].includes(error.code)) continue;
        throw error;
      }
    }
    authorize();
    if (!samePath(target, await check(relative, { directory: true, operations: ['read'] }))) reject('workspace_changed', 'Project directory changed while listing', 409);
    return { ref, directory: relative, items, next_cursor: more ? items.at(-1).path : null };
  }

  async prepareWorkspaceWrite(args, content, workspace, protectedDirectories, authorize) {
    const path = filePath(args.path);
    if (typeof content !== 'string' && !Buffer.isBuffer(content)) reject('invalid_arguments', 'Supply text or a File source to write a project file');
    const size = Buffer.byteLength(content);
    if (size > maximumFileBytes) rejectFileSize(size);
    const check = createPathAccess({ workspace: workspace.root, projectOnly: true, protectedDirectories, accessPolicy: workspace.path_policy });
    const target = await createAuthorizedDirectory(path, (name, options) => {
      authorize();
      return check(name, options);
    }, { parentOfFile: true });
    // Commit the checked replacement synchronously with the call receipt and live Room authorization.
    return () => {
      authorize();
      const parent = dirname(target);
      if (!samePath(realpathSync(parent), parent) || !samePath(join(workspace.root, path), target))
        reject('workspace_changed', 'Project file location has changed', 409);
      const before = lstatSync(target, { throwIfNoEntry: false });
      if (before && !before.isFile()) reject('file_write_forbidden', 'Select a regular project file', 403);
      if (args.revision !== undefined) assertRevision(before ? Math.round(before.mtimeMs * 1000) : null, args.revision);
      const canvasMatch = before ? path.match(/^canvas\/([^/]+)\.html?$/i) : null;
      if (canvasMatch) {
        const prevBytes = readFileSync(target);
        const historyDir = join(parent, '.history');
        const histStat = lstatSync(historyDir, { throwIfNoEntry: false });
        if (histStat && !histStat.isDirectory()) reject('file_write_forbidden', 'canvas/.history must be a directory', 403);
        mkdirSync(historyDir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupPath = join(historyDir, `${canvasMatch[1]}.${stamp}-${randomUUID().slice(0, 6)}.html`);
        const bfd = openSync(backupPath, 'wx', 0o600);
        try { writeFileSync(bfd, prevBytes); } finally { closeSync(bfd); }
      }
      const temporary = join(parent, '.summon-' + randomUUID() + '.tmp');
      const fd = openSync(temporary, 'wx', before?.mode ?? 0o600);
      let committed = false;
      try {
        try { writeFileSync(fd, content); } finally { closeSync(fd); }
        renameSync(temporary, target);
        committed = true;
        return { ref: args.space, path, size, revision: Math.round(lstatSync(target).mtimeMs * 1000) };
      } finally { if (!committed) unlinkSync(temporary); }
    };
  }

  list(context, scope) {
    const cache = this._cachedMetadata();
    const items = scope ? (cache.bySpace.get(`${scope.kind}:${scope.id}`) || []) : cache.all;
    return items.filter(file => this.canReadStored(file, context)).map(file => this.view(file, context));
  }

  listRoomMetadata(roomId) {
    const cache = this._cachedMetadata();
    const byId = new Map();
    for (const file of cache.bySpace.get(`room:${roomId}`) || []) {
      byId.set(file.id, file);
    }
    for (const file of cache.shared) {
      if (file.shared_rooms?.includes(roomId)) byId.set(file.id, file);
    }
    return [...byId.values()];
  }

  canReadStored(file, context) {
    if (context.actor?.kind === 'user' && file.space?.kind === 'room' && !this.store.get('rooms', file.space.id) &&
        this.store.get('deleted-rooms', file.space.id)) return true;
    if (file.space?.kind === 'room' && this.canReadRoomHistory?.(context.actor, file.space)) return true;
    if (this.canReadSpace(context.actor, file.space)) return true;
    return Boolean(file.shared_rooms?.some(roomId => {
      if (context.actor?.kind === 'user') return true;
      const sharedRoom = this.store.get('rooms', roomId);
      return Boolean(sharedRoom && context.actor?.id && sharedRoom.members?.includes(context.actor.id));
    }));
  }

  canRead(id, context) {
    const file = this.get(id);
    if (file) return this.canReadStored(file, context);
    try {
      this.room.attachment(id, context.actor.id);
      return true;
    } catch (error) {
      if ([403, 404].includes(error.status)) return false;
      throw error;
    }
  }

  projectSources(sources, context) {
    if (!Array.isArray(sources)) return [];
    if (!context) return sources;
    return sources.map(ref => {
      try {
        return this.canReadReference(ref, context) ? ref : { kind: ref.kind, id: ref.id, access: 'redacted' };
      } catch {
        return { kind: ref?.kind || 'event', id: ref?.id || '', access: 'redacted' };
      }
    });
  }

  listRevisions(id, context) {
    const byFile = this.fileRevisionsByFile.all(id).map(r => JSON.parse(r.data));
    const legacyPrefix = JSON.stringify([id]).slice(0, -1);
    const matches = byFile.length ? byFile : this.store.listByIdPrefix(fileRevisions, legacyPrefix, 200);
    return matches
      .filter(rev => (rev.file_id === id || rev.id?.startsWith(legacyPrefix)) && Number.isSafeInteger(rev.revision))
      .sort((a, b) => b.revision - a.revision)
      .map(rev => ({
        revision: rev.revision,
        size: rev.size,
        author: rev.author,
        sources: this.projectSources(rev.sources, context),
        call_id: rev.call_id || null,
        updated_at: rev.updatedAt || rev.createdAt || null,
      }));
  }

  view(file, context = null, latestRevision = undefined) {
    const { id, space, path, revision, size, author, sources, createdAt, updatedAt } = file;
    const deletedRoom = space?.kind === 'room' && !this.store.get('rooms', space.id) && Boolean(this.store.get('deleted-rooms', space.id));
    const isHistorical = latestRevision !== undefined && latestRevision !== revision;
    const url = `/api/files/${encodeURIComponent(id)}/download${isHistorical ? `?revision=${revision}` : ''}`;
    return { kind: 'file', id, ref: { kind: 'file', id }, name: posix.basename(path), path, space, revision,
      ...(isHistorical ? { latest_revision: latestRevision } : {}),
      size, author, sources: this.projectSources(sources, context),
      ...(deletedRoom ? { deleted_room: true } : {}),
      created_at: createdAt, updated_at: updatedAt, url };
  }

  getProjection(id, context, revision = undefined) {
    if (!this.canRead(id, context)) reject('file_not_found', 'File is unavailable', 404);
    const current = this.get(id);
    if (current) {
      let target = current;
      if (revision !== undefined && revision !== current.revision) {
        const snapshot = this.store.get(fileRevisions, keyOf(id, revision));
        if (!snapshot) reject('file_revision_not_found', `Revision ${revision} of this File is unavailable`, 404);
        target = { ...current, ...snapshot, id: current.id, revision: snapshot.revision };
      }
      const revisions = this.listRevisions(id, context);
      return { file: target, projection: { ...this.view(target, context, current.revision), ...(revisions.length ? { revisions } : {}) } };
    }
    if (revision !== undefined && revision !== 1) reject('file_revision_not_found', `Revision ${revision} of this File is unavailable`, 404);
    const attachment = this.attachments.project(this.room.attachment(id, context.actor.id));
    return { file: current, projection: { ...attachment, kind: 'file', id, ref: { kind: 'file', id }, revision: 1 } };
  }

  read(id, context, cursor, limit, revision = undefined) {
    const { file, projection } = this.getProjection(id, context, revision);
    return this.pageText(projection, this.readTextContentSync(file), cursor, limit);
  }

  async readObject(id, context, cursor, limit, revision = undefined) {
    const { file, projection } = this.getProjection(id, context, revision);
    if (file && !file.attachment_id && (!file.blob_sha256 || file.blob_encoding === 'utf8')) {
      const text = typeof file.content === 'string'
        ? file.content
        : (file.blob_sha256 ? (await this.readBlob(file.blob_sha256)).toString('utf8') : undefined);
      return this.pageText(projection, text, cursor, limit);
    }
    const attachment = file?.attachment_id ? this.attachments.get(file.attachment_id) : projection;
    const mimeType = file?.blob_sha256 ? rasterType(await this.readBlobHeader(file.blob_sha256, 64))
      : attachment.previewUrl && attachment.mimeType;
    if (mimeType) {
      if (cursor != null) reject('file_text_unavailable', 'Images do not have a text cursor', 409);
      const mtimeMs = Date.parse(projection.updated_at || projection.created_at || 0) || null;
      const canonicalRef = { kind: 'file', id };
      const callerRoomId = context?.conversation?.space?.kind === 'room'
        ? context.conversation.space.id
        : (context?.session?.origin_room?.id || context?.project_room?.id || (context?.origin?.space?.kind === 'room' ? context.origin.space.id : null));
      const canReadVisualRef = ref => {
        if (!ref || typeof ref !== 'object') return false;
        if (typeof this.canReadReference === 'function') return Boolean(this.canReadReference(ref, context));
        if (ref.kind === 'file' && ref.id) return this.canRead(ref.id, context);
        if (ref.kind === 'workspace_file' && ref.workspace_id) {
          if (!this.projectFileAccess) return false;
          try { return Boolean(this.projectFileAccess({ kind: 'workspace', id: ref.workspace_id }, context, false)); }
          catch { return false; }
        }
        return false;
      };
      const canReadVisualRoom = rid => (
        this.canReadRoomHistory
          ? this.canReadRoomHistory(context.actor, { kind: 'room', id: rid })
          : this.canReadSpace(context.actor, { kind: 'room', id: rid })
      );
      const visualNotes = getVisualShelfSummary(this.store, canonicalRef, {
        currentMtimeMs: mtimeMs,
        currentRevision: projection.revision || 1,
        limit: 3,
        roomId: callerRoomId,
        canReadRef: canReadVisualRef,
        canReadRoom: canReadVisualRoom,
      });
      return {
        ...projection,
        image_source: 'file',
        mimeType,
        ...(mtimeMs ? { file_updated_at: new Date(mtimeMs).toISOString() } : {}),
        content_status: 'image_handle',
        next_cursor: null,
        ...(visualNotes.length ? { visual_notes: visualNotes } : {}),
        inspect_hint: `图像像素已外挂托管，不占用当前上下文窗口。如需亲眼查看画面、核验布局质感或与参考图并排对比，请调用 summon_inspect_visual({ targets: [{ kind: "file", id: "${id}" }], question: "..." })；或透传至 summon_open_session({ resource_refs: [{ kind: "file", id: "${id}" }] })。`,
      };
    }
    let content;
    try {
      content = file?.blob_sha256 ? documentText(projection.name, await this.readBlob(file.blob_sha256))
        : await this.attachments.text(file?.attachment_id || id);
    }
    catch (error) {
      if (error.status && error.status !== 404) throw error;
      if (cursor != null) reject('file_text_unavailable', 'This File has no available text projection', 409);
      const status = error.status === 404 ? 'unavailable' : 'unsupported';
      const attachmentMeta = file?.attachment_id ? this.attachments.find(file.attachment_id) : (!file ? this.attachments.find(id) : null);
      const mimeType = projection.mimeType || attachmentMeta?.mimeType || 'application/octet-stream';
      const size = projection.size ?? attachmentMeta?.size ?? null;
      return {
        ...projection,
        mimeType,
        ...(size != null ? { size } : {}),
        content_status: status,
        next_cursor: null,
        ...(status === 'unsupported' ? {
          delegate_hint: `此附件（${projection.name || id}，${mimeType}）为非纯文本媒体/二进制文件，聊天主模型不能直接按文本读取。请调用 summon_open_session({ engine: "<支持该模态或本机工具链的工作引擎，如 agy/codex>", resource_refs: [{ kind: "file", id: "${id}" }], input: "..." })，宿主机将自动物化为工作引擎可读的只读宿主机文件路径传入。`,
        } : {}),
      };
    }
    if (!this.canRead(id, context)) reject('file_not_found', 'File is unavailable', 404);
    return this.pageText(projection, content, cursor, limit);
  }

  async modelImage(result, context, resizeOptions = {}) {
    if (result?.image_source === 'workspace' || (result?.ref?.kind === 'workspace' && typeof result?.path === 'string')) {
      if (!this.projectFileAccess || !this.projectFileDirectories) {
        reject('workspace_unavailable', 'Workspace image access is not configured', 409);
      }
      const wsRef = result.ref?.kind === 'workspace' ? result.ref : { kind: 'workspace', id: result.workspace_id };
      const workspace = this.projectFileAccess(wsRef, context);
      const collected = await this.collectWorkspaceFile(wsRef, result.path, workspace, this.projectFileDirectories());
      if (collected.revision !== result.revision) reject('file_changed', 'Read the new workspace image revision before viewing', 409);
      const detected = rasterType(collected.bytes);
      if (!detected || (result.mimeType && detected !== result.mimeType)) reject('file_changed', 'The original workspace image is unavailable', 409);
      const pathDigest = createHash('sha256').update(`${wsRef.id || 'ws'}:${collected.path}`).digest('hex').slice(0, 16);
      const cacheKey = `ws_${pathDigest}_${collected.revision}`;
      const prepared = await prepareImageForModel(collected.bytes, {
        mimeType: detected,
        cacheKey,
        cacheDir: this.modelImgCacheDir,
        ...resizeOptions,
      });
      return { type: 'image', mimeType: prepared.mimeType, data: prepared.data };
    }
    const { file, projection } = this.getProjection(result.id, context);
    if (projection.revision !== result.revision) reject('file_changed', 'Read the new File revision before viewing its image', 409);
    const bytes = file?.blob_sha256 ? await this.readBlob(file.blob_sha256)
      : (await this.attachments.read(file?.attachment_id || result.id, true)).bytes;
    if (!this.canRead(result.id, context)) reject('file_not_found', 'File is unavailable', 404);
    const detected = rasterType(bytes);
    if (!detected || (result.mimeType && detected !== result.mimeType)) reject('file_changed', 'The original image is unavailable', 409);
    const cacheKey = `file_${result.id}_r${result.revision || 1}`;
    const prepared = await prepareImageForModel(bytes, {
      mimeType: detected,
      cacheKey,
      cacheDir: this.modelImgCacheDir,
      ...resizeOptions,
    });
    return { type: 'image', mimeType: prepared.mimeType, data: prepared.data };
  }

  async verifyModelImage(result, context) {
    try {
      if (result?.image_source === 'workspace' || (result?.ref?.kind === 'workspace' && typeof result?.path === 'string')) {
        if (!this.projectFileAccess || !this.projectFileDirectories) return false;
        const wsRef = result.ref?.kind === 'workspace' ? result.ref : { kind: 'workspace', id: result.workspace_id };
        const workspace = this.projectFileAccess(wsRef, context);
        const checkPath = createPathAccess({
          workspace: workspace.root,
          projectOnly: true,
          protectedDirectories: this.projectFileDirectories(),
          accessPolicy: workspace.path_policy,
        });
        const checked = await checkPath(filePath(result.path), { file: true, operations: ['read'] });
        const info = await stat(checked);
        return info.isFile() && Math.round(info.mtimeMs * 1000) === result.revision;
      }
      return this.getProjection(result.id, context).projection.revision === result.revision;
    } catch {
      return false;
    }
  }

  async loadAttachmentImage(fileId, context, resizeOptions = {}) {
    try {
      const { file, projection } = this.getProjection(fileId, context);
      const bytes = file?.blob_sha256
        ? await this.readBlob(file.blob_sha256)
        : (await this.attachments.read(file?.attachment_id || fileId, true)).bytes;
      if (!this.canRead(fileId, context)) return null;
      const detected = rasterType(bytes);
      if (!detected) return null;
      const cacheKey = `file_${fileId}_r${projection.revision || 1}`;
      const prepared = await prepareImageForModel(bytes, {
        mimeType: detected,
        cacheKey,
        cacheDir: this.modelImgCacheDir,
        ...resizeOptions,
      });
      return {
        image: { type: 'image', mimeType: prepared.mimeType, data: prepared.data },
        refRecord: { image_source: 'file', id: fileId, revision: projection.revision || 1, mimeType: detected },
      };
    } catch {
      return null;
    }
  }

  pageText(projection, content, cursor, limit) {
    if (typeof content !== 'string') return { ...projection, content_status: 'unavailable', next_cursor: null };
    const start = cursor == null ? 0 : Number(cursor);
    if (!Number.isSafeInteger(start) || start < 0 || start > content.length) reject('cursor_expired', 'Invalid File read offset', 409);
    const totalChars = content.length;
    const countLines = text => !text.length ? 0 : (text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length);
    const totalLines = countLines(content);
    const defaultMaxChars = 16_000;
    const hardMaxChars = 32_000;
    let end;
    if (limit == null) {
      end = Math.min(totalChars, start + defaultMaxChars);
      if (end < totalChars) {
        const lastBreak = content.lastIndexOf('\n', end - 1);
        if (lastBreak > start + Math.floor(defaultMaxChars / 2)) end = lastBreak + 1;
      }
    } else {
      const maxLines = Math.max(1, Number(limit));
      const hardEnd = Math.min(totalChars, start + hardMaxChars);
      let pos = start;
      let lines = 0;
      while (pos < hardEnd && lines < maxLines) {
        const nl = content.indexOf('\n', pos);
        if (nl === -1 || nl >= hardEnd) {
          pos = hardEnd;
          lines += 1;
          break;
        }
        pos = nl + 1;
        lines += 1;
      }
      end = pos;
    }
    const part = content.slice(start, end);
    return {
      ...projection,
      content: part,
      next_cursor: end < totalChars ? String(end) : null,
      total_chars: totalChars,
      total_lines: totalLines,
      returned_lines: countLines(part),
    };
  }

  save(args, context, callId, collected) {
    const { space } = args;
    const path = filePath(args.path);
    if (!this.canWriteSpace(context.actor, space, context)) reject('file_write_forbidden', 'File space is unavailable for writing', 403);
    const before = (this._cachedMetadata().bySpace.get(`${space.kind}:${space.id}`) || []).find(file => file.path === path);
    if (before) {
      if (!this.canRead(before.id, context)) reject('file_write_forbidden', 'File is outside the execution’s resource scope', 403);
      assertRevision(before.revision, args.revision);
    } else if (args.revision !== undefined) {
      assertRevision(null, args.revision);
    }
    const supplied = args.content_or_source;
    const source = typeof supplied === 'object' ? supplied.source : null;
    const sources = [...new Map([...(args.sources || []), ...(source ? [source] : [])].map(ref => [keyOf(ref.kind, ref.id), ref])).values()];
    for (const ref of sources) {
      if (!this.canReadReference(ref, context)) reject('file_source_forbidden', 'File source reference is unavailable', 403);
    }
    let content = typeof supplied === 'string' ? supplied : supplied.text;
    let attachment_id = null, blob_sha256 = null, blob_encoding = null;
    let source_ref = null;
    let size;
    if (source) {
      if (source.kind === 'workspace') {
        if (!sameRef(source, collected?.source) || supplied.path !== collected.path) reject('workspace_forbidden', 'The workspace file was not collected', 403);
        size = collected.bytes.length;
        if (!Number.isSafeInteger(size) || size > maximumFileBytes) rejectFileSize(size);
        blob_sha256 = this.writeBlobSync(collected.bytes);
        content = null;
        source_ref = {
          kind: 'workspace_file',
          workspace_id: source.id,
          path: collected.path,
          mtime_ms: Number.isFinite(collected.revision) ? Math.round(collected.revision / 1000) : null,
          revision: collected.revision ?? null,
          size,
        };
      } else {
        if (space.kind === 'room') this.assertShareable(source, { actor: context.actor.id, room: this.room.room(space.id, context.actor.id), context });
        const original = this.get(source.id);
        const attachment = original?.attachment_id || (!original ? source.id : null);
        if (attachment) {
          attachment_id = attachment;
          size = this.attachments.get(attachment).size;
          content = null;
        } else {
          content = original.content ?? null;
          blob_sha256 = original.blob_sha256 ?? null;
          blob_encoding = original.blob_encoding ?? null;
          size = original.size;
        }
      }
    }
    if (typeof content === 'string') {
      size = Buffer.byteLength(content);
      if (!Number.isSafeInteger(size) || size > maximumFileBytes) rejectFileSize(size);
      if (size > INLINE_TEXT_MAX_BYTES) {
        blob_sha256 = this.writeBlobSync(Buffer.from(content, 'utf8'));
        blob_encoding = 'utf8';
        content = null;
      }
    }
    if (!Number.isSafeInteger(size) || size > maximumFileBytes) rejectFileSize(size);
    const id = before?.id || callId;
    const revision = (before?.revision || 0) + 1;
    const saved = this.store.save(files, { id, space, path, revision, size, author: context.actor, sources, ...(source_ref ? { source_ref } : { source_ref: null }), content, attachment_id, blob_sha256,
      blob_encoding: blob_encoding ?? null,
      created_in: before?.created_in ?? (context.session ? { kind: 'session', id: context.session.id } : null), call_id: callId });
    this.store.save(fileRevisions, { ...saved, id: keyOf(id, revision), file_id: id });
    this._metaCache = null;
    this.notify({ id: keyOf('file', id, revision), kind: 'event', type: 'file.revised', space, ref: { kind: 'file', id }, author: context.actor,
      previous_revision: before?.revision ?? null, revision, call_id: callId, time: new Date().toISOString() });
    return this.view(saved);
  }

  async download(id, context, revision = undefined, { preview = false, thumb = false } = {}) {
    const { file } = this.getProjection(id, context, revision);
    if (!file || file.attachment_id) {
      const value = await this.attachments.read(file?.attachment_id || id, preview, { thumb });
      if (!this.canRead(id, context)) reject('file_not_found', 'File is unavailable', 404);
      return value;
    }
    const bytes = file.blob_sha256 ? await this.readBlob(file.blob_sha256) : Buffer.from(file.content ?? '', 'utf8');
    const name = encodeURIComponent(posix.basename(file.path)).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    const detected = preview ? rasterType(bytes) : null;
    if (preview && detected) {
      let outBytes = bytes;
      let outMime = detected;
      if (thumb) {
        const fileThumbDir = this.attachments?.root ? join(dirname(this.attachments.root), 'file-thumbs') : join(tmpdir(), 'summon-file-thumbs');
        const cacheKey = `${id}-r${file.revision || revision || 1}`;
        const thumbBytes = await createThumbnailBuffer(bytes, detected, cacheKey, fileThumbDir);
        if (thumbBytes) {
          outBytes = thumbBytes;
          outMime = 'image/jpeg';
        }
      }
      return { bytes: outBytes, headers: {
        'Content-Type': outMime,
        'Content-Length': String(outBytes.length),
        'Content-Disposition': `inline; filename="file"; filename*=UTF-8''${name}`,
        'Cache-Control': 'private, max-age=86400, immutable',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'Referrer-Policy': 'no-referrer',
      } };
    }
    return { bytes, headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length,
      'Content-Disposition': `attachment; filename="file"; filename*=UTF-8''${name}`, 'Content-Security-Policy': "sandbox; default-src 'none'" } };
  }

  async materializeToHostPath(id, context, destDir, revision = undefined) {
    const { file, projection } = this.getProjection(id, context, revision);
    const rawName = posix.basename(projection.name || file?.path || id).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 140) || id;
    const shortPrefix = String(id).slice(0, 8);
    const resolvedRevision = file?.revision ?? 1;
    const baseName = rawName.startsWith(shortPrefix) ? rawName : `${shortPrefix}-${rawName}`;
    const destName = revision !== undefined && revision !== null ? `v${resolvedRevision}-${baseName}` : baseName;
    await mkdir(destDir, { recursive: true });
    const hostPath = join(destDir, destName);
    await chmod(hostPath, 0o666).catch(() => {});
    await rm(hostPath, { force: true });
    if (!file || file.attachment_id) {
      const attId = file?.attachment_id || id;
      const attRecord = this.attachments.get(attId);
      const srcPath = join(this.attachments.directory(attId), 'data');
      await copyFile(srcPath, hostPath);
      try { await chmod(hostPath, 0o444); } catch {}
      const name = attRecord.name || projection.name || destName;
      const mimeType = attRecord.mimeType || projection.mimeType || 'application/octet-stream';
      return {
        kind: 'file',
        id,
        revision: file?.revision ?? 1,
        name,
        mimeType,
        media_kind: mediaKindOf(mimeType, name),
        size: attRecord.size ?? projection.size ?? null,
        host_path: hostPath,
      };
    }
    let detected = null;
    let size = file.size ?? 0;
    if (file.blob_sha256) {
      const srcPath = this.blobPath(file.blob_sha256);
      await copyFile(srcPath, hostPath);
      try { await chmod(hostPath, 0o444); } catch {}
      detected = rasterType(await this.readBlobHeader(file.blob_sha256, 64));
      if (!Number.isSafeInteger(size) || size <= 0) size = (await stat(hostPath)).size;
    } else {
      const bytes = Buffer.from(file.content ?? '', 'utf8');
      await writeFile(hostPath, bytes);
      try { await chmod(hostPath, 0o444); } catch {}
      detected = rasterType(bytes);
      size = bytes.length;
    }
    const name = projection.name || destName;
    const mimeType = detected || projection.mimeType || 'application/octet-stream';
    return {
      kind: 'file',
      id,
      revision: file.revision ?? 1,
      name,
      mimeType,
      media_kind: mediaKindOf(mimeType, name),
      size,
      host_path: hostPath,
    };
  }

  async materializeWorkspaceFileToHostPath(wsRef, relPath, context, destDir) {
    if (!this.projectFileAccess || !this.projectFileDirectories) {
      reject('workspace_unavailable', 'Workspace file access is not configured', 409);
    }
    const workspace = this.projectFileAccess(wsRef, context);
    const collected = await this.collectWorkspaceFile(wsRef, relPath, workspace, this.projectFileDirectories());
    const baseName = posix.basename(collected.path).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 140) || 'file';
    const hashPrefix = createHash('sha256').update(`${wsRef.id}:${collected.path}:${collected.revision}`).digest('hex').slice(0, 12);
    const destName = `${hashPrefix}-${baseName}`;
    await mkdir(destDir, { recursive: true });
    const hostPath = join(destDir, destName);
    await rm(hostPath, { force: true }).catch(() => {});
    await writeFile(hostPath, collected.bytes);
    try { await chmod(hostPath, 0o444); } catch {}
    const detected = rasterType(collected.bytes);
    const ext = extname(baseName).toLowerCase();
    const extMime = {
      '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
      '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg',
      '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
      '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown', '.json': 'application/json',
    }[ext] || 'application/octet-stream';
    const mimeType = detected || extMime;
    return {
      kind: 'workspace_file',
      id: `ws:${wsRef.id}:${collected.path}`,
      workspace_id: wsRef.id,
      path: collected.path,
      name: baseName,
      mimeType,
      media_kind: mediaKindOf(mimeType, baseName),
      size: collected.bytes.length,
      host_path: hostPath,
    };
  }
}
