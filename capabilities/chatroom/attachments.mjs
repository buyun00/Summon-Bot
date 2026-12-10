import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream, readFileSync, statSync } from 'node:fs';
import { mkdir, readFile, writeFile, rm, rmdir, rename } from 'node:fs/promises';
import { join, resolve, extname } from 'node:path';
import { promisify } from 'node:util';
import { documentText } from './document-text.mjs';

const execFileAsync = promisify(execFile);
const THUMB_MAX_DIM = 480;
const THUMB_MIN_BYTES = 65536;
const THUMB_MAX_CONCURRENT = 2;

function isAnimatedWebp(bytes) {
  if (bytes.length < 30 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') return false;
  if (bytes.toString('ascii', 12, 16) === 'VP8X' && (bytes[20] & 0x02)) return true;
  return bytes.subarray(12, Math.min(bytes.length, 1024)).includes(Buffer.from('ANIM'));
}

function probeImageDimensions(bytes, mimeType) {
  try {
    if (mimeType === 'image/png' && bytes.length >= 24) {
      return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
    }
    if (mimeType === 'image/gif' && bytes.length >= 10) {
      return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
    }
    if (mimeType === 'image/webp' && bytes.length >= 30) {
      const chunk = bytes.toString('ascii', 12, 16);
      if (chunk === 'VP8X') {
        const w = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
        const h = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
        return { width: w, height: h };
      }
      if (chunk === 'VP8 ' && bytes.length >= 30) {
        return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
      }
      if (chunk === 'VP8L' && bytes.length >= 25) {
        const bits = bytes.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
    }
    if (mimeType === 'image/jpeg') {
      let off = 2;
      while (off + 8 < bytes.length) {
        if (bytes[off] !== 0xff) break;
        const marker = bytes[off + 1];
        if (marker === 0xd9 || marker === 0xda) break;
        const segLen = bytes.readUInt16BE(off + 2);
        if (segLen < 2) break;
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker) && off + 9 <= bytes.length) {
          return { height: bytes.readUInt16BE(off + 5), width: bytes.readUInt16BE(off + 7) };
        }
        off += 2 + segLen;
      }
    }
  } catch {}
  return null;
}

let activeThumbJobs = 0;
const thumbQueue = [];
const inFlightThumbs = new Map();
let ffmpegChecked = false;
let ffmpegAvailable = false;

function runThumbSlot(fn) {
  return new Promise((resolveJob, rejectJob) => {
    const start = () => {
      activeThumbJobs++;
      Promise.resolve().then(fn).then(resolveJob, rejectJob).finally(() => {
        activeThumbJobs--;
        const next = thumbQueue.shift();
        if (next) next();
      });
    };
    if (activeThumbJobs < THUMB_MAX_CONCURRENT) start();
    else thumbQueue.push(start);
  });
}

async function generateThumbFile(srcPath, tmpPath, mimeType) {
  if (process.platform === 'darwin') {
    await execFileAsync('/usr/bin/sips', ['-Z', String(THUMB_MAX_DIM), '-s', 'format', 'jpeg', '-s', 'formatOptions', '80', srcPath, '--out', tmpPath], { timeout: 12000, windowsHide: true });
    return;
  }
  if (!ffmpegChecked) {
    ffmpegChecked = true;
    try { await execFileAsync('ffmpeg', ['-version'], { timeout: 3000, windowsHide: true }); ffmpegAvailable = true; }
    catch { ffmpegAvailable = false; }
  }
  if (ffmpegAvailable) {
    await execFileAsync('ffmpeg', ['-y', '-v', 'error', '-i', srcPath, '-frames:v', '1', '-vf', `scale=${THUMB_MAX_DIM}:${THUMB_MAX_DIM}:force_original_aspect_ratio=decrease`, '-q:v', '4', '-f', 'image2', tmpPath], { timeout: 15000, windowsHide: true });
    return;
  }
  if (process.platform === 'win32' && (mimeType === 'image/png' || mimeType === 'image/jpeg')) {
    const script = [
      'Add-Type -AssemblyName System.Drawing;',
      '$src = [System.Drawing.Image]::FromFile($env:SUMMON_THUMB_SRC);',
      'try {',
      `  $max = ${THUMB_MAX_DIM};`,
      '  $ratio = [Math]::Min($max / [double]$src.Width, $max / [double]$src.Height);',
      '  if ($ratio -ge 1) { $ratio = 1; }',
      '  $w = [Math]::Max(1, [int][Math]::Round($src.Width * $ratio));',
      '  $h = [Math]::Max(1, [int][Math]::Round($src.Height * $ratio));',
      '  $bmp = New-Object System.Drawing.Bitmap($w, $h);',
      '  try {',
      '    $g = [System.Drawing.Graphics]::FromImage($bmp);',
      '    try {',
      '      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic;',
      '      $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality;',
      '      $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality;',
      '      $g.Clear([System.Drawing.Color]::White);',
      '      $g.DrawImage($src, 0, 0, $w, $h);',
      '    } finally { $g.Dispose(); }',
      '    $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq "image/jpeg" } | Select-Object -First 1;',
      '    $ep = New-Object System.Drawing.Imaging.EncoderParameters(1);',
      '    $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]82);',
      '    $bmp.Save($env:SUMMON_THUMB_DST, $codec, $ep);',
      '  } finally { $bmp.Dispose(); }',
      '} finally { $src.Dispose(); }',
    ].join(' ');
    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 15000,
      windowsHide: true,
      env: { ...process.env, SUMMON_THUMB_SRC: srcPath, SUMMON_THUMB_DST: tmpPath },
    });
    return;
  }
  throw new Error('no thumbnail backend');
}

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

export async function createThumbnailBuffer(origBytes, mimeType, cacheKey, cacheDir) {
  if (mimeType === 'image/gif') return null;
  if (mimeType === 'image/webp' && isAnimatedWebp(origBytes)) return null;
  const dims = probeImageDimensions(origBytes, mimeType);
  if (dims) {
    if (Math.max(dims.width, dims.height) <= THUMB_MAX_DIM) return null;
  } else if (origBytes.length <= THUMB_MIN_BYTES) {
    return null;
  }
  const safeKey = String(cacheKey || '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || randomUUID();
  const thumbPath = join(cacheDir, `${safeKey}.jpg`);
  try {
    const cached = await readFile(thumbPath);
    if (cached.length > 0 && cached[0] === 0xff && cached[1] === 0xd8) return cached;
  } catch {}
  const flightKey = `buf:${thumbPath}`;
  let job = inFlightThumbs.get(flightKey);
  if (!job) {
    job = runThumbSlot(async () => {
      await mkdir(cacheDir, { recursive: true });
      const ext = mimeType === 'image/png' ? '.png' : mimeType === 'image/webp' ? '.webp' : '.jpg';
      const srcTmp = join(cacheDir, `.src.${randomUUID()}${ext}`);
      const dstTmp = join(cacheDir, `.dst.${randomUUID()}.jpg`);
      try {
        await writeFile(srcTmp, origBytes);
        await generateThumbFile(srcTmp, dstTmp, mimeType);
        const out = await readFile(dstTmp);
        if (out.length > 0 && out[0] === 0xff && out[1] === 0xd8) {
          await rename(dstTmp, thumbPath);
          return out;
        }
        return null;
      } catch {
        return null;
      } finally {
        await rm(srcTmp, { force: true }).catch(() => {});
        await rm(dstTmp, { force: true }).catch(() => {});
      }
    }).finally(() => { inFlightThumbs.delete(flightKey); });
    inFlightThumbs.set(flightKey, job);
  }
  return job;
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

  async readThumbnail(id, directory, dataPath, origBytes, mimeType) {
    if (mimeType === 'image/gif' || (mimeType === 'image/webp' && isAnimatedWebp(origBytes))) return null;
    const dims = probeImageDimensions(origBytes, mimeType);
    if (dims) {
      if (Math.max(dims.width, dims.height) <= THUMB_MAX_DIM) return null;
    } else if (origBytes.length <= THUMB_MIN_BYTES) {
      return null;
    }
    const thumbPath = join(directory, 'thumb.jpg');
    try {
      const cached = await readFile(thumbPath);
      if (cached.length > 0 && cached[0] === 0xff && cached[1] === 0xd8) return cached;
    } catch {}
    let job = inFlightThumbs.get(id);
    if (!job) {
      job = runThumbSlot(async () => {
        const tmpPath = join(directory, `.thumb.${randomUUID()}.jpg`);
        try {
          await generateThumbFile(dataPath, tmpPath, mimeType);
          const out = await readFile(tmpPath);
          if (out.length > 0 && out[0] === 0xff && out[1] === 0xd8) {
            await rename(tmpPath, thumbPath);
            return out;
          }
          await rm(tmpPath, { force: true }).catch(() => {});
          return null;
        } catch {
          await rm(tmpPath, { force: true }).catch(() => {});
          return null;
        }
      }).finally(() => { inFlightThumbs.delete(id); });
      inFlightThumbs.set(id, job);
    }
    return job;
  }

  async read(id, preview = false, { thumb = false } = {}) {
    const record = this.get(id);
    const directory = this.directory(id);
    const dataPath = join(directory, 'data');
    if (preview === 'view') {
      if (!openable(record.name)) fail('此附件没有独立预览入口', 404);
      const source = await readFile(dataPath);
      const html = /\.html?$/i.test(record.name);
      const escaped = html ? source : Buffer.from(`<!doctype html><meta charset="utf-8"><title>文件预览</title><style>body{margin:24px;font:16px system-ui}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style><pre>${source.toString('utf8').replace(/[&<>]/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[char]))}</pre>`);
      return { record, bytes: escaped, headers: {'Content-Type':'text/html; charset=utf-8','Content-Length':String(escaped.length),
        'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
        // Opaque sandbox origin: scripts can run offline, but cannot access
        // Summon's cookies/storage/API or send uploaded user data elsewhere.
        'Content-Security-Policy': "sandbox allow-scripts allow-forms allow-downloads; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; worker-src blob:; form-action 'none'; frame-ancestors 'self'; base-uri 'none'" } };
    }
    if (preview && !record.previewUrl) fail('此附件不支持图片预览', 404);
    const disp = `${preview ? 'inline' : 'attachment'}; filename="attachment"; filename*=UTF-8''${encodeURIComponent(record.name).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`;
    if (preview === true && thumb) {
      try {
        const cachedThumb = await readFile(join(directory, 'thumb.jpg'));
        if (cachedThumb.length > 0 && cachedThumb[0] === 0xff && cachedThumb[1] === 0xd8) {
          return { record, bytes: cachedThumb, headers: {
            'Content-Type': 'image/jpeg',
            'Content-Length': String(cachedThumb.length),
            'Content-Disposition': disp,
            'Cache-Control': 'private, max-age=86400, immutable', 'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "sandbox; default-src 'none'", 'Referrer-Policy': 'no-referrer',
          } };
        }
      } catch {}
    }
    const bytes = await readFile(dataPath);
    // Recheck the bytes before granting an inline type, including after a server restart.
    const mimeType = preview ? rasterType(bytes) : 'application/octet-stream';
    if (preview && !mimeType) fail('此附件不支持图片预览', 404);
    let outBytes = bytes;
    let outMime = mimeType;
    if (preview === true && thumb) {
      const thumbBytes = await this.readThumbnail(id, directory, dataPath, bytes, mimeType);
      if (thumbBytes) {
        outBytes = thumbBytes;
        outMime = 'image/jpeg';
      }
    }
    return { record, bytes: outBytes, headers: {
      'Content-Type': outMime,
      'Content-Length': String(outBytes.length),
      'Content-Disposition': disp,
      'Cache-Control': preview ? 'private, max-age=86400, immutable' : 'private, no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'", 'Referrer-Policy': 'no-referrer',
    } };
  }

}
