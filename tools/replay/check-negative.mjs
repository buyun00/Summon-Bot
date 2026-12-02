import { readFileSync } from 'node:fs';

const results = readFileSync(process.argv[2], 'utf8').split('\n').flatMap(line => {
  if (!line.startsWith('{')) return [];
  try { return [JSON.parse(line)]; } catch { return []; }
});
const correctFailure = results.some(r => r.case === 'report-lookup' && r.result === 'behavior' &&
  r.message?.startsWith('capture_missing:') && r.trace.some(t => t.stage === 'wire removed receipt output') &&
  r.trace.some(t => t.stage === 'summonStart') && !r.trace.some(t => t.stage === 'room.delivery'));
if (!correctFailure) { console.error('Missing-body control did not fail at receipt capture'); process.exitCode = 1; }
