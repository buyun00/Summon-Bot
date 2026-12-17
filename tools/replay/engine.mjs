// Installed in the per-case Codex engine directory. ExecRunner owns stdin/stdout.
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

const { url, token, readWorkerPages } = JSON.parse(await readFile(new URL('../../config/replay-engine-control.json', import.meta.url), 'utf8'));

// Run in the actual worker, on open AND next. Only report synthetic observations,
// never the session credential, query URL, host paths or an entire work packet.
async function inspectWorkerPages() {
  const endpoint = process.env.SUMMON_COGNITION_QUERY_URL;
  const credential = process.env.SUMMON_COGNITION_QUERY_TOKEN;
  if (!credential || !endpoint) return { error: 'missing_worker_channel' };
  const query = async fields => {
    const res = await fetch(endpoint, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { authorization: 'Bearer ' + credential, 'content-type': 'application/json' }, body: JSON.stringify(fields) });
    if (!res.ok) throw new Error('worker_http_' + res.status);
    return res.json();
  };
  try {
    const { packet } = await query({ op: 'packet' });
    const page = await query({ op: 'messages', offset: 2, limit: 1 });
    const extra = await query({ op: 'attachments', offset: packet.attachments.next_offset, limit: 1 });
    const file = extra.attachments.items[0];
    const materialized = file?.readable && file.path === 'p13.txt' && file.host_path
      ? await readFile(file.host_path, 'utf8') : '';
    return {
      originalCount: packet.user_originals_total, truncated: packet.user_originals_truncated,
      summary: packet.user_originals.map(m => m.message_id),
      origin: packet.user_originals.find(m => m.is_goal_origin)?.message_id,
      correction: packet.user_originals.find(m => m.is_correction)?.message_id,
      middle: page.user_originals[0]?.message_id, pageSize: page.user_originals.length, nextMessage: page.next_offset,
      total: packet.attachments.total, offset: packet.attachments.next_offset, batch: packet.attachments.items.length,
      lastFile: file?.path, marker: materialized.match(/PAGE-[0-9]+/)?.[0], version: page.goal_revision,
    };
  } catch (error) {
    return { error: /^worker_http_\d+$/.test(error.message) ? error.message : 'worker_lookup_failed' };
  }
}
let startCall;
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  if (frame.summonStart) startCall = frame.summonStart.callId;
  if (frame.summonInput?.type === 'stop') break;
  const worker = readWorkerPages && frame.summonStart ? await inspectWorkerPages() : undefined;
  const response = await fetch(url, { method: 'POST', headers: {
    authorization: 'Bearer ' + token, 'content-type': 'application/json',
  }, body: JSON.stringify({ startCall, ...frame, worker }) });
  if (!response.ok) throw new Error('Replay engine control returned ' + response.status);
  const { events } = await response.json();
  for (const event of events) process.stdout.write(JSON.stringify({ summonEvent: event }) + '\n');
  if (events.some(event => event.type === 'outcome')) break;
}
process.stdin.unref();
