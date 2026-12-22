import { findConfigOption, flattenConfigOptions, createAcpConfigurator } from './acp-options.mjs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { emit, createAgentRequestHandler, createSessionUpdateHandler } from './acp-events.mjs';
import { createAcpTransport, listenForAcpMessages } from './acp-transport.mjs';
import { createPromptBuilder, createPromptLoop, listenForAcpInput } from './acp-turns.mjs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const windows = process.platform === 'win32';

export function extractAcpModelsFromSession(sessionResult) {
  if (!sessionResult || typeof sessionResult !== 'object') return [];
  const configOptions = Array.isArray(sessionResult.configOptions) ? sessionResult.configOptions : [];
  const effortOpt = findConfigOption(
    configOptions,
    opt => String(opt.category || '').toLowerCase() === 'thought_level'
      || /^(?:thought|thinking|reasoning|effort|variant)/i.test(String(opt.category || opt.id || '')),
  );
  const effortValues = flattenConfigOptions(effortOpt)
    .map(item => String(item.value || '').trim().toLowerCase())
    .filter(Boolean);

  const models = [];
  const seen = new Set();
  const pushModel = (id, name, efforts) => {
    const cleanId = String(id || '').trim();
    if (!cleanId || seen.has(cleanId)) return;
    seen.add(cleanId);
    models.push({
      id: cleanId,
      name: String(name || cleanId).trim() || cleanId,
      ...(Array.isArray(efforts) && efforts.length ? { efforts } : {}),
    });
  };

  const modelOpt = findConfigOption(
    configOptions,
    opt => String(opt.category || '').toLowerCase() === 'model' || String(opt.id || '').toLowerCase() === 'model',
  );
  for (const item of flattenConfigOptions(modelOpt)) {
    pushModel(item.value, item.name || item.value, effortValues);
  }

  const avail = sessionResult.models?.availableModels;
  if (Array.isArray(avail)) {
    for (const m of avail) {
      if (typeof m === 'string') pushModel(m, m, effortValues);
      else if (m && typeof m === 'object') pushModel(m.modelId || m.id || m.value, m.name || m.displayName || m.modelId || m.id, effortValues);
    }
  }
  return models;
}

/** Probe an ACP CLI agent for its live model catalog via initialize + session/new. */
export async function probeAcpCapabilities({ command, args = ['acp'], cwd = process.cwd(), env = process.env, timeoutMs = 8_000 } = {}) {
  if (!command) return null;
  const child = spawn(command, Array.isArray(args) ? args.map(String) : ['acp'], {
    cwd,
    env,
    shell: windows && !/\.exe$/i.test(command),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.on('error', () => {});
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  let nextId = 0;
  const cleanup = () => {
    for (const req of pending.values()) { clearTimeout(req.timer); req.reject(new Error('probe closed')); }
    pending.clear();
    try { rl.close(); } catch {}
    try { child.stdin.end(); } catch {}
    try { child.kill(); } catch {}
  };
  const send = msg => {
    if (!child.stdin.writable) throw new Error('ACP stdin closed');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  };
  const rpc = (method, params, ms) => {
    const id = ++nextId;
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => { pending.delete(id); rejectReq(new Error(`${method} timed out`)); }, ms);
      pending.set(id, { resolve: resolveReq, reject: rejectReq, timer });
      try { send({ id, method, params }); } catch (err) { clearTimeout(timer); pending.delete(id); rejectReq(err); }
    });
  };
  rl.on('line', line => {
    if (!line.trimStart().startsWith('{')) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const req = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(req.timer);
      if (msg.error) req.reject(new Error(msg.error.message || 'ACP error'));
      else req.resolve(msg.result);
    }
  });
  const errorPromise = new Promise((_, rejectSpawn) => {
    child.once('error', err => rejectSpawn(err));
    child.once('exit', code => rejectSpawn(new Error(`ACP process exited (${code})`)));
  });
  try {
    const init = await Promise.race([
      rpc('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'summon-bot', title: 'Summon Bot', version: '1.0.0' },
      }, timeoutMs),
      errorPromise,
    ]);
    return init?.agentCapabilities || null;
  } finally {
    cleanup();
  }
}

export async function probeAcpModels({ command, args = ['acp'], cwd = process.cwd(), env = process.env, timeoutMs = 12_000 } = {}) {
  if (!command) return [];
  const child = spawn(command, Array.isArray(args) ? args.map(String) : ['acp'], {
    cwd,
    env,
    shell: windows && !/\.exe$/i.test(command),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.on('error', () => {});
  const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  let nextId = 0;

  const cleanup = () => {
    for (const req of pending.values()) { clearTimeout(req.timer); req.reject(new Error('probe closed')); }
    pending.clear();
    try { rl.close(); } catch {}
    try { child.stdin.end(); } catch {}
    try { child.kill(); } catch {}
  };

  const send = msg => {
    if (!child.stdin.writable) throw new Error('ACP stdin closed');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  };

  const rpc = (method, params, ms) => {
    const id = ++nextId;
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => { pending.delete(id); rejectReq(new Error(`${method} timed out`)); }, ms);
      pending.set(id, { resolve: resolveReq, reject: rejectReq, timer });
      try { send({ id, method, params }); } catch (err) { clearTimeout(timer); pending.delete(id); rejectReq(err); }
    });
  };

  rl.on('line', line => {
    if (!line.trimStart().startsWith('{')) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.method && msg.id !== undefined) {
      try { send({ id: msg.id, error: { code: -32601, message: 'Probe mode does not handle client requests' } }); } catch {}
      return;
    }
    if (msg.id !== undefined && pending.has(msg.id)) {
      const req = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(req.timer);
      if (msg.error) req.reject(new Error(msg.error.message || 'ACP error'));
      else req.resolve(msg.result);
    }
  });

  const errorPromise = new Promise((_, rejectSpawn) => {
    child.once('error', err => rejectSpawn(err));
    child.once('exit', code => rejectSpawn(new Error(`ACP process exited (${code})`)));
  });

  try {
    const half = Math.max(3000, Math.floor(timeoutMs / 2));
    await Promise.race([
      rpc('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'summon-bot', title: 'Summon Bot', version: '1.0.0' },
      }, half),
      errorPromise,
    ]);
    const sess = await Promise.race([
      rpc('session/new', { cwd, mcpServers: [] }, Math.max(4000, timeoutMs - 2500)),
      errorPromise,
    ]);
    return extractAcpModelsFromSession(sess);
  } finally {
    cleanup();
  }
}

function createAcpFinish({ child, output, errRl, requests, prompts, session }) {
  const finish = (status, error) => {
    if (session.ending) return;
    session.ending = true;
    const code = status === 'completed' || status === 'stopped' ? 0 : 1;
    process.exitCode = code;
    for (const req of requests.values()) {
      if (req.timer) clearTimeout(req.timer);
      req.reject(new Error(error || status));
    }
    requests.clear();
    for (const key of prompts.keys()) emit('withdrawn', { id: key });
    prompts.clear();
    emit('outcome', { status, ...(error ? { error: String(error).slice(0, 4000) } : {}) });
    try { stdinRl.close(); } catch {}
    try { child.stdin.end(); } catch {}
    const doneExit = () => {
      try { output.close(); } catch {}
      try { errRl.close(); } catch {}
      process.exit(code);
    };
    child.once('exit', doneExit);
    setTimeout(() => {
      try { child.kill(); } catch {}
      doneExit();
    }, 300).unref();
  };
  return finish;
}

async function startAcpSession({ startPayload, cwd, engineLabel, readOnly, session, rpc, finish, applyModelAndEffort, executePromptLoop }) {
  try {
    const init = await rpc('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'summon-bot', title: 'Summon Bot', version: '1.0.0' },
    }, 60_000);
    session.promptCapabilities = init?.agentCapabilities?.promptCapabilities || {};
    if (session.stopping) return finish('stopped');

    const canLoad = init?.agentCapabilities?.loadSession !== false;
    let sessRes = null;
    if (startPayload.sessionId && canLoad) {
      try {
        sessRes = await rpc('session/load', { sessionId: String(startPayload.sessionId), cwd, mcpServers: [] }, 60_000);
        session.sessionId = sessRes?.sessionId || String(startPayload.sessionId);
      } catch {
        emit('progress', { text: '原 ACP 会话无法续接，正在新建会话继续…' });
      }
    }
    if (!session.sessionId) {
      sessRes = await rpc('session/new', { cwd, mcpServers: [] }, 60_000);
      session.sessionId = sessRes?.sessionId;
    }
    if (!session.sessionId) throw new Error(`${engineLabel} ACP 未返回有效的 sessionId`);
    if (Array.isArray(sessRes?.configOptions)) session.configOptions = sessRes.configOptions;
    if (Array.isArray(sessRes?.models?.availableModels)) session.availableModels = sessRes.models.availableModels;

    emit('session', { sessionId: session.sessionId });
    if (session.stopping) return finish('stopped');

    if (readOnly) {
      const modeOpt = findConfigOption(
        session.configOptions,
        opt => String(opt.category || '').toLowerCase() === 'mode' || String(opt.id || '').toLowerCase() === 'mode',
      );
      if (modeOpt) {
        const planOpt = flattenConfigOptions(modeOpt).find(item => /^plan$/i.test(String(item?.value || item?.name || '')));
        if (planOpt && planOpt.value !== modeOpt.currentValue) {
          try {
            const res = await rpc('session/set_config_option', { sessionId: session.sessionId, configId: modeOpt.id, value: planOpt.value }, 20_000);
            if (Array.isArray(res?.configOptions)) session.configOptions = res.configOptions;
          } catch {}
        }
      }
    }
    await applyModelAndEffort(startPayload.model, startPayload.effort);
    if (session.stopping) return finish('stopped');

    await executePromptLoop(startPayload.text || '', startPayload.materialized_resources || []);
  } catch (err) {
    finish('failed', err.message || session.stderrTail.trim() || `${engineLabel} ACP 启动失败`);
  }
}

async function runAcpBridge(startPayload) {
  const exe = startPayload.executable || startPayload.command;
  if (!exe) {
    emit('outcome', { status: 'failed', error: 'ACP 引擎未配置可执行命令（command）' });
    process.exit(1);
    return;
  }
  const acpArgs = Array.isArray(startPayload.acpArgs) ? startPayload.acpArgs.map(String) : ['acp'];
  const extraArgs = Array.isArray(startPayload.extraArgs) ? startPayload.extraArgs.map(String) : [];
  const spawnArgs = [...acpArgs, ...extraArgs];
  const cwd = startPayload.cwd || process.cwd();
  const engineLabel = startPayload.engineName || startPayload.engineId || exe;
  const approvalPolicy = startPayload.approvalPolicy || 'never';
  const readOnly = startPayload.sandbox === 'read-only' || startPayload.readOnly === true;

  const child = spawn(exe, spawnArgs, {
    cwd,
    env: process.env,
    shell: windows && !/\.exe$/i.test(exe),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdin.on('error', () => {});

  const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const errRl = createInterface({ input: child.stderr, crlfDelay: Infinity });
  const requests = new Map();
  const prompts = new Map();
  const toolCalls = new Map();

  const session = {
    sessionId: null,
    configOptions: [],
    availableModels: [],
    turnInFlight: false,
    turnText: '', lastProgressAt: 0,
    stderrTail: '',
    ending: false, stopping: false,
    pendingRedirect: null, promptCapabilities: {},
  };
  const queuedMessages = [];

  const { send, notify, rpc } = createAcpTransport({ engineLabel, child, errRl, requests, session });

  const finish = createAcpFinish({ child, output, errRl, requests, prompts, session });

  const sendCancel = () => {
    if (session.sessionId && !session.ending) notify('session/cancel', { sessionId: session.sessionId });
  };

  const handleAgentRequest = createAgentRequestHandler({ engineLabel, approvalPolicy, readOnly, prompts, send });

  const handleSessionUpdate = createSessionUpdateHandler(toolCalls, session);

  listenForAcpMessages({ exe, engineLabel, child, output, requests, session, send, finish, handleAgentRequest, handleSessionUpdate });

  const applyModelAndEffort = createAcpConfigurator(session, rpc);

  const buildPromptBlocks = createPromptBuilder(session);

  const executePromptLoop = createPromptLoop({ engineLabel, session, queuedMessages, rpc, finish, buildPromptBlocks });

  listenForAcpInput({ prompts, session, queuedMessages, send, finish, sendCancel });

  return startAcpSession({ startPayload, cwd, engineLabel, readOnly, session, rpc, finish, applyModelAndEffort, executePromptLoop });
}

let stdinRl = null;
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  stdinRl = createInterface({ input: process.stdin });
  let started = false;
  let queue = Promise.resolve();
  stdinRl.on('line', line => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.summonStart && !started) {
      started = true;
      void runAcpBridge(msg.summonStart);
    } else if (msg.summonInput && globalThis.__handleAcpInput) {
      queue = queue.then(() => globalThis.__handleAcpInput(msg.summonInput)).catch(() => {});
    }
  });
}
