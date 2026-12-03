import { randomUUID } from 'node:crypto';
import { createWriteStream, readFileSync, statSync } from 'node:fs';
import { mkdir, readFile, writeFile, rm, rmdir, rename } from 'node:fs/promises';
import { join, resolve, extname } from 'node:path';
import { documentText } from './document-text.mjs';

export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const MAX_STREAM_ATTACHMENT_BYTES = 100 * 1024 * 1024;
export const MAX_ATTACHMENT_REQUEST_BYTES = Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4 + 4096;
const validId = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const MESSAGE_ATTACHMENTS = 8;
const openable = name => ['.html', '.htm', '.txt', '.md', '.csv', '.json'].includes(extname(name).toLowerCase());

export function rasterType(bytes) {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && bytes.toString('ascii', 12, 16) === 'IHDR') return 'image/png';
  if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 13 && /^(GIF87a|GIF89a)$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.length >= 16 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** Original uploads are kept outside Bot workspaces. Only server-issued IDs enter messages. */
export class AttachmentStore {
  constructor(dataDir) { this.root = resolve(dataDir, 'attachments'); }

  directory(id) {
    if (typeof id !== 'string' || !validId.test(id)) fail('附件编号无效', 404);
    return join(this.root, id);
  }

  async upload(input, { ownerId, id = randomUUID() }) {
    if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 240 || /[\\/\x00-\x1f\x7f]/.test(input.name)) fail('附件文件名无效');
    if (typeof input.data !== 'string' || input.data.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4) fail('附件不能超过 50 MB', 413);
    if (input.data.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(input.data) || input.data.slice(0, -2).includes('=')) fail('附件数据必须为有效的 Base64');
    const bytes = Buffer.from(input.data, 'base64');
    if (bytes.toString('base64') !== input.data) fail('附件数据必须为有效的 Base64');
    if (bytes.length > MAX_ATTACHMENT_BYTES) fail('附件不能超过 50 MB', 413);
    const detected = rasterType(bytes);
    const declared = typeof input.mimeType === 'string' && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(input.mimeType) ? input.mimeType.toLowerCase() : 'application/octet-stream';
    this.directory(id);
    const record = { id, name: input.name.trim(), mimeType: detected || declared, size: bytes.length, ownerId,
      ref: { kind: 'file', id }, revision: 1,
      url: `/api/attachments/${id}`, ...(detected ? { previewUrl: `/api/attachments/${id}/preview` } : {}),
      ...(openable(input.name.trim()) ? { openUrl: `/api/attachments/${id}/view` } : {}), createdAt: new Date().toISOString() };
    const directory = this.directory(id);
    await mkdir(this.root, { recursive: true });
    const staging = join(this.root, '.' + randomUUID() + '.upload');
    await mkdir(staging);
    try {
      await writeFile(join(staging, 'data'), bytes, { flag: 'wx' });
      await writeFile(join(staging, 'metadata.json'), JSON.stringify(record), { flag: 'wx' });
      await rename(staging, directory);
    } catch (error) {
      const previous = this.find(id);
      if (!previous || previous.ownerId !== ownerId) throw error;
      return this.project(previous);
    } finally {
      await Promise.all([rm(join(staging, 'data'), { force: true }), rm(join(staging, 'metadata.json'), { force: true })]);
      await rmdir(staging).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
    return this.project(record);
  }

  async uploadStream(readable, { name, mimeType = 'application/octet-stream', ownerId, id = randomUUID(), maxBytes = MAX_STREAM_ATTACHMENT_BYTES }) {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!cleanName || cleanName.length > 240 || /[\\/\x00-\x1f\x7f]/.test(cleanName)) fail('附件文件名无效');
    const declared = typeof mimeType === 'string' && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(mimeType.split(';')[0].trim())
      ? mimeType.split(';')[0].trim().toLowerCase()
      : 'application/octet-stream';
    this.directory(id);
    const directory = this.directory(id);
    await mkdir(this.root, { recursive: true });
    const staging = join(this.root, '.' + randomUUID() + '.upload');
    await mkdir(staging);
    const dataPath = join(staging, 'data');
    let totalBytes = 0;
    const headChunks = [];
    let headBytes = 0;
    try {
      const ws = createWriteStream(dataPath, { flags: 'wx' });
      await new Promise((resolveStream, rejectStream) => {
        let aborted = false;
        const abortWith = err => {
          if (aborted) return;
          aborted = true;
          ws.destroy();
          rejectStream(err);
        };
        ws.on('error', abortWith);
        ws.on('finish', () => { if (!aborted) resolveStream(); });
        readable.on('error', abortWith);
        readable.on('data', chunk => {
          if (aborted) return;
          totalBytes += chunk.length;
          if (totalBytes > maxBytes) {
            abortWith(Object.assign(new Error(`附件不能超过 ${Math.round(maxBytes / (1024 * 1024))} MB`), { status: 413 }));
            return;
          }
          if (headBytes < 64) {
            const need = Math.min(chunk.length, 64 - headBytes);
            headChunks.push(chunk.subarray(0, need));
            headBytes += need;
          }
          if (!ws.write(chunk)) {
            readable.pause();
            ws.once('drain', () => readable.resume());
          }
        });
        readable.on('end', () => { if (!aborted) ws.end(); });
      });
      const detected = rasterType(Buffer.concat(headChunks));
      const record = {
        id,
        name: cleanName,
        mimeType: detected || declared,
        size: totalBytes,
        ownerId,
        ref: { kind: 'file', id },
        revision: 1,
        url: `/api/attachments/${id}`,
        ...(detected ? { previewUrl: `/api/attachments/${id}/preview` } : {}),
        ...(openable(cleanName) ? { openUrl: `/api/attachments/${id}/view` } : {}),
        createdAt: new Date().toISOString(),
      };
      await writeFile(join(staging, 'metadata.json'), JSON.stringify(record), { flag: 'wx' });
      await rename(staging, directory);
      return this.project(record);
    } catch (error) {
      const previous = this.find(id);
      if (previous && previous.ownerId === ownerId) return this.project(previous);
      throw error;
    } finally {
      await Promise.all([rm(dataPath, { force: true }), rm(join(staging, 'metadata.json'), { force: true })]);
      await rmdir(staging).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }

  project(record) {
    const { id, name, mimeType, size, url, previewUrl, openUrl, createdAt, revision } = record;
    return { id, ref: { kind: 'file', id }, name, mimeType, size, revision, url, previewUrl, openUrl, createdAt };
  }

  get(id) {
    const directory = this.directory(id);
    try {
      const record = JSON.parse(readFileSync(join(directory, 'metadata.json'), 'utf8'));
      if (record.id !== id || !statSync(join(directory, 'data')).isFile()) fail('附件不存在', 404);
      return record;
    } catch (error) { if (error.status) throw error; fail('附件不存在，请重新选择文件', 404); }
  }

  find(id) {
    try { return this.get(id); }
    catch (error) { if (error.status !== 404) throw error; return null; }
  }

  resolve(input, resolveFile) {
    if (input === undefined) return [];
    if (!Array.isArray(input) || input.length > MESSAGE_ATTACHMENTS) fail(`每条消息最多附加 ${MESSAGE_ATTACHMENTS} 个文件`);
    const ids = new Set();
    return input.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) fail('附件格式无效');
      if (ids.has(item.id)) fail('同一条消息不能重复附加同一个文件');
      ids.add(item.id);
      return resolveFile(item, this.find(item.id));
    });
  }

  async text(id) {
    const record = this.get(id);
    return documentText(record.name, await readFile(join(this.directory(id), 'data')));
  }

  async read(id, preview = false) {
    const record = this.get(id);
    if (preview === 'view') {
      if (!openable(record.name)) fail('此附件没有独立预览入口', 404);
      const source = await readFile(join(this.directory(id),'data'));
      const html = /\.html?$/i.test(record.name);
      const escaped = html ? source : Buffer.from(`<!doctype html><meta charset="utf-8"><title>文件预览</title><style>body{margin:24px;font:16px system-ui}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style><pre>${source.toString('utf8').replace(/[&<>]/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[char]))}</pre>`);
      return { record, bytes: escaped, headers: {'Content-Type':'text/html; charset=utf-8','Content-Length':String(escaped.length),
        'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
        // Opaque sandbox origin: scripts can run offline, but cannot access
        // Summon's cookies/storage/API or send uploaded user data elsewhere.
        'Content-Security-Policy': "sandbox allow-scripts allow-forms allow-downloads; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; worker-src blob:; form-action 'none'; frame-ancestors 'self'; base-uri 'none'" } };
    }
    if (preview && !record.previewUrl) fail('此附件不支持图片预览', 404);
    const bytes = await readFile(join(this.directory(id), 'data'));
    // Recheck the bytes before granting an inline type, including after a server restart.
    const mimeType = preview ? rasterType(bytes) : 'application/octet-stream';
    if (preview && !mimeType) fail('此附件不支持图片预览', 404);
    return { record, bytes, headers: {
      'Content-Type': mimeType,
      'Content-Length': String(bytes.length),
      'Content-Disposition': `${preview ? 'inline' : 'attachment'}; filename="attachment"; filename*=UTF-8''${encodeURIComponent(record.name).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'", 'Referrer-Policy': 'no-referrer',
    } };
  }

}
