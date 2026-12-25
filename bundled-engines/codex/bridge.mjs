import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const windows = process.platform === 'win32';
const emit = (type, fields = {}) => process.stdout.write(JSON.stringify({ summonEvent: { type, ...fields } }) + '\n');

const WS_CONNECT_TIMEOUT_MS = 10_000;
const SILENT_HINT_MS = 4 * 60_000;
const SILENT_ABORT_MS = 12 * 60_000;
const SILENT_CHECK_INTERVAL_MS = 30_000;

function buildUserInput(text, resources = []) {
  const input = [{ type: 'text', text: String(text ?? '') }];
  if (Array.isArray(resources)) {
    for (const item of resources) {
      if (!item || typeof item.host_path !== 'string' || !item.host_path.trim()) continue;
      const kind = String(item.media_kind || '').toLowerCase();
      const mime = String(item.mimeType || '').toLowerCase();
      if (kind === 'image' || mime.startsWith('image/')) {
        input.push({ type: 'localImage', path: item.host_path });
      } else if (kind === 'audio' || mime.startsWith('audio/')) {
        input.push({ type: 'localAudio', path: item.host_path });
      }
    }
  }
  return input;
}

function connectDaemonWebSocket(daemonUrl, daemonToken) {
  return new Promise((resolveWs, rejectWs) => {
    let settled = false;
    let ws;
    try {
      ws = new WebSocket(daemonUrl, {
        headers: { Authorization: `Bearer ${daemonToken}` },
      });
    } catch (err) {
      rejectWs(err);
      return;
    }
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch {}
      rejectWs(new Error('Codex daemon WebSocket connect timed out'));
    }, WS_CONNECT_TIMEOUT_MS);

    ws.addEventListener('open', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveWs(ws);
    }, { once: true });

    ws.addEventListener('error', () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectWs(new Error('Codex daemon WebSocket connect failed'));
    }, { once: true });
  });
}

async function openTransport(startPayload, onMessage, onUnexpectedClose, onError) {
  const daemonUrl = typeof startPayload.daemonUrl === 'string' && startPayload.daemonUrl.trim() ? startPayload.daemonUrl.trim() : '';
  const daemonToken = process.env.SUMMON_CODEX_DAEMON_TOKEN || startPayload.daemonToken || '';
  if (daemonUrl && daemonToken && typeof WebSocket === 'function') {
    try {
      const ws = await connectDaemonWebSocket(daemonUrl, daemonToken);
      let intentionallyClosed = false;
      ws.addEventListener('message', ev => {
        const raw = typeof ev.data === 'string' ? ev.data : String(ev.data ?? '');
        onMessage(raw);
      });
      ws.addEventListener('close', () => {
        if (!intentionallyClosed) onUnexpectedClose('Codex daemon WebSocket closed unexpectedly');
      });
      ws.addEventListener('error', () => {
        if (!intentionallyClosed) onUnexpectedClose('Codex daemon WebSocket error');
      });
      return {
        mode: 'ws',
        send(msg) {
          if (ws.readyState !== WebSocket.OPEN) throw new Error('Codex daemon WebSocket is not open');
          ws.send(JSON.stringify(msg));
        },
        close(doneExit) {
          // Close ONLY our client socket — NEVER kill the shared persistent codex app-server!
          intentionallyClosed = true;
          try { ws.close(1000, 'turn_done'); } catch {}
          setTimeout(doneExit, 30).unref();
        },
      };
    } catch {
      // Seamless fallback to isolated stdio app-server if shared daemon is unavailable/restarting
    }
  }

  const exe = startPayload.executable || 'codex';
  const extraArgs = Array.isArray(startPayload.extraArgs) ? startPayload.extraArgs.map(String) : [];
  const server = spawn(exe, ['app-server', ...extraArgs], {
    cwd: process.cwd(),
    shell: windows && !/\.exe$/i.test(exe),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  server.stderr.pipe(process.stderr, { end: false });
  const output = createInterface({ input: server.stdout });
  output.on('line', line => onMessage(line));
  server.on('error', err => onError(`无法启动 codex：${err.message}`));
  server.once('close', () => onUnexpectedClose('Codex app-server closed unexpectedly'));

  return {
    mode: 'stdio',
    send(msg) {
      if (!server.stdin.writable) throw new Error('Codex app-server stdin is closed');
      server.stdin.write(JSON.stringify(msg) + '\n');
    },
    close(doneExit) {
      try { server.stdin.end(); } catch {}
      const cleanup = () => {
        try { output.close(); } catch {}
        doneExit();
      };
      server.once('exit', cleanup);
      setTimeout(() => {
        try { server.kill(); } catch {}
        cleanup();
      }, 250).unref();
    },
  };
}

function bridgeConfig(startPayload) {
  const serviceTierForTurn = typeof startPayload.serviceTierForTurn === 'string' && startPayload.serviceTierForTurn.trim()
    ? startPayload.serviceTierForTurn.trim()
    : null;
  // Only engage OS-level read-only sandbox when explicitly specified by caller.
  const readOnly = startPayload.sandbox === 'read-only' || startPayload.readOnly === true;
  const extraWritableDirs = Array.isArray(startPayload.extra_dirs)
    ? [...new Set(startPayload.extra_dirs.filter(d => typeof d === 'string' && d.trim()))]
    : [];
  const effectiveSandbox = startPayload.sandbox || 'danger-full-access';
  const workspaceWritePolicy = effectiveSandbox === 'workspace-write'
    ? { type: 'workspaceWrite', writableRoots: [...new Set([process.cwd(), ...extraWritableDirs])] }
    : null;
  return { serviceTierForTurn, readOnly, effectiveSandbox, extraWritableDirs, workspaceWritePolicy };
}

function createBridgeSession(config) {
  const requests = new Map();
  const prompts = new Map();
  const filesByItem = new Map();
  let nextId = 0;
  const state = {
    threadId: null, turnId: null, finalText: null, lastMessage: null,
    ending: false, stopping: false, pendingRedirect: null, threadModel: null, threadEffort: null,
    threadServiceTier: null, reportedServiceTier: null,
    activeServiceTierForTurn: config.serviceTierForTurn,
    lastActivityAt: Date.now(),
    silentHintSent: false,
    silentTimer: null,
    transport: null,
  };

  const markActivity = () => {
    state.lastActivityAt = Date.now();
    state.silentHintSent = false;
  };

  const send = msg => {
    if (!state.transport) throw new Error('Codex transport is not connected');
    state.transport.send(msg);
  };

  const rpc = (method, params, timeoutMs = 20_000) => {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { requests.delete(id); reject(new Error(`${method} timed out`)); }, timeoutMs);
      requests.set(id, { resolve, reject, timer });
      try { send({ id, method, params }); } catch (err) { clearTimeout(timer); requests.delete(id); reject(err); }
    });
  };

  const finish = (status, error) => {
    if (state.ending) return;
    state.ending = true;
    clearInterval(state.silentTimer);
    state.silentTimer = null;
    const code = status === 'completed' || status === 'stopped' ? 0 : 1;
    process.exitCode = code;
    for (const req of requests.values()) { clearTimeout(req.timer); req.reject(new Error(error || status)); }
    requests.clear();
    for (const id of prompts.keys()) emit('withdrawn', { id });
    prompts.clear();
    emit('outcome', {
      status,
      ...(state.threadModel ? { reported_model: state.threadModel } : {}),
      ...(state.threadEffort ? { reported_effort: state.threadEffort } : {}),
      ...(state.activeServiceTierForTurn ? { sent_service_tier: state.activeServiceTierForTurn } : {}),
      ...(state.reportedServiceTier ? { reported_service_tier: state.reportedServiceTier } : {}),
      ...(state.threadServiceTier ? { inherited_service_tier: state.threadServiceTier } : {}),
      ...(error ? { error } : {}),
    });
    try { stdinRl.close(); } catch {}
    const doneExit = () => process.exit(code);
    if (state.transport) state.transport.close(doneExit);
    else doneExit();
  };

  const interrupt = async ({ throwOnError = false } = {}) => {
    if (!state.turnId || state.ending) return;
    try {
      await rpc('turn/interrupt', { threadId: state.threadId, turnId: state.turnId }, 15_000);
    } catch (err) {
      if (throwOnError) throw err;
    }
  };

  return { config, state, requests, prompts, filesByItem, markActivity, send, rpc, finish, interrupt };
}

function startTurn({ state, config, rpc }, text, resources, callId, serviceTierForTurn) {
  const { threadId, threadModel, threadEffort } = state;
  const { workspaceWritePolicy } = config;
  return rpc('turn/start', {
    threadId,
    input: buildUserInput(text, resources),
    ...(callId ? { clientUserMessageId: callId } : {}),
    ...(threadModel ? { model: threadModel } : {}),
    ...(threadEffort ? { effort: threadEffort } : {}),
    ...(serviceTierForTurn ? { serviceTierForTurn } : {}),
    ...(workspaceWritePolicy ? { sandboxPolicy: workspaceWritePolicy } : {}),
  }, 60_000);
}

function recordTurnReceipt(state, receipt) {
  const rcTier = receipt?.turn?.serviceTier || receipt?.turn?.service_tier || receipt?.serviceTier || null;
  if (typeof rcTier === 'string' && rcTier.trim()) state.reportedServiceTier = rcTier.trim().toLowerCase();
  if (receipt?.turn?.id && !state.turnId) {
    state.turnId = receipt.turn.id;
    emit('turn', { sessionId: state.threadId, turnId: state.turnId, ...(state.reportedServiceTier ? { reported_service_tier: state.reportedServiceTier } : {}) });
  }
}

function completeTurn(session, turn) {
  const { state, markActivity, finish } = session;
  if (!state.stopping && state.pendingRedirect && turn.status === 'interrupted') {
    const nextRedirect = state.pendingRedirect;
    state.pendingRedirect = null;
    state.turnId = null;
    state.finalText = null;
    state.lastMessage = null;
    markActivity();
    const redirectTier = nextRedirect.serviceTierForTurn || state.activeServiceTierForTurn;
    state.activeServiceTierForTurn = redirectTier;
    state.reportedServiceTier = null;
    emit('progress', { text: '已中断跑偏轮次，正在沿同一会话原地纠偏…' });
    void startTurn(session, nextRedirect.text, nextRedirect.resources, nextRedirect.id, redirectTier)
      .then(receipt => recordTurnReceipt(state, receipt))
      .catch(err => finish('failed', err.message));
    return;
  }
  const final = state.finalText || state.lastMessage;
  if (final) emit('result', { text: final, confirmed: turn.status === 'completed' });
  const map = { completed: 'completed', interrupted: 'stopped', failed: 'failed' };
  finish(map[turn.status] || 'failed', turn.error?.message);
}

function handleItem({ state, filesByItem }, item, done) {
  if (item?.type === 'fileChange') filesByItem.set(item.id, item.changes?.map(c => c.path) || []);
  if (['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch'].includes(item?.type)) {
    const webSummary = item.type === 'webSearch'
      ? (item.query || item.action?.query || item.action?.url || item.action?.type || 'web_search')
      : '';
    emit('tool', {
      itemId: item.id,
      tool: item.tool || item.type,
      phase: done ? 'completed' : 'started',
      status: item.status || (done ? 'completed' : 'running'),
      command: item.command || webSummary || (item.changes?.map(c => c.path).join(', ') || ''),
      text: (item.aggregatedOutput || '').slice(-2000),
    });
  }
  if (done && item?.type === 'agentMessage' && item.text) {
    state.lastMessage = item.text;
    if (item.phase === 'final_answer') state.finalText = item.text;
    else emit('progress', { itemId: item.id, text: item.text.slice(0, 4000) });
  }
}

function isDeltaNotificationMethod(method) {
  if (typeof method !== 'string' || !method) return false;
  return method.endsWith('/delta') || method.endsWith('_delta') || method.includes('Delta');
}

function isProgressNotificationMethod(method) {
  if (typeof method !== 'string' || !method) return false;
  if (
    method === 'turn/started'
    || method === 'turn/completed'
    || method === 'serverRequest/resolved'
    || method === 'item/started'
    || method === 'item/completed'
  ) {
    return true;
  }
  return isDeltaNotificationMethod(method);
}

function formatUpstreamErrorNotice(method, p) {
  const errObj = p?.error && typeof p.error === 'object' ? p.error : null;
  const msg = String(errObj?.message || p?.message || p?.reason || '').trim();
  const willRetry = p?.willRetry ?? errObj?.willRetry ?? p?.will_retry ?? errObj?.will_retry;
  const retryTag = willRetry === true ? '（上游将重试）' : (willRetry === false ? '（不重试）' : '');
  const label = msg || method;
  return `Codex 上游通知${retryTag}：${label.slice(0, 300)}`;
}

const DELTA_PROGRESS_SYNC_MS = 60_000;

function handleNotification(session, msg) {
  const { state, prompts, markActivity } = session;
  const p = msg.params;
  if (p?.threadId !== state.threadId) return;
  const method = msg.method || '';
  if (method === 'error' || method === 'codex/event/error' || method === 'codex/event/stream_error') {
    // Surface upstream error/retry notices transparently WITHOUT resetting silence timers!
    emit('progress', {
      silent_heartbeat: true,
      text: formatUpstreamErrorNotice(method, p),
    });
    return;
  }
  const hasRealProgress = isProgressNotificationMethod(method);
  if (hasRealProgress) {
    markActivity();
    if (isDeltaNotificationMethod(method)) {
      const nowMs = Date.now();
      if (!state.lastDeltaSyncAt || (nowMs - state.lastDeltaSyncAt) >= DELTA_PROGRESS_SYNC_MS) {
        state.lastDeltaSyncAt = nowMs;
        emit('progress', { text: 'Codex 正在流式生成中…' });
      }
    }
  }
  const turnReportedTier = p?.turn?.serviceTier || p?.turn?.service_tier || p?.serviceTier || p?.service_tier || null;
  if (typeof turnReportedTier === 'string' && turnReportedTier.trim()) {
    state.reportedServiceTier = turnReportedTier.trim().toLowerCase();
  }
  if (method === 'turn/started' && p.turn?.id && !state.turnId) {
    state.turnId = p.turn.id;
    emit('turn', { sessionId: state.threadId, turnId: state.turnId, ...(state.reportedServiceTier ? { reported_service_tier: state.reportedServiceTier } : {}) });
  }
  if (method === 'serverRequest/resolved') {
    const key = String(p.requestId);
    if (prompts.delete(key)) emit('resolved', { id: key });
  }
  if (method === 'item/started' || method === 'item/completed') {
    handleItem(session, p.item, method === 'item/completed');
  }
  if (method === 'turn/completed' && state.turnId && p.turn?.id === state.turnId) {
    completeTurn(session, p.turn);
  }
}

function handleServerRequest(session, { method, params: p, id }) {
  const { state, send, prompts, markActivity, filesByItem, config: { readOnly } } = session;
  if (p?.threadId !== state.threadId || !state.turnId) return send({ id, error: { code: -32602, message: 'Outside active turn' } });
  markActivity();
  const key = String(id);
  if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
    if (readOnly) {
      send({ id, result: { decision: 'decline' } });
      return;
    }
    const isCmd = method === 'item/commandExecution/requestApproval';
    const text = [isCmd ? 'Codex 请求执行命令' : 'Codex 请求修改文件', isCmd ? p.command : (filesByItem.get(p.itemId) || []).join('\n'), p.cwd, p.reason].filter(Boolean).join('\n');
    const choices = [{ id: 'accept', label: '允许' }, { id: 'decline', label: '拒绝' }, { id: 'cancel', label: '取消' }];
    prompts.set(key, { id, answer: decision => ({ decision }) });
    emit('request', { id: key, kind: 'approval', text, choices, plain_text: false });
    return;
  }
  if (method === 'item/tool/requestUserInput') {
    const qs = (Array.isArray(p.questions) ? p.questions : []).filter(q => q?.isSecret !== true);
    if (!qs.length) return send({ id, error: { code: -32602, message: 'No answerable questions' } });
    const simple = qs.length === 1;
    const choices = simple && !qs[0].isOther ? (qs[0].options || []).map(o => ({ id: o.label, label: o.label })) : [];
    const text = qs.map((q, i) => `${simple ? '' : `${i + 1}. `}${q.question}`).join('\n');
    prompts.set(key, {
      id,
      answer: ans => {
        const vals = simple ? [ans] : String(ans).split(/\r?\n/);
        return { answers: Object.fromEntries(qs.map((q, i) => [q.id, { answers: [vals[i] || ''] }])) };
      },
    });
    emit('request', { id: key, kind: 'question', text, choices, plain_text: !choices.length });
    return;
  }
  send({ id, error: { code: -32601, message: 'Unsupported request' } });
}

function handleProtocolMessage(session, line) {
  const { requests, send } = session;
  let msg;
  try { msg = JSON.parse(line); } catch { process.stderr.write(line + '\n'); return; }
  if (msg.method && msg.id !== undefined) {
    try { handleServerRequest(session, msg); } catch (err) { send({ id: msg.id, error: { code: -32602, message: err.message } }); }
    return;
  }
  if (msg.method) return handleNotification(session, msg);
  const req = requests.get(msg.id);
  if (!req) return;
  requests.delete(msg.id);
  clearTimeout(req.timer);
  if (msg.error) req.reject(new Error(msg.error.message || 'Codex app-server error'));
  else req.resolve(msg.result);
}

function monitorSilence({ state, prompts, markActivity, interrupt, finish }) {
  // Silent-hang safety net: 4m transparent progress hint + 12m zero-event abort (does NOT drop healthy KV cache!)
  state.silentTimer = setInterval(() => {
    if (state.ending || state.stopping || !state.turnId) return;
    if (prompts.size > 0) {
      markActivity();
      return;
    }
    const silentMs = Date.now() - state.lastActivityAt;
    if (silentMs >= SILENT_ABORT_MS) {
      state.stopping = true;
      void interrupt().finally(() => {
        finish('failed', 'engine_stream_silent_timeout: Codex 上游连续 12 分钟无任何流式事件或工具活动，已自动中断');
      });
      return;
    }
    if (silentMs >= SILENT_HINT_MS && !state.silentHintSent) {
      state.silentHintSent = true;
      emit('progress', {
        silent_heartbeat: true,
        text: 'Codex 上游响应静默已达 4 分钟，仍在等待流式事件…',
      });
    }
  }, SILENT_CHECK_INTERVAL_MS);
  state.silentTimer.unref?.();
}

async function handleInput(session, msg) {
  const { state, prompts, send, rpc, markActivity, interrupt } = session;
  if (msg.type === 'stop') { state.stopping = true; state.pendingRedirect = null; await interrupt(); return; }
  if (!state.turnId || state.stopping || state.ending) {
    if (msg.id) emit('input_ack', { id: msg.id, ok: false, error: 'Codex 当前没有进行中的轮次，无法接收实时插话' });
    return;
  }
  if (msg.type === 'answer') {
    const pr = prompts.get(msg.requestId);
    if (pr) {
      prompts.delete(msg.requestId);
      markActivity();
      send({ id: pr.id, result: pr.answer(msg.text) });
      emit('resolved', { id: msg.requestId });
    }
    return;
  }
  if (msg.interrupt === true) {
    const nextTier = typeof msg.serviceTierForTurn === 'string' && msg.serviceTierForTurn.trim()
      ? msg.serviceTierForTurn.trim()
      : null;
    state.pendingRedirect = { id: msg.id, text: msg.text, resources: msg.materialized_resources || [], serviceTierForTurn: nextTier };
    markActivity();
    emit('progress', { text: '收到硬改道指令，正在中断当前跑偏轮次…' });
    try {
      await interrupt({ throwOnError: true });
      if (msg.id) emit('input_ack', { id: msg.id, ok: true, mode: 'hard_redirected' });
    } catch (err) {
      state.pendingRedirect = null;
      const errMsg = err?.message || 'Codex turn/interrupt failed';
      emit('progress', { text: `Codex 硬中断失败：${errMsg.slice(0, 240)}` });
      if (msg.id) emit('input_ack', { id: msg.id, ok: false, error: errMsg });
    }
    return;
  }
  try {
    markActivity();
    await rpc('turn/steer', { threadId: state.threadId, expectedTurnId: state.turnId, input: buildUserInput(msg.text, msg.materialized_resources), clientUserMessageId: msg.id });
    if (msg.id) emit('input_ack', { id: msg.id, ok: true, mode: 'delivered' });
  } catch (err) {
    const errMsg = err?.message || 'Codex turn/steer failed';
    emit('progress', { text: `Codex 实时插话失败：${errMsg.slice(0, 240)}` });
    if (msg.id) emit('input_ack', { id: msg.id, ok: false, error: errMsg });
  }
}

async function runBridge(startPayload) {
  const session = createBridgeSession(bridgeConfig(startPayload));
  const { state, config, finish, send, rpc, markActivity, interrupt } = session;
  const { effectiveSandbox, extraWritableDirs, workspaceWritePolicy, serviceTierForTurn } = config;
  state.transport = await openTransport(
    startPayload,
    line => handleProtocolMessage(session, line),
    reason => finish(state.turnId ? 'unknown' : 'failed', reason),
    errMsg => finish('failed', errMsg),
  );

  monitorSilence(session);
  globalThis.__handleInput = msg => handleInput(session, msg);

  try {
    await rpc('initialize', { clientInfo: { name: 'summon-bot', title: 'Summon Bot', version: '1' }, capabilities: { experimentalApi: true } }, 60_000);
    send({ method: 'initialized' });
    if (state.stopping) return finish('stopped');

    const { text, sessionId, model, effort, approvalPolicy = 'never', callId } = startPayload;
    const threadConfig = {
      ...(effort ? { model_reasoning_effort: effort } : {}),
      ...(workspaceWritePolicy ? { 'sandbox_workspace_write.writable_roots': extraWritableDirs } : {}),
    };
    const response = await rpc(sessionId ? 'thread/resume' : 'thread/start', {
      cwd: process.cwd(),
      ...(model ? { model } : {}),
      ...(Object.keys(threadConfig).length ? { config: threadConfig } : {}),
      ...(effectiveSandbox && effectiveSandbox !== 'inherit' ? { sandbox: effectiveSandbox } : {}),
      ...(approvalPolicy && approvalPolicy !== 'inherit' ? { approvalPolicy } : {}),
      ...(sessionId ? { threadId: sessionId, excludeTurns: true } : { ephemeral: false, threadSource: 'automation', allowProviderModelFallback: false }),
    }, 60_000);
    state.threadId = response.thread?.id;
    state.threadModel = response.model || response.thread?.model || null;
    state.threadEffort = response.reasoningEffort || response.thread?.reasoningEffort || null;
    state.threadServiceTier = response.serviceTier || response.thread?.serviceTier || null;
    if (!state.threadId) throw new Error('Codex did not return a thread ID');
    emit('session', {
      sessionId: state.threadId,
      ...(state.threadModel ? { reported_model: state.threadModel } : {}),
      ...(state.threadEffort ? { reported_effort: state.threadEffort } : {}),
      ...(serviceTierForTurn ? { sent_service_tier: serviceTierForTurn } : {}),
      ...(state.threadServiceTier ? { inherited_service_tier: state.threadServiceTier } : {}),
      sandbox: effectiveSandbox,
    });
    if (state.stopping) return finish('stopped');

    markActivity();
    const receipt = await startTurn(session, text, startPayload.materialized_resources, callId, serviceTierForTurn);
    recordTurnReceipt(state, receipt);
    if (state.stopping) await interrupt();
  } catch (err) {
    finish('failed', err.message);
  }
}

const stdinRl = createInterface({ input: process.stdin });
let started = false;
let queue = Promise.resolve();
stdinRl.on('line', line => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.summonStart && !started) {
    started = true;
    void runBridge(msg.summonStart);
  } else if (msg.summonInput && globalThis.__handleInput) {
    queue = queue.then(() => globalThis.__handleInput(msg.summonInput)).catch(() => {});
  }
});
