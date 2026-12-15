import { open } from 'node:fs/promises';

async function readLogBytes(file, offset, length) {
  const buffer = Buffer.alloc(length);
  let used = 0;
  while (used < length) {
    const { bytesRead } = await file.read(buffer, used, length - used, offset + used);
    if (!bytesRead) break;
    used += bytesRead;
  }
  return buffer.subarray(0, used);
}

export async function readLogPage(filePath, offset = 0, limit = 65_536) {
  const fh = await open(filePath, 'r').catch(err => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  if (!fh) return { text: '', next_offset: offset, more: false };
  try {
    const size = (await fh.stat()).size;
    const len = Math.min(limit + 1, Math.max(0, size - offset));
    if (!len) return { text: '', next_offset: offset, more: false };
    const buf = await readLogBytes(fh, offset, len);
    let start = 0;
    while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++;
    let end = Math.min(limit, buf.length);
    while (end > start && end < buf.length && (buf[end] & 0xc0) === 0x80) end--;
    return { text: buf.toString('utf8', start, end), next_offset: offset + end, more: end < buf.length };
  } finally {
    await fh.close();
  }
}

export async function readLogTail(filePath, maxBytes = 12_288, maxLines = null) {
  const fh = await open(filePath, 'r').catch(err => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  if (!fh) return { text: '', start_offset: 0, next_offset: 0, total_bytes: 0, has_earlier: false, more: false };
  try {
    const size = (await fh.stat()).size;
    if (!size) return { text: '', start_offset: 0, next_offset: 0, total_bytes: 0, has_earlier: false, more: false };
    const start = Math.max(0, size - maxBytes);
    const buf = await readLogBytes(fh, start, size - start);
    let first = 0;
    if (start > 0) {
      const firstNl = buf.indexOf(0x0a);
      if (firstNl >= 0 && firstNl + 1 < buf.length) first = firstNl + 1;
      else {
        while (first < buf.length && (buf[first] & 0xc0) === 0x80) first++;
      }
    }
    let alignedStart = start + first;
    let text = buf.toString('utf8', first);
    if (Number.isSafeInteger(maxLines) && maxLines > 0) {
      const lines = text.split('\n');
      const trailingEmpty = lines.length > 1 && lines.at(-1) === '';
      const contentLines = trailingEmpty ? lines.slice(0, -1) : lines;
      if (contentLines.length > maxLines) {
        const dropped = contentLines.slice(0, contentLines.length - maxLines).join('\n') + '\n';
        alignedStart += Buffer.byteLength(dropped, 'utf8');
        text = contentLines.slice(-maxLines).join('\n') + (trailingEmpty ? '\n' : '');
      }
    }
    return {
      text,
      start_offset: alignedStart,
      next_offset: start + buf.length,
      total_bytes: size,
      has_earlier: alignedStart > 0,
      more: false,
    };
  } finally {
    await fh.close();
  }
}
