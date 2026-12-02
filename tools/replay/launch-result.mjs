import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

// Docker and Node both use 1 for unrelated process errors. Only a scored case may
// produce a business failure. Forward stdout as it arrives and check every case report.
export async function runDockerCases(args, processOptions, expected, mode) {
  const child = spawn('docker', args, { ...processOptions, stdio: ['ignore','pipe','inherit'] });
  const completion = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  const reports = new Map();
  let duplicate = false;
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  lines.on('line', line => {
    process.stdout.write(line + '\n');
    if (!line.startsWith('{')) return;
    let value;
    try { value = JSON.parse(line); } catch { return; }
    if (value.record !== 'replay.case' || value.mode !== mode || !expected.includes(value.case)) return;
    if (reports.has(value.case)) duplicate = true;
    reports.set(value.case, value.result);
  });
  const [{ code, signal }] = await Promise.all([completion, new Promise(resolve => lines.once('close', resolve))]);
  const missing = expected.filter(id => !reports.has(id));
  const results = [...reports.values()];
  const scored = results.includes('behavior') ? 1 : results.some(r => r !== 'passed') ? 2 : 0;
  if (missing.length || duplicate || signal || code !== scored) {
    console.error('Incomplete replay process: ' + JSON.stringify({ code, signal, missing, duplicate, reported_code: scored }));
    return 2;
  }
  return scored;
}
