#!/usr/bin/env node
const url = process.env.SUMMON_NATIVE_SEARCH_URL;
const token = process.env.SUMMON_NATIVE_SEARCH_TOKEN;

if (!url || !token) {
  console.error('Summon native search endpoint is unavailable in this environment.');
  process.exit(2);
}

const argv = process.argv.slice(2);
let source = 'web';
let connection = '';
let recency = '';
let urlArg = '';
let maxResults = 5;
const queryParts = [];

for (let i = 0; i < argv.length; i++) {
  const arg = argv[i];
  if ((arg === '--source' || arg === '-s') && argv[i + 1]) {
    source = argv[++i];
  } else if ((arg === '--query' || arg === '-q') && argv[i + 1]) {
    queryParts.push(argv[++i]);
  } else if ((arg === '--connection' || arg === '-c') && argv[i + 1]) {
    connection = argv[++i];
  } else if ((arg === '--recency' || arg === '-r') && argv[i + 1]) {
    recency = argv[++i];
  } else if ((arg === '--url' || arg === '-u') && argv[i + 1]) {
    urlArg = argv[++i];
  } else if ((arg === '--max-results' || arg === '-n') && argv[i + 1]) {
    maxResults = Number(argv[++i]) || 5;
  } else if (!arg.startsWith('-')) {
    queryParts.push(arg);
  }
}

const query = queryParts.join(' ').trim();
if (!query) {
  console.error('Usage: node summon-native-search.mjs --source web|x --query "<keywords>" [--url "<public-url>"] [--connection <id>] [--recency <range>] [--max-results <1-10>]');
  process.exit(1);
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
      query,
      source: source === 'x' ? 'x' : 'web',
      ...(urlArg ? { url: urlArg } : {}),
      ...(connection ? { connection } : {}),
      ...(recency ? { recency } : {}),
      max_results: Math.max(1, Math.min(10, Math.round(maxResults))),
    }),
    signal: AbortSignal.timeout(40_000),
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  process.stdout.write(JSON.stringify(data, null, 2) + '\n');
  process.exit(res.ok && data?.ok ? 0 : 1);
} catch (error) {
  console.error(error?.message || 'Native search request failed');
  process.exit(1);
}
