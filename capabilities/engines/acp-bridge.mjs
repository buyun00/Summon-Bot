import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareImageForModel } from '../shared/media-image.mjs';

const windows = process.platform === 'win32';
const emit = (type, fields = {}) => process.stdout.write(JSON.stringify({ summonEvent: { type, ...fields } }) + '\n');

function flattenConfigOptions(opt) {
  if (!opt || !Array.isArray(opt.options)) return [];
  const out = [];
  for (const item of opt.options) {
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.options)) {
      for (const sub of item.options) {
        if (sub && typeof sub.value === 'string') out.push(sub);
      }
    } else if (typeof item.value === 'string') {
      out.push(item);
    }
  }
  return out;
}

function findConfigOption(configOptions, matcher) {
  if (!Array.isArray(configOptions)) return null;
  return configOptions.find(opt => opt && typeof opt === 'object' && matcher(opt)) || null;
}

function matchModelValue(candidates, wanted) {
  const target = String(wanted || '').trim();
  if (!target) return null;
  const lower = target.toLowerCase();
  const bare = target.includes('/') ? target.slice(target.indexOf('/') + 1).toLowerCase() : lower;
  for (const raw of candidates) {
    const val = typeof raw === 'string' ? raw : (raw?.value ?? raw?.modelId ?? raw?.id ?? '');
    if (!val) continue;
    if (val.toLowerCase() === lower) return val;
  }
  for (const raw of candidates) {
    const val = typeof raw === 'string' ? raw : (raw?.value ?? raw?.modelId ?? raw?.id ?? '');
    if (!val) continue;
    const vl = val.toLowerCase();
    if (vl.endsWith(`/${lower}`) || vl.endsWith(`/${bare}`) || vl === bare) return val;
  }
  return null;
}

function matchEffortValue(candidates, wanted) {
  const target = String(wanted || '').trim().toLowerCase();
  if (!target) return null;
  for (const raw of candidates) {
    const val = typeof raw === 'string' ? raw : (raw?.value ?? '');
    if (val && val.toLowerCase() === target) return val;
  }
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wordBoundary = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i');
  for (const raw of candidates) {
    const val = typeof raw === 'string' ? raw : (raw?.value ?? '');
    const name = typeof raw === 'object' ? String(raw?.name || '') : '';
    if (val && (wordBoundary.test(val) || (name && wordBoundary.test(name)))) return val;
  }
  return null;
}

function extractTextContent(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(extractTextContent).filter(Boolean).join('');
  if (typeof value === 'object') {
    if (typeof value.text === 'string') return value.text;
    if (value.content) return extractTextContent(value.content);
  }
  return '';
}

function summarizeAcpTool(call) {
  const input = call?.rawInput && typeof call.rawInput === 'object' ? call.rawInput : {};
  const direct = input.command ?? input.cmd ?? input.file_path ?? input.filePath ?? input.path ?? input.target ?? input.pattern ?? input.query ?? input.url;
  if (typeof direct === 'string' && direct.trim()) return direct.trim().slice(0, 400);
  if (Array.isArray(call?.locations) && call.locations[0]?.path) {
    return String(call.locations[0].path).slice(0, 400);
  }
  if (typeof call?.title === 'string' && call.title.trim()) return call.title.trim().slice(0, 400);
  return String(call?.kind || 'tool');
}

function summarizeAcpToolOutput(call) {
  if (typeof call?.rawOutput === 'string') return call.rawOutput.slice(-2000);
  if (call?.rawOutput && typeof call.rawOutput === 'object') {
    const text = call.rawOutput.output ?? call.rawOutput.stdout ?? call.rawOutput.stderr ?? call.rawOutput.error ?? call.rawOutput.message;
    if (typeof text === 'string' && text.trim()) return text.slice(-2000);
    try { return JSON.stringify(call.rawOutput).slice(-2000); } catch {}
  }
  const contentText = extractTextContent(call?.content);
  return contentText ? contentText.slice(-2000) : '';
}

function normalizeAcpToolStatus(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'completed' || s === 'done' || s === 'succeeded') return { phase: 'completed', status: 'completed' };
  if (s === 'failed' || s === 'error' || s === 'cancelled' || s === 'canceled') return { phase: 'completed', status: 'failed' };
  return { phase: 'started', status: 'running' };
}

function pickAutoAllowOption(options) {
  if (!Array.isArray(options) || !options.length) return null;
  const byKind = kind => options.find(opt => opt && typeof opt.optionId === 'string' && String(opt.kind || '').toLowerCase() === kind);
  return byKind('allow_always')
    || byKind('allow_once')
    || options.find(opt => opt && typeof opt.optionId === 'string' && /^allow/i.test(String(opt.kind || opt.optionId || '')))
    || options.find(opt => opt && typeof opt.optionId === 'string' && !/reject|deny|cancel/i.test(String(opt.kind || opt.optionId || '')))
    || options.find(opt => opt && typeof opt.optionId === 'string')
    || null;
}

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
  let nextId = 0;
  let sessionId = null;
  let configOptions = [];
  let availableModels = [];
  let turnInFlight = false;
  let turnText = '';
  let lastProgressAt = 0;
  let stderrTail = '';
  let ending = false;
  let stopping = false;
  let pendingRedirect = null;
  const queuedMessages = [];

  errRl.on('line', line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    stderrTail = (stderrTail ? `${stderrTail}\n${trimmed}` : trimmed).slice(-4000);
    if (!/^(?:debug|trace|info)\b/i.test(trimmed)) {
      emit('progress', { text: trimmed.slice(0, 400), phase: 'stderr' });
    }
  });

  const send = msg => {
    if (!child.stdin.writable) throw new Error(`${engineLabel} ACP stdin is closed`);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
  };

  const notify = (method, params) => {
    try { send({ method, params }); } catch {}
  };

  const rpc = (method, params, timeoutMs = 60_000) => {
    const id = ++nextId;
    return new Promise((resolveReq, rejectReq) => {
      let timer = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => { requests.delete(id); rejectReq(new Error(`ACP ${method} timed out`)); }, timeoutMs);
      }
      requests.set(id, { resolve: resolveReq, reject: rejectReq, timer });
      try {
        send({ id, method, params });
      } catch (err) {
        if (timer) clearTimeout(timer);
        requests.delete(id);
        rejectReq(err);
      }
    });
  };

  const finish = (status, error) => {
    if (ending) return;
    ending = true;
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

  const sendCancel = () => {
    if (sessionId && !ending) notify('session/cancel', { sessionId });
  };

  function isReadOnlyAcpTool(toolCall) {
    const kind = String(toolCall?.kind || '').toLowerCase();
    const title = String(toolCall?.title || '').toLowerCase();
    if (/edit|write|delete|remove|patch|create|rename|move|execute|bash|shell|terminal|run/i.test(kind)) return false;
    if (/edit|write|delete|remove|patch|create|modify|shell|bash|terminal|exec/i.test(title)) return false;
    return /read|search|find|grep|glob|list|view|fetch|web|think|inspect|stat/i.test(`${kind} ${title}`);
  }

  function handleAgentRequest(msg) {
    const { id, method, params: p = {} } = msg;
    if (method === 'session/request_permission') {
      const options = Array.isArray(p.options) ? p.options : [];
      if (readOnly) {
        const allow = isReadOnlyAcpTool(p.toolCall) ? pickAutoAllowOption(options) : null;
        send({
          id,
          result: allow
            ? { outcome: { outcome: 'selected', optionId: allow.optionId } }
            : { outcome: { outcome: 'cancelled' } },
        });
        return;
      }
      if (approvalPolicy !== 'ask') {
        const chosen = pickAutoAllowOption(options);
        send({
          id,
          result: chosen
            ? { outcome: { outcome: 'selected', optionId: chosen.optionId } }
            : { outcome: { outcome: 'cancelled' } },
        });
        return;
      }
      const key = String(id);
      const title = p.toolCall?.title || p.toolCall?.kind || '操作';
      const detail = summarizeAcpTool(p.toolCall);
      const text = [`${engineLabel} 请求权限：${title}`, detail !== title ? detail : ''].filter(Boolean).join('\n');
      const choices = options
        .filter(opt => opt && typeof opt.optionId === 'string')
        .map(opt => ({ id: opt.optionId, label: opt.name || opt.kind || opt.optionId }));
      prompts.set(key, {
        id,
        answer: ans => {
          const matched = options.find(opt => opt.optionId === ans || opt.kind === ans || opt.name === ans);
          return matched
            ? { outcome: { outcome: 'selected', optionId: matched.optionId } }
            : { outcome: { outcome: 'cancelled' } };
        },
      });
      emit('request', { id: key, kind: 'approval', text, choices, plain_text: !choices.length });
      return;
    }
    send({ id, error: { code: -32601, message: `Unsupported client method: ${method}` } });
  }

  function handleSessionUpdate(params) {
    if (params?.sessionId && sessionId && params.sessionId !== sessionId) return;
    const u = params?.update && typeof params.update === 'object' ? params.update : params;
    if (!u || typeof u !== 'object') return;
    const kind = u.sessionUpdate || u.type;

    if (kind === 'agent_message_chunk') {
      const chunk = extractTextContent(u.content ?? u.text);
      if (!chunk) return;
      turnText = (turnText + chunk).slice(-32_000);
      const nowMs = Date.now();
      if (nowMs - lastProgressAt >= 1200) {
        lastProgressAt = nowMs;
        const preview = turnText.replace(/\s+/g, ' ').trim();
        if (preview) emit('progress', { text: preview.slice(0, 400) });
      }
      return;
    }

    if (kind === 'agent_thought_chunk') {
      if (!turnText) {
        const nowMs = Date.now();
        if (nowMs - lastProgressAt >= 2000) {
          const thought = extractTextContent(u.content ?? u.text).replace(/\s+/g, ' ').trim();
          if (thought) {
            lastProgressAt = nowMs;
            emit('progress', { text: `思考中：${thought.slice(0, 120)}` });
          }
        }
      }
      return;
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const callId = String(u.toolCallId || u.id || '');
      const prev = callId ? (toolCalls.get(callId) || {}) : {};
      const merged = {
        ...prev,
        ...u,
        rawInput: u.rawInput ?? prev.rawInput,
        locations: u.locations ?? prev.locations,
        title: u.title || prev.title,
        kind: u.kind || prev.kind,
      };
      if (callId) toolCalls.set(callId, merged);
      const { phase, status } = normalizeAcpToolStatus(u.status || (kind === 'tool_call' ? 'pending' : prev.status));
      const toolName = String(merged.kind || merged.title || 'tool');
      const command = summarizeAcpTool(merged);
      const text = summarizeAcpToolOutput(merged);
      emit('tool', {
        itemId: callId || undefined,
        tool: toolName,
        phase,
        status,
        command,
        text,
      });
      return;
    }

    if (kind === 'plan' && Array.isArray(u.entries)) {
      const active = u.entries.find(e => e?.status === 'in_progress') || u.entries.find(e => e?.status === 'pending');
      if (active?.content) emit('progress', { text: `计划：${String(active.content).slice(0, 200)}` });
      return;
    }

    if ((kind === 'config_option_update' || kind === 'config_options_update') && Array.isArray(u.configOptions)) {
      configOptions = u.configOptions;
    }
  }

  output.on('line', line => {
    if (!line.trimStart().startsWith('{')) {
      if (line.trim()) {
        stderrTail = (stderrTail ? `${stderrTail}\n${line.trim()}` : line.trim()).slice(-4000);
      }
      return;
    }
    let msg;
    try { msg = JSON.parse(line); } catch { return; }

    if (msg.method && msg.id !== undefined) {
      try { handleAgentRequest(msg); }
      catch (err) {
        try { send({ id: msg.id, error: { code: -32603, message: err.message } }); } catch {}
      }
      return;
    }

    if (msg.method) {
      if (msg.method === 'session/update') handleSessionUpdate(msg.params);
      return;
    }

    if (msg.id !== undefined) {
      const req = requests.get(msg.id);
      if (!req) return;
      requests.delete(msg.id);
      if (req.timer) clearTimeout(req.timer);
      if (msg.error) {
        const detail = msg.error.data ? ` (${typeof msg.error.data === 'string' ? msg.error.data : JSON.stringify(msg.error.data).slice(0, 240)})` : '';
        req.reject(Object.assign(new Error(`${msg.error.message || 'ACP error'}${detail}`), { rpcCode: msg.error.code }));
      } else {
        req.resolve(msg.result);
      }
    }
  });

  child.on('error', err => finish('failed', `无法启动 ${engineLabel}（${exe}）：${err.message}`));
  child.once('close', (code, sig) => {
    if (ending) return;
    if (stopping) return finish('stopped');
    const tail = stderrTail.trim();
    finish(turnInFlight ? 'unknown' : 'failed', tail || `${engineLabel} ACP 进程意外退出（${sig || `code ${code}`}）`);
  });

  async function applyModelAndEffort(requestedModel, requestedEffort) {
    if (requestedModel) {
      const modelOpt = findConfigOption(
        configOptions,
        opt => String(opt.category || '').toLowerCase() === 'model' || String(opt.id || '').toLowerCase() === 'model',
      );
      if (modelOpt) {
        const candidates = flattenConfigOptions(modelOpt);
        const target = matchModelValue(candidates, requestedModel) || requestedModel;
        if (target !== modelOpt.currentValue) {
          try {
            const res = await rpc('session/set_config_option', { sessionId, configId: modelOpt.id, value: target }, 20_000);
            if (Array.isArray(res?.configOptions)) configOptions = res.configOptions;
          } catch (err) {
            emit('progress', { text: `模型切换已跳过（沿用默认模型）：${err.message.slice(0, 140)}` });
          }
        }
      } else {
        const target = matchModelValue(availableModels, requestedModel) || requestedModel;
        try {
          await rpc('session/set_model', { sessionId, modelId: target }, 20_000);
        } catch (err) {
          if (err?.rpcCode !== -32601) {
            emit('progress', { text: `模型切换已跳过（沿用默认模型）：${err.message.slice(0, 140)}` });
          }
        }
      }
    }

    if (requestedEffort) {
      const effortOpt = findConfigOption(
        configOptions,
        opt => String(opt.category || '').toLowerCase() === 'thought_level'
          || /^(?:thought|thinking|reasoning|effort|variant)/i.test(String(opt.category || opt.id || '')),
      );
      if (!effortOpt) {
        emit('progress', { text: `思考深度 ${requestedEffort} 未确认生效（当前 ACP 引擎未暴露可配项，沿用默认）` });
      } else {
        const target = matchEffortValue(flattenConfigOptions(effortOpt), requestedEffort);
        if (!target) {
          emit('progress', { text: `思考深度 ${requestedEffort} 未匹配到 ACP 合法选项（沿用当前值 ${effortOpt.currentValue || '默认'}）` });
        } else if (target !== effortOpt.currentValue) {
          try {
            const res = await rpc('session/set_config_option', { sessionId, configId: effortOpt.id, value: target }, 20_000);
            if (Array.isArray(res?.configOptions)) configOptions = res.configOptions;
          } catch (err) {
            emit('progress', { text: `思考深度切换未确认生效（沿用默认）：${String(err?.message || err).slice(0, 140)}` });
          }
        }
      }
    }
  }

  let promptCapabilities = {};

  async function buildPromptBlocks(text, resources = []) {
    const blocks = [{ type: 'text', text: String(text || '') }];
    if (promptCapabilities?.image === true && Array.isArray(resources) && resources.length) {
      for (const item of resources) {
        if (!item || typeof item.host_path !== 'string' || !item.host_path.trim()) continue;
        const kind = String(item.media_kind || '').toLowerCase();
        const mime = String(item.mimeType || '').toLowerCase();
        if (kind !== 'image' && !mime.startsWith('image/')) continue;
        try {
          const bytes = await readFile(item.host_path);
          const prepared = await prepareImageForModel(bytes, {
            maxWidth: 2000,
            maxHeight: 2000,
            maxBytes: 4_500_000,
          });
          blocks.push({ type: 'image', mimeType: prepared.mimeType, data: prepared.data });
        } catch {}
      }
    }
    return blocks;
  }

  async function executePromptLoop(initialText, initialResources = []) {
    let nextText = pendingRedirect?.text ?? String(initialText || '');
    let nextResources = pendingRedirect ? (pendingRedirect.resources || []) : (Array.isArray(initialResources) ? initialResources : []);
    pendingRedirect = null;
    while (!ending && !stopping) {
      turnInFlight = true;
      turnText = '';
      lastProgressAt = 0;
      let promptResult = null;
      let promptError = null;
      try {
        const promptBlocks = await buildPromptBlocks(nextText, nextResources);
        promptResult = await rpc('session/prompt', {
          sessionId,
          prompt: promptBlocks,
        }, 0);
      } catch (err) {
        promptError = err;
      } finally {
        turnInFlight = false;
      }

      if (ending) return;

      if (!stopping && pendingRedirect) {
        const redirect = pendingRedirect;
        pendingRedirect = null;
        emit('progress', { text: '已中断跑偏轮次，正在沿同一会话原地纠偏…' });
        nextText = redirect.text;
        nextResources = redirect.resources || [];
        continue;
      }

      if (!stopping && !promptError && queuedMessages.length) {
        const followUp = queuedMessages.shift();
        emit('progress', { text: '收到补充指令，继续在同一会话推进…' });
        nextText = followUp.text;
        nextResources = followUp.resources || [];
        continue;
      }

      const stopReason = String(promptResult?.stopReason || '').toLowerCase();
      const finalText = (turnText || extractTextContent(promptResult?.output ?? promptResult?.text ?? '')).trim();
      if (finalText) {
        emit('result', { text: finalText, confirmed: !promptError && !stopping && stopReason !== 'cancelled' });
      }
      if (stopping || stopReason === 'cancelled') {
        finish('stopped');
        return;
      }
      if (promptError) {
        finish('failed', promptError.message || stderrTail.trim() || `${engineLabel} 执行失败`);
        return;
      }
      finish('completed');
      return;
    }
    if (!ending) finish('stopped');
  }

  globalThis.__handleAcpInput = async msg => {
    if (msg.type === 'stop') {
      stopping = true;
      pendingRedirect = null;
      queuedMessages.length = 0;
      sendCancel();
      setTimeout(() => { if (!ending) finish('stopped'); }, 1500).unref();
      return;
    }
    if (msg.type === 'answer') {
      const pr = prompts.get(msg.requestId);
      if (pr) {
        prompts.delete(msg.requestId);
        try { send({ id: pr.id, result: pr.answer(msg.text) }); } catch {}
        emit('resolved', { id: msg.requestId });
      }
      return;
    }
    if (msg.type === 'message' && typeof msg.text === 'string' && msg.text.trim()) {
      const resources = Array.isArray(msg.materialized_resources) ? msg.materialized_resources : [];
      if (msg.interrupt === true) {
        pendingRedirect = { id: msg.id, text: msg.text.trim(), resources };
        emit('progress', { text: '收到硬改道指令，正在中断当前跑偏轮次…' });
        if (turnInFlight) sendCancel();
      } else {
        queuedMessages.push({ id: msg.id, text: msg.text.trim(), resources });
        emit('progress', { text: '已排队补充指令，当前轮结束后自动续跑…' });
      }
    }
  };

  try {
    const init = await rpc('initialize', {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'summon-bot', title: 'Summon Bot', version: '1.0.0' },
    }, 60_000);
    promptCapabilities = init?.agentCapabilities?.promptCapabilities || {};
    if (stopping) return finish('stopped');

    const canLoad = init?.agentCapabilities?.loadSession !== false;
    let sessRes = null;
    if (startPayload.sessionId && canLoad) {
      try {
        sessRes = await rpc('session/load', { sessionId: String(startPayload.sessionId), cwd, mcpServers: [] }, 60_000);
        sessionId = sessRes?.sessionId || String(startPayload.sessionId);
      } catch {
        emit('progress', { text: '原 ACP 会话无法续接，正在新建会话继续…' });
      }
    }
    if (!sessionId) {
      sessRes = await rpc('session/new', { cwd, mcpServers: [] }, 60_000);
      sessionId = sessRes?.sessionId;
    }
    if (!sessionId) throw new Error(`${engineLabel} ACP 未返回有效的 sessionId`);
    if (Array.isArray(sessRes?.configOptions)) configOptions = sessRes.configOptions;
    if (Array.isArray(sessRes?.models?.availableModels)) availableModels = sessRes.models.availableModels;

    emit('session', { sessionId });
    if (stopping) return finish('stopped');

    if (readOnly) {
      const modeOpt = findConfigOption(
        configOptions,
        opt => String(opt.category || '').toLowerCase() === 'mode' || String(opt.id || '').toLowerCase() === 'mode',
      );
      if (modeOpt) {
        const planOpt = flattenConfigOptions(modeOpt).find(item => /^plan$/i.test(String(item?.value || item?.name || '')));
        if (planOpt && planOpt.value !== modeOpt.currentValue) {
          try {
            const res = await rpc('session/set_config_option', { sessionId, configId: modeOpt.id, value: planOpt.value }, 20_000);
            if (Array.isArray(res?.configOptions)) configOptions = res.configOptions;
          } catch {}
        }
      }
    }
    await applyModelAndEffort(startPayload.model, startPayload.effort);
    if (stopping) return finish('stopped');

    await executePromptLoop(startPayload.text || '', startPayload.materialized_resources || []);
  } catch (err) {
    finish('failed', err.message || stderrTail.trim() || `${engineLabel} ACP 启动失败`);
  }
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
