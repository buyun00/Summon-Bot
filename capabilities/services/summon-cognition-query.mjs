#!/usr/bin/env node
import { readFileSync } from 'node:fs';

let url = process.env.SUMMON_COGNITION_QUERY_URL;
let token = process.env.SUMMON_COGNITION_QUERY_TOKEN;

const argv = process.argv.slice(2);
let op = 'packet';
let query = '';
let offset = 0;
let limit = 12;
const tags = [];

for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if ((arg === '--config' || arg === '-c') && argv[i + 1]) {
    try {
      const cfg = JSON.parse(readFileSync(argv[++i], 'utf8'));
      if (cfg?.url) url = String(cfg.url);
      if (cfg?.token) token = String(cfg.token);
    } catch {}
  } else if ((arg === '--op' || arg === '-o') && argv[i + 1]) {
    op = argv[++i];
  } else if ((arg === '--query' || arg === '-q') && argv[i + 1]) {
    query = argv[++i];
  } else if ((arg === '--offset') && argv[i + 1]) {
    offset = Number(argv[++i]) || 0;
  } else if ((arg === '--limit' || arg === '-n') && argv[i + 1]) {
    limit = Number(argv[++i]) || 12;
  } else if ((arg === '--tag' || arg === '-t') && argv[i + 1]) {
    tags.push(argv[++i]);
  }
}

if (!url || !token) {
  console.error('Summon read-only cognition query endpoint is unavailable in this session.');
  process.exit(2);
}

try {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      op,
      ...(query ? { query } : {}),
      offset,
      limit,
      ...(tags.length ? { tags } : {}),
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  process.stdout.write(JSON.stringify(data, null, 2) + '\n');
  process.exit(res.ok && data?.ok ? 0 : 1);
} catch (error) {
  console.error(error?.message || 'Cognition query request failed');
  process.exit(1);
}
