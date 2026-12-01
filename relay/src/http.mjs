export function json(res, status, value, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'private, no-store, no-transform',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(JSON.stringify(value));
}

export async function readJsonBody(req, limit = 65536) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw Object.assign(new Error('请求体过大'), { status: 413, code: 'request_too_large' });
    chunks.push(chunk);
  }
  if (!total) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('object required');
    return parsed;
  } catch {
    throw Object.assign(new Error('请求 JSON 格式无效'), { status: 400, code: 'invalid_json' });
  }
}

export async function readRawBody(req, limit = 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > limit) throw Object.assign(new Error('请求体过大'), { status: 413, code: 'request_too_large' });
    chunks.push(chunk);
  }
  return total ? Buffer.concat(chunks) : Buffer.alloc(0);
}

export function clientIp(req, trustProxy) {
  if (trustProxy) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (xff) return xff;
  }
  return req.socket?.remoteAddress || 'unknown';
}

export function createRateLimiter({ maxPerKey = 20, maxGlobal = 200, windowMs = 60_000 } = {}) {
  const entries = new Map();
  let globalReset = 0;
  let globalCount = 0;
  return key => {
    const now = Date.now();
    if (now >= globalReset) {
      globalReset = now + windowMs;
      globalCount = 0;
    }
    for (const [k, v] of entries) {
      if (v.reset <= now) entries.delete(k);
    }
    let item = entries.get(key);
    if (!item) {
      if (entries.size >= 4096) return false;
      item = { count: 0, reset: now + windowMs };
      entries.set(key, item);
    }
    item.count += 1;
    globalCount += 1;
    return item.count <= maxPerKey && globalCount <= maxGlobal;
  };
}
