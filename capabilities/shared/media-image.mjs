import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const MAX_CONCURRENT_JOBS = 2;
const DEFAULT_MAX_WIDTH = 2000;
const DEFAULT_MAX_HEIGHT = 2000;
const DEFAULT_MAX_BYTES = 4_500_000; // base64 encoded byte ceiling (~3.37MB raw)
const DEFAULT_JPEG_QUALITY = 82;
const CACHE_MAX_TOTAL_BYTES = 128 * 1024 * 1024;
const CACHE_PRUNE_INTERVAL_MS = 5 * 60_000;

let activeJobs = 0;
const jobQueue = [];
const inFlight = new Map();
let ffmpegChecked = false;
let ffmpegAvailable = false;
let lastCachePruneAt = 0;

function runSlot(fn) {
  return new Promise((resolveJob, rejectJob) => {
    const start = () => {
      activeJobs++;
      Promise.resolve().then(fn).then(resolveJob, rejectJob).finally(() => {
        activeJobs--;
        const next = jobQueue.shift();
        if (next) next();
      });
    };
    if (activeJobs < MAX_CONCURRENT_JOBS) start();
    else jobQueue.push(start);
  });
}

async function hasFfmpeg() {
  if (ffmpegChecked) return ffmpegAvailable;
  ffmpegChecked = true;
  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 3000, windowsHide: true });
    ffmpegAvailable = true;
  } catch {
    ffmpegAvailable = false;
  }
  return ffmpegAvailable;
}

export function rasterType(bytes) {
  if (!bytes || bytes.length < 4) return null;
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && bytes.toString('ascii', 12, 16) === 'IHDR') return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes.length >= 13 && /^(GIF87a|GIF89a)$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.length >= 16 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

export function isAnimatedWebp(bytes) {
  if (!bytes || bytes.length < 30 || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') return false;
  if (bytes.toString('ascii', 12, 16) === 'VP8X' && (bytes[20] & 0x02)) return true;
  return bytes.subarray(12, Math.min(bytes.length, 1024)).includes(Buffer.from('ANIM'));
}

export function pngHasAlpha(bytes) {
  if (!bytes || bytes.length < 26) return false;
  if (rasterType(bytes) !== 'image/png') return false;
  const colorType = bytes[25];
  // 4 = grayscale + alpha, 6 = RGBA
  if (colorType === 4 || colorType === 6) return true;
  // Scan PNG chunks before IDAT for tRNS (palette/key transparency)
  let off = 8;
  while (off + 8 <= bytes.length) {
    const chunkLen = bytes.readUInt32BE(off);
    const type = bytes.toString('ascii', off + 4, off + 8);
    if (type === 'tRNS') return true;
    if (type === 'IDAT' || type === 'IEND') break;
    const next = off + 12 + chunkLen;
    if (next <= off || next > bytes.length) break;
    off = next;
  }
  return false;
}

export function probeImageDimensions(bytes, mimeType = rasterType(bytes)) {
  try {
    if (!bytes || !mimeType) return null;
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

export function mediaKindOf(mimeType = '', fileName = '') {
  const mime = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  if (mime === 'application/pdf' || mime.startsWith('text/') || /word|officedocument|spreadsheet|presentation|json|xml|csv|markdown/i.test(mime)) {
    return 'document';
  }
  const ext = extname(String(fileName || '')).toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif', '.heic'].includes(ext)) return 'image';
  if (['.mp3', '.wav', '.m4a', '.ogg', '.flac', '.aac', '.opus'].includes(ext)) return 'audio';
  if (['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v'].includes(ext)) return 'video';
  if (['.pdf', '.docx', '.xlsx', '.pptx', '.txt', '.md', '.csv', '.json', '.html', '.htm'].includes(ext)) return 'document';
  return 'other';
}

function base64Size(rawLen) {
  return 4 * Math.ceil(rawLen / 3);
}

async function transcodeImageFile(srcPath, dstPath, { srcMime, targetFormat, maxDim, jpegQuality = 82, hasAlpha = false }) {
  const format = targetFormat === 'png' ? 'png' : 'jpeg';
  if (process.platform === 'darwin') {
    const args = format === 'png'
      ? ['-Z', String(maxDim), '-s', 'format', 'png', srcPath, '--out', dstPath]
      : ['-Z', String(maxDim), '-s', 'format', 'jpeg', '-s', 'formatOptions', String(jpegQuality), srcPath, '--out', dstPath];
    await execFileAsync('/usr/bin/sips', args, { timeout: 20_000, windowsHide: true });
    return;
  }
  if (await hasFfmpeg()) {
    const qv = Math.max(2, Math.min(20, Math.round(2 + (100 - jpegQuality) * 0.22)));
    if (format === 'png') {
      await execFileAsync('ffmpeg', [
        '-y', '-v', 'error', '-i', srcPath, '-frames:v', '1',
        '-vf', `scale=${maxDim}:${maxDim}:force_original_aspect_ratio=decrease`,
        '-f', 'image2', '-vcodec', 'png', dstPath,
      ], { timeout: 20_000, windowsHide: true });
      return;
    }
    if (hasAlpha) {
      // Composite transparent PNG onto light neutral gray checkerboard (#D8D8D8 / #EAEAEA) so transparency is visually obvious, never pure white
      try {
        const fc = `[0:v]scale=${maxDim}:${maxDim}:force_original_aspect_ratio=decrease,format=rgba,split[fg][ref];[ref]geq=r='if(mod(floor(X/16)+floor(Y/16),2),216,234)':g='if(mod(floor(X/16)+floor(Y/16),2),216,234)':b='if(mod(floor(X/16)+floor(Y/16),2),216,234)':a=255[bg];[bg][fg]overlay=0:0:format=auto`;
        await execFileAsync('ffmpeg', [
          '-y', '-v', 'error', '-i', srcPath, '-frames:v', '1',
          '-filter_complex', fc, '-q:v', String(qv), '-f', 'image2', dstPath,
        ], { timeout: 20_000, windowsHide: true });
        return;
      } catch {}
    }
    await execFileAsync('ffmpeg', [
      '-y', '-v', 'error', '-i', srcPath, '-frames:v', '1',
      '-vf', `scale=${maxDim}:${maxDim}:force_original_aspect_ratio=decrease`,
      '-q:v', String(qv), '-f', 'image2', dstPath,
    ], { timeout: 20_000, windowsHide: true });
    return;
  }
  if (process.platform === 'win32' && (srcMime === 'image/png' || srcMime === 'image/jpeg' || srcMime === 'image/gif')) {
    const drawBg = format === 'jpeg'
      ? (hasAlpha
        ? [
            '$c1 = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 216, 216, 216));',
            '$c2 = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 234, 234, 234));',
            'try {',
            '  $g.FillRectangle($c2, 0, 0, $w, $h);',
            '  for ($yy = 0; $yy -lt $h; $yy += 16) {',
            '    for ($xx = 0; $xx -lt $w; $xx += 16) {',
            '      if ((([int]($xx / 16) + [int]($yy / 16)) % 2) -eq 0) { $g.FillRectangle($c1, $xx, $yy, 16, 16); }',
            '    }',
            '  }',
            '} finally { $c1.Dispose(); $c2.Dispose(); }',
          ].join(' ')
        : '$g.Clear([System.Drawing.Color]::FromArgb(255, 234, 234, 234));')
      : '$g.Clear([System.Drawing.Color]::Transparent);';
    const saveStmt = format === 'png'
      ? '$bmp.Save($env:SUMMON_IMG_DST, [System.Drawing.Imaging.ImageFormat]::Png);'
      : [
          '$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq "image/jpeg" } | Select-Object -First 1;',
          '$ep = New-Object System.Drawing.Imaging.EncoderParameters(1);',
          `$ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]${Math.max(40, Math.min(95, jpegQuality))});`,
          '$bmp.Save($env:SUMMON_IMG_DST, $codec, $ep);',
        ].join(' ');
    const pixelFmt = format === 'png'
      ? '[System.Drawing.Imaging.PixelFormat]::Format32bppArgb'
      : '[System.Drawing.Imaging.PixelFormat]::Format24bppRgb';
    const script = [
      'Add-Type -AssemblyName System.Drawing;',
      '$src = [System.Drawing.Image]::FromFile($env:SUMMON_IMG_SRC);',
      'try {',
      `  $max = ${Math.max(64, maxDim)};`,
      '  $ratio = [Math]::Min($max / [double]$src.Width, $max / [double]$src.Height);',
      '  if ($ratio -ge 1) { $ratio = 1; }',
      '  $w = [Math]::Max(1, [int][Math]::Round($src.Width * $ratio));',
      '  $h = [Math]::Max(1, [int][Math]::Round($src.Height * $ratio));',
      `  $bmp = New-Object System.Drawing.Bitmap($w, $h, ${pixelFmt});`,
      '  try {',
      '    $g = [System.Drawing.Graphics]::FromImage($bmp);',
      '    try {',
      '      $g.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceOver;',
      '      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic;',
      '      $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality;',
      '      $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality;',
      drawBg,
      '      $g.DrawImage($src, 0, 0, $w, $h);',
      '    } finally { $g.Dispose(); }',
      saveStmt,
      '  } finally { $bmp.Dispose(); }',
      '} finally { $src.Dispose(); }',
    ].join(' ');
    await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 20_000,
      windowsHide: true,
      env: { ...process.env, SUMMON_IMG_SRC: srcPath, SUMMON_IMG_DST: dstPath },
    });
    return;
  }
  throw new Error('No image resize backend available on this host');
}

function maybePruneCacheDir(cacheDir) {
  const now = Date.now();
  if (!cacheDir || now - lastCachePruneAt < CACHE_PRUNE_INTERVAL_MS) return;
  lastCachePruneAt = now;
  try {
    if (!existsSync(cacheDir)) return;
    const items = [];
    let total = 0;
    for (const name of readdirSync(cacheDir)) {
      if (name.startsWith('.')) continue;
      const full = join(cacheDir, name);
      try {
        const st = statSync(full);
        if (!st.isFile()) continue;
        total += st.size;
        items.push({ full, size: st.size, mtimeMs: st.mtimeMs });
      } catch {}
    }
    if (total <= CACHE_MAX_TOTAL_BYTES) return;
    items.sort((a, b) => a.mtimeMs - b.mtimeMs);
    const target = Math.floor(CACHE_MAX_TOTAL_BYTES * 0.75);
    for (const item of items) {
      if (total <= target) break;
      try { rmSync(item.full, { force: true }); total -= item.size; } catch {}
    }
  } catch {}
}

/**
 * Fidelity-first adaptive image preparation for multimodal LLM input.
 * 1) Passthrough untouched if already within (maxWidth, maxHeight, maxBytes) — preserves 100% PNG alpha & pixel crispness.
 * 2) If oversized PNG with alpha, try scaled PNG first to preserve transparency.
 * 3) Fall back to adaptive JPEG ladder (using neutral checkerboard for transparent images, never pure white).
 */
export async function prepareImageForModel(bytes, {
  mimeType = null,
  cacheKey = '',
  cacheDir = null,
  maxWidth = DEFAULT_MAX_WIDTH,
  maxHeight = DEFAULT_MAX_HEIGHT,
  maxBytes = DEFAULT_MAX_BYTES,
  jpegQuality = DEFAULT_JPEG_QUALITY,
} = {}) {
  const detected = rasterType(bytes);
  if (!detected) throw Object.assign(new Error('Unsupported or invalid raster image bytes'), { status: 409, code: 'invalid_image' });
  const effectiveMaxW = Math.max(256, Number(maxWidth) || DEFAULT_MAX_WIDTH);
  const effectiveMaxH = Math.max(256, Number(maxHeight) || DEFAULT_MAX_HEIGHT);
  const effectiveMaxBytes = Math.max(256_000, Number(maxBytes) || DEFAULT_MAX_BYTES);
  const effectiveQuality = Math.max(50, Math.min(95, Number(jpegQuality) || DEFAULT_JPEG_QUALITY));

  const dims = probeImageDimensions(bytes, detected);
  const rawEncoded = base64Size(bytes.length);
  const withinDims = !dims || (dims.width <= effectiveMaxW && dims.height <= effectiveMaxH);
  const withinBytes = rawEncoded <= effectiveMaxBytes;

  // Tier 1: Zero-loss passthrough
  if (withinDims && withinBytes) {
    return {
      type: 'image',
      mimeType: detected,
      data: bytes.toString('base64'),
      width: dims?.width ?? null,
      height: dims?.height ?? null,
      originalBytes: bytes.length,
      encodedBytes: rawEncoded,
      resized: false,
    };
  }

  const maxDim = Math.min(effectiveMaxW, effectiveMaxH);
  const rawSafeKey = cacheKey ? String(cacheKey).replace(/[^a-zA-Z0-9._-]/g, '_') : '';
  const safeBaseKey = rawSafeKey
    ? (rawSafeKey.length <= 80 ? rawSafeKey : `h_${createHash('sha256').update(String(cacheKey)).digest('hex').slice(0, 24)}`)
    : createHash('sha256').update(bytes.subarray(0, Math.min(bytes.length, 4096))).update(String(bytes.length)).digest('hex').slice(0, 24);
  const fullKey = `${safeBaseKey}_${maxDim}_${effectiveMaxBytes}`;
  const resolvedCacheDir = cacheDir ? resolve(cacheDir) : null;

  // Check disk cache
  if (resolvedCacheDir) {
    for (const [ext, outMime] of [['.png', 'image/png'], ['.jpg', 'image/jpeg']]) {
      const candidate = join(resolvedCacheDir, `${fullKey}${ext}`);
      try {
        const cached = await readFile(candidate);
        if (cached.length > 0 && rasterType(cached) === outMime && base64Size(cached.length) <= effectiveMaxBytes) {
          const outDims = probeImageDimensions(cached, outMime);
          return {
            type: 'image',
            mimeType: outMime,
            data: cached.toString('base64'),
            width: outDims?.width ?? null,
            height: outDims?.height ?? null,
            originalBytes: bytes.length,
            encodedBytes: base64Size(cached.length),
            resized: true,
          };
        }
      } catch {}
    }
  }

  const flightKey = resolvedCacheDir ? `${resolvedCacheDir}|${fullKey}` : `mem|${fullKey}|${bytes.length}`;
  let pending = inFlight.get(flightKey);
  if (!pending) {
    pending = runSlot(async () => {
      const workDir = resolvedCacheDir || join(process.env.TEMP || process.env.TMP || '/tmp', 'summon-model-img-cache');
      await mkdir(workDir, { recursive: true });
      const srcExt = detected === 'image/png' ? '.png' : detected === 'image/webp' ? '.webp' : detected === 'image/gif' ? '.gif' : '.jpg';
      const srcTmp = join(workDir, `.src.${randomUUID()}${srcExt}`);
      const alpha = detected === 'image/png' && pngHasAlpha(bytes);
      const tmpOutputs = [];
      try {
        await writeFile(srcTmp, bytes);
        const tryOutput = async (targetFormat, dim, quality) => {
          const outExt = targetFormat === 'png' ? '.png' : '.jpg';
          const outMime = targetFormat === 'png' ? 'image/png' : 'image/jpeg';
          const dstTmp = join(workDir, `.dst.${randomUUID()}${outExt}`);
          tmpOutputs.push(dstTmp);
          try {
            await transcodeImageFile(srcTmp, dstTmp, { srcMime: detected, targetFormat, maxDim: dim, jpegQuality: quality, hasAlpha: alpha });
            const outBuf = await readFile(dstTmp);
            if (!outBuf.length || rasterType(outBuf) !== outMime) return null;
            return { buf: outBuf, mimeType: outMime, ext: outExt, dstTmp };
          } catch {
            return null;
          }
        };

        let winner = null;
        // Tier 2: Preserve PNG alpha if possible
        if (alpha) {
          const pngTry = await tryOutput('png', maxDim, effectiveQuality);
          if (pngTry && base64Size(pngTry.buf.length) <= effectiveMaxBytes) {
            winner = pngTry;
          }
        }
        // Tier 3: Adaptive JPEG ladder
        if (!winner) {
          const ladder = [
            { dim: maxDim, quality: effectiveQuality },
            { dim: maxDim, quality: Math.min(72, effectiveQuality) },
            { dim: Math.min(1600, maxDim), quality: 72 },
            { dim: Math.min(1280, maxDim), quality: 60 },
            { dim: Math.min(960, maxDim), quality: 55 },
          ];
          let smallest = null;
          for (const step of ladder) {
            const attempt = await tryOutput('jpeg', step.dim, step.quality);
            if (!attempt) continue;
            if (!smallest || attempt.buf.length < smallest.buf.length) smallest = attempt;
            if (base64Size(attempt.buf.length) <= effectiveMaxBytes) {
              winner = attempt;
              break;
            }
          }
          if (!winner && smallest && base64Size(smallest.buf.length) <= effectiveMaxBytes) {
            winner = smallest;
          }
        }

        if (winner) {
          if (resolvedCacheDir) {
            const finalPath = join(resolvedCacheDir, `${fullKey}${winner.ext}`);
            await rename(winner.dstTmp, finalPath).catch(() => {});
            maybePruneCacheDir(resolvedCacheDir);
          }
          const outDims = probeImageDimensions(winner.buf, winner.mimeType);
          return {
            type: 'image',
            mimeType: winner.mimeType,
            data: winner.buf.toString('base64'),
            width: outDims?.width ?? null,
            height: outDims?.height ?? null,
            originalBytes: bytes.length,
            encodedBytes: base64Size(winner.buf.length),
            resized: true,
          };
        }

        // Last resort: if resize backend failed but raw bytes are under ceiling, return raw
        if (withinBytes) {
          return {
            type: 'image',
            mimeType: detected,
            data: bytes.toString('base64'),
            width: dims?.width ?? null,
            height: dims?.height ?? null,
            originalBytes: bytes.length,
            encodedBytes: rawEncoded,
            resized: false,
          };
        }
        throw Object.assign(new Error(`Image exceeds model limit (${effectiveMaxBytes} bytes) and could not be resized`), {
          status: 413,
          code: 'image_too_large',
        });
      } finally {
        await rm(srcTmp, { force: true }).catch(() => {});
        for (const f of tmpOutputs) await rm(f, { force: true }).catch(() => {});
      }
    }).finally(() => { inFlight.delete(flightKey); });
    inFlight.set(flightKey, pending);
  }
  return pending;
}
