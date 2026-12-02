// Installed in the per-case Codex engine directory. ExecRunner owns stdin/stdout.
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';

const { url, token } = JSON.parse(await readFile(new URL('../../config/replay-engine-control.json', import.meta.url), 'utf8'));
let startCall;
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  if (frame.summonStart) startCall = frame.summonStart.callId;
  if (frame.summonInput?.type === 'stop') break;
  const response = await fetch(url, { method: 'POST', headers: {
    authorization: 'Bearer ' + token, 'content-type': 'application/json',
  }, body: JSON.stringify({ startCall, ...frame }) });
  if (!response.ok) throw new Error('Replay engine control returned ' + response.status);
  const { events } = await response.json();
  for (const event of events) process.stdout.write(JSON.stringify({ summonEvent: event }) + '\n');
  if (events.some(event => event.type === 'outcome')) break;
}
process.stdin.unref();
