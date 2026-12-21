import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const windows = process.platform === 'win32';
const emit = (type, fields = {}) => process.stdout.write(JSON.stringify({ summonEvent: { type, ...fields } }) + '\n');

function killChildTree(child) {
  if (!child?.pid) {
    try { child?.kill(); } catch {}
    return;
  }
  if (windows) {
    try {
      const killer = spawn(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.on('error', () => { try { child.kill(); } catch {} });
      return;
    } catch {}
  }
  try { child.kill('SIGTERM'); } catch {}
  setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 500).unref?.();
}

let activeChild = null;
let stopping = false;

function collectAddDirArgs(payload) {
  const dirs = new Set();
  const addDir = raw => {
    if (typeof raw !== 'string' || !raw.trim()) return;
    const abs = resolve(raw.trim());
    if (existsSync(abs)) dirs.add(abs);
  };
  if (Array.isArray(payload.extra_dirs)) {
    for (const dir of payload.extra_dirs) addDir(dir);
  }
  if (typeof payload.session_resources_dir === 'string' && payload.session_resources_dir.trim()) {
    try { mkdirSync(payload.session_resources_dir.trim(), { recursive: true }); } catch {}
    addDir(payload.session_resources_dir);
  }
  if (Array.isArray(payload.materialized_resources)) {
    for (const item of payload.materialized_resources) {
      if (typeof item?.host_path === 'string' && item.host_path.trim()) {
        addDir(dirname(item.host_path.trim()));
      }
    }
  }
  const out = [];
  for (const dir of dirs) out.push('--add-dir', dir);
  return out;
}

async function run(payload) {
  const exe = payload.executable || 'claude';
  const model = typeof payload.model === 'string' && payload.model.trim() ? payload.model.trim() : '';
  const rawEffort = typeof payload.effort === 'string' && payload.effort.trim() ? payload.effort.trim().toLowerCase() : '';
  const effortMap = { minimal: 'low', low: 'low', medium: 'medium', high: 'high', xhigh: 'max', max: 'max' };
  const effort = effortMap[rawEffort] || '';
  const readOnly = payload.sandbox === 'read-only' || payload.readOnly === true;
  const args = [
    '--print',
    '--output-format', payload.outputFormat || 'stream-json',
    '--verbose',
    ...(readOnly ? ['--permission-mode', 'plan', '--disallowedTools', 'Edit,Write,NotebookEdit,MultiEdit'] : []),
    ...(model ? ['--model', model] : []),
    ...(effort ? ['--effort', effort] : []),
    ...collectAddDirArgs(payload),
    ...(payload.sessionId ? ['--resume', String(payload.sessionId)] : []),
    ...(Array.isArray(payload.extraArgs) ? payload.extraArgs.map(String) : []),
  ];

  const child = spawn(exe, args, {
    cwd: process.cwd(),
    env: process.env,
    shell: windows && !/\.exe$/i.test(exe),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  activeChild = child;
  child.stdin.on('error', () => {});
  child.stdin.end(String(payload.text || ''));

  let stderrTail = '', finalText = '', error = null;
  let resultSucceeded = false;
  let exitGraceTimer = null;
  let exitResolved = false;

  const errRl = createInterface({ input: child.stderr, crlfDelay: Infinity });
  errRl.on('line', line => {
    if (line.trim()) {
      stderrTail = stderrTail ? `${stderrTail}\n${line}` : line;
      emit('progress', { text: line.slice(0, 400), phase: 'stderr' });
    }
  });

  let resolveExit;
  const exitPromise = new Promise(resolve => { resolveExit = resolve; });
  const finishExit = value => {
    if (exitResolved) return;
    exitResolved = true;
    clearTimeout(exitGraceTimer);
    resolveExit(value);
  };
  const outRl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const armExitGrace = (fallbackOutcome = null) => {
    if (exitGraceTimer || exitResolved) return;
    exitGraceTimer = setTimeout(() => {
      if (exitResolved) return;
      try { outRl.close(); } catch {}
      try { errRl.close(); } catch {}
      try { child.stdout?.destroy(); } catch {}
      try { child.stderr?.destroy(); } catch {}
      try { child.stdin?.destroy(); } catch {}
      killChildTree(child);
      finishExit(fallbackOutcome || { code: resultSucceeded ? 0 : null, signal: resultSucceeded ? null : 'SIGTERM', forced: true });
    }, 1500);
    exitGraceTimer.unref?.();
  };

  child.once('error', err => finishExit({ error: `无法启动 claude：${err.message}` }));
  child.once('exit', (code, signal) => armExitGrace({ code, signal, forced: true }));
  child.once('close', (code, signal) => finishExit({ code, signal }));

  for await (const line of outRl) {
    if (!line.trimStart().startsWith('{')) { finalText = finalText + line + '\n'; continue; }
    let frame;
    try { frame = JSON.parse(line); } catch { continue; }
    if (frame.session_id) emit('session', { sessionId: String(frame.session_id) });
    if (frame.type === 'assistant' && !frame.parent_tool_use_id) {
      const parts = Array.isArray(frame.message?.content) ? frame.message.content : [];
      const text = parts.filter(p => p.type === 'text' && p.text).map(p => p.text).join('\n');
      const tools = parts.filter(p => p.type === 'tool_use');
      if (text || tools[0]?.name) emit('progress', { text: (text || tools[0].name).slice(0, 400) });
      for (const t of tools) {
        const cmd = t.input?.command || t.input?.query || t.input?.url || undefined;
        emit('tool', { itemId: t.id, tool: t.name, phase: 'call', status: 'running', ...(cmd ? { command: String(cmd).slice(0, 300) } : {}) });
      }
    }
    if (frame.type === 'result') {
      if (typeof frame.result === 'string') finalText = frame.result;
      if (frame.is_error || (frame.subtype && frame.subtype !== 'success')) {
        resultSucceeded = false;
        error ||= frame.errors?.join?.('\n') || frame.result || frame.subtype;
      } else {
        resultSucceeded = true;
      }
      armExitGrace();
    }
  }

  const outcome = await exitPromise;
  clearTimeout(exitGraceTimer);
  activeChild = null;
  error ||= outcome.error;
  if (!error && !stopping && !resultSucceeded && outcome.code !== 0) {
    error = stderrTail.trim() || `claude exited with ${outcome.signal || `code ${outcome.code}`}`;
  }
  const result = finalText.trim();
  if (result) emit('result', { text: result, confirmed: !error });
  emit('outcome', stopping ? { status: 'stopped' } : error ? { status: 'failed', error: String(error) } : { status: 'completed' });
  if (error && !stopping) process.exitCode = 1;
}

const stdinRl = createInterface({ input: process.stdin });
let started = false;
stdinRl.on('line', line => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.summonStart && !started) {
    started = true;
    void run(msg.summonStart).finally(() => stdinRl.close());
  } else if (msg.summonInput?.type === 'stop') {
    stopping = true;
    killChildTree(activeChild);
  }
});
