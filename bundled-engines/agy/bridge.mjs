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

const EFFORT_SUFFIX_RE = /-(low|medium|high|xhigh|max)$/i;
const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

function resolveModelArgs(payload) {
  const rawModel = typeof payload.model === 'string' ? payload.model.trim() : '';
  const rawEffort = typeof payload.effort === 'string' ? payload.effort.trim().toLowerCase() : '';
  let model = rawModel || process.env.SUMMON_AGY_DEFAULT_MODEL || 'gemini-4-hydrogen-high';
  const hasEffortSuffix = EFFORT_SUFFIX_RE.test(model);
  const isOrchestrator = /orchestrator/i.test(model);
  if (!hasEffortSuffix && !isOrchestrator && rawEffort && VALID_EFFORTS.has(rawEffort)) {
    model = `${model}-${rawEffort}`;
  } else if (!hasEffortSuffix && !isOrchestrator && !rawEffort) {
    model = `${model}-high`;
  }
  const args = ['--model', model];
  if (rawEffort && VALID_EFFORTS.has(rawEffort)) {
    const suffixMatch = model.match(EFFORT_SUFFIX_RE);
    if (!suffixMatch || suffixMatch[1].toLowerCase() !== rawEffort) {
      args.push('--effort', rawEffort);
    }
  }
  return args;
}

function summarizeToolCommand(toolName, params = {}) {
  const raw = params.CommandLine ?? params.command ?? params.Path ?? params.path ?? params.TargetFile ?? params.SearchPath ?? params.Query ?? params.query ?? params.Url ?? params.url ?? '';
  if (typeof raw === 'string' && raw.trim()) return raw.trim().slice(0, 400);
  return toolName || '';
}

let activeChild = null;
let stopping = false;
let ending = false;
let turnInFlight = false;
let pendingInterruptText = null;
const queuedMessages = [];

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

function formatAgyTurnContent(text, resources = []) {
  const base = String(text || '').trim();
  if (!Array.isArray(resources) || !resources.length) return base;
  const hasVisual = resources.some(r => {
    const kind = String(r?.media_kind || '').toLowerCase();
    const mime = String(r?.mimeType || '').toLowerCase();
    return kind === 'image' || kind === 'video' || kind === 'audio' || mime.startsWith('image/') || mime === 'application/pdf';
  });
  if (!hasVisual) return base;
  const hint = '[提示] 上述已挂载的只读图片/媒体文件目录已通过 --add-dir 授权给你，请直接用文件读取/多模态看图工具打开原图核对，不要凭文字猜测画面内容。';
  return base.includes(hint) ? base : `${base}\n\n${hint}`;
}

function writeUserTurn(child, text, resources = []) {
  if (!child?.stdin?.writable) return false;
  const content = formatAgyTurnContent(text, resources);
  if (!content) return false;
  turnInFlight = true;
  child.stdin.write(JSON.stringify({ event: 'user', message: { content } }) + '\n');
  return true;
}

async function runSingleProcess(payload, sessionId, initialText, initialResources = []) {
  const exe = payload.executable || (windows ? 'agy.exe' : 'agy');
  const readOnly = payload.sandbox === 'read-only' || payload.readOnly === true;
  const args = [
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    ...(readOnly ? ['--mode', 'plan', '--sandbox'] : ['--dangerously-skip-permissions']),
    '--disable-slash-commands',
    ...resolveModelArgs(payload),
    ...collectAddDirArgs(payload),
    ...(sessionId ? ['--conversation', String(sessionId)] : []),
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

  let stderrTail = '';
  let turnDeltas = '';
  let finalText = '';
  let error = null;
  let lastProgressAt = 0;
  let lastSessionId = sessionId || null;
  let resultSucceeded = false;
  let exitGraceTimer = null;
  let exitResolved = false;

  const errRl = createInterface({ input: child.stderr, crlfDelay: Infinity });
  errRl.on('line', line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (/^warning:\s+--mode auto is not available/i.test(trimmed)) return;
    stderrTail = (stderrTail ? `${stderrTail}\n${trimmed}` : trimmed).slice(-4000);
    emit('progress', { text: trimmed.slice(0, 400), phase: 'stderr' });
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

  child.once('error', err => finishExit({ error: `无法启动 agy：${err.message}` }));
  child.once('exit', (code, signal) => armExitGrace({ code, signal, forced: true }));
  child.once('close', (code, signal) => finishExit({ code, signal }));

  if (!writeUserTurn(child, initialText, initialResources)) {
    try { child.stdin.end(); } catch {}
    armExitGrace();
  }

  for await (const line of outRl) {
    if (!line.trimStart().startsWith('{')) {
      turnDeltas = (turnDeltas + line + '\n').slice(-24_000);
      continue;
    }
    let frame;
    try { frame = JSON.parse(line); } catch { continue; }

    const convId = frame.conversation_id || frame.step_update?.conversation_id || frame.result?.conversation_id;
    if (typeof convId === 'string' && convId && convId !== lastSessionId) {
      lastSessionId = convId;
      emit('session', { sessionId: convId });
    }

    if (frame.event === 'step_update' && frame.step_update) {
      const u = frame.step_update;
      if (u.step_type === 'tool') {
        const toolName = u.tool_name || u.tool_info?.name || 'tool';
        const done = u.state === 'DONE';
        const toolErr = u.tool_info?.error;
        const failed = Boolean(toolErr);
        const command = summarizeToolCommand(toolName, u.tool_info?.parameters || {});
        const outputText = failed
          ? (typeof toolErr === 'string' ? toolErr : (toolErr?.message || JSON.stringify(toolErr)))
          : (typeof u.tool_info?.output === 'string' ? u.tool_info.output : '');
        emit('tool', {
          itemId: String(u.step_index ?? ''),
          tool: toolName,
          phase: done ? 'completed' : 'started',
          status: failed ? 'failed' : (done ? 'completed' : 'running'),
          command,
          text: String(outputText || '').slice(-2000),
        });
      } else if (u.step_type === 'agent_response' && typeof u.text_delta === 'string' && u.text_delta) {
        turnDeltas = (turnDeltas + u.text_delta).slice(-24_000);
        const nowMs = Date.now();
        if (u.state === 'DONE' || nowMs - lastProgressAt >= 1200) {
          lastProgressAt = nowMs;
          const preview = turnDeltas.replace(/\s+/g, ' ').trim();
          if (preview) emit('progress', { itemId: String(u.step_index ?? ''), text: preview.slice(0, 400) });
        }
      }
      continue;
    }

    if (frame.event === 'result' && frame.result) {
      const r = frame.result;
      turnInFlight = false;
      const status = String(r.status || '').toUpperCase();
      if (typeof r.response === 'string' && r.response.trim()) {
        finalText = r.response.trim().slice(-32_000);
      } else if (turnDeltas.trim()) {
        finalText = turnDeltas.trim().slice(-32_000);
      }
      turnDeltas = '';

      if (status !== 'SUCCESS') {
        resultSucceeded = false;
        error = r.error || (status === 'CANCELED' || status === 'INTERRUPTED' ? null : `agy returned status ${status}`);
        if ((status === 'CANCELED' || status === 'INTERRUPTED') && !pendingInterruptText) stopping = true;
        try { child.stdin.end(); } catch {}
        armExitGrace();
        continue;
      }

      if (!stopping && !pendingInterruptText && queuedMessages.length > 0) {
        const nextItem = queuedMessages.shift();
        const nextText = typeof nextItem === 'string' ? nextItem : nextItem.text;
        const nextRes = typeof nextItem === 'object' ? (nextItem.resources || []) : [];
        emit('progress', { text: '收到追加纠偏，继续执行…' });
        if (!writeUserTurn(child, nextText, nextRes)) {
          resultSucceeded = true;
          try { child.stdin.end(); } catch {}
          armExitGrace();
        }
      } else {
        resultSucceeded = true;
        try { child.stdin.end(); } catch {}
        armExitGrace();
      }
    }
  }

  const outcome = await exitPromise;
  clearTimeout(exitGraceTimer);
  activeChild = null;
  turnInFlight = false;
  return { outcome, lastSessionId, finalText, turnDeltas, error, stderrTail, resultSucceeded };
}

async function run(payload) {
  let currentSessionId = payload.sessionId || null;
  let currentText = payload.text;
  let currentResources = Array.isArray(payload.materialized_resources) ? payload.materialized_resources : [];
  let lastRun = null;

  while (true) {
    lastRun = await runSingleProcess(payload, currentSessionId, currentText, currentResources);
    if (lastRun.lastSessionId) currentSessionId = lastRun.lastSessionId;
    if (!stopping && pendingInterruptText) {
      currentText = typeof pendingInterruptText === 'string' ? pendingInterruptText : pendingInterruptText.text;
      currentResources = typeof pendingInterruptText === 'object' ? (pendingInterruptText.resources || []) : [];
      pendingInterruptText = null;
      emit('progress', { text: '已中断跑偏轮次，正在沿同一会话原地纠偏…' });
      continue;
    }
    break;
  }

  ending = true;
  let error = lastRun.error || lastRun.outcome.error;
  if (!error && !stopping && !lastRun.resultSucceeded && lastRun.outcome.code !== 0) {
    error = lastRun.stderrTail.trim() || `agy exited with ${lastRun.outcome.signal || `code ${lastRun.outcome.code}`}`;
  }
  const result = (lastRun.finalText || lastRun.turnDeltas).trim();
  if (result) emit('result', { text: result, confirmed: !error && !stopping });
  emit('outcome', stopping ? { status: 'stopped' } : error ? { status: 'failed', error: String(error).slice(0, 4000) } : { status: 'completed' });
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
  } else if (msg.summonInput) {
    if (msg.summonInput.type === 'stop') {
      stopping = true;
      pendingInterruptText = null;
      queuedMessages.length = 0;
      try { activeChild?.stdin?.end(); } catch {}
      killChildTree(activeChild);
    } else if (!stopping && !ending && typeof msg.summonInput.text === 'string' && msg.summonInput.text.trim()) {
      const nextItem = {
        text: msg.summonInput.text.trim(),
        resources: Array.isArray(msg.summonInput.materialized_resources) ? msg.summonInput.materialized_resources : [],
      };
      if (msg.summonInput.interrupt === true && turnInFlight && activeChild) {
        pendingInterruptText = nextItem;
        queuedMessages.length = 0;
        emit('progress', { text: '收到硬改道指令，正在中断当前跑偏轮次…' });
        try { activeChild.stdin?.end(); } catch {}
        killChildTree(activeChild);
      } else if (!turnInFlight && activeChild?.stdin?.writable) {
        writeUserTurn(activeChild, nextItem.text, nextItem.resources);
      } else {
        queuedMessages.push(nextItem);
      }
    }
  }
});
