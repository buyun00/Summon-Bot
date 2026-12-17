import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const windows = process.platform === 'win32';
const emit = (type, fields = {}) => process.stdout.write(JSON.stringify({ summonEvent: { type, ...fields } }) + '\n');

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

async function runBridge(startPayload) {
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
  const requests = new Map();
  const prompts = new Map();
  const filesByItem = new Map();
  let nextId = 0, threadId = null, turnId = null, finalText = null, lastMessage = null;
  let ending = false, stopping = false, pendingRedirect = null, threadModel = null, threadEffort = null;
  const readOnly = startPayload.sandbox === 'read-only' || startPayload.readOnly === true;
  const extraWritableDirs = Array.isArray(startPayload.extra_dirs)
    ? [...new Set(startPayload.extra_dirs.filter(d => typeof d === 'string' && d.trim()))]
    : [];
  const effectiveSandbox = (startPayload.sandbox || 'danger-full-access') === 'workspace-write'
    ? 'workspace-write'
    : (startPayload.sandbox || 'danger-full-access');
  const workspaceWritePolicy = effectiveSandbox === 'workspace-write' && extraWritableDirs.length
    ? { type: 'workspaceWrite', writableRoots: [...new Set([process.cwd(), ...extraWritableDirs])] }
    : null;

  const send = msg => {
    if (!server.stdin.writable) throw new Error('Codex app-server stdin is closed');
    server.stdin.write(JSON.stringify(msg) + '\n');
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
    if (ending) return;
    ending = true;
    const code = status === 'completed' || status === 'stopped' ? 0 : 1;
    process.exitCode = code;
    for (const req of requests.values()) { clearTimeout(req.timer); req.reject(new Error(error || status)); }
    requests.clear();
    for (const id of prompts.keys()) emit('withdrawn', { id });
    prompts.clear();
    emit('outcome', {
      status,
      ...(threadModel ? { reported_model: threadModel } : {}),
      ...(threadEffort ? { reported_effort: threadEffort } : {}),
      ...(error ? { error } : {}),
    });
    try { stdinRl.close(); } catch {}
    try { server.stdin.end(); } catch {}
    const doneExit = () => {
      try { output.close(); } catch {}
      process.exit(code);
    };
    server.once('exit', doneExit);
    setTimeout(() => {
      try { server.kill(); } catch {}
      doneExit();
    }, 250).unref();
  };

  const interrupt = async ({ throwOnError = false } = {}) => {
    if (!turnId || ending) return;
    try {
      await rpc('turn/interrupt', { threadId, turnId });
    } catch (err) {
      if (throwOnError) throw err;
    }
  };

  function handleServerRequest({ method, params: p, id }) {
    if (p?.threadId !== threadId || !turnId) return send({ id, error: { code: -32602, message: 'Outside active turn' } });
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

  output.on('line', line => {
    let msg;
    try { msg = JSON.parse(line); } catch { process.stderr.write(line + '\n'); return; }
    if (msg.method && msg.id !== undefined) {
      try { handleServerRequest(msg); } catch (err) { send({ id: msg.id, error: { code: -32602, message: err.message } }); }
      return;
    }
    if (msg.method) {
      const p = msg.params;
      if (p?.threadId !== threadId) return;
      if (msg.method === 'turn/started' && p.turn?.id && !turnId) {
        turnId = p.turn.id;
        emit('turn', { sessionId: threadId, turnId });
      }
      if (msg.method === 'serverRequest/resolved') {
        const key = String(p.requestId);
        if (prompts.delete(key)) emit('resolved', { id: key });
      }
      if (msg.method === 'item/started' || msg.method === 'item/completed') {
        const item = p.item;
        const done = msg.method === 'item/completed';
        if (item?.type === 'fileChange') filesByItem.set(item.id, item.changes?.map(c => c.path) || []);
        if (['commandExecution', 'fileChange', 'mcpToolCall'].includes(item?.type)) {
          emit('tool', {
            itemId: item.id,
            tool: item.tool || item.type,
            phase: done ? 'completed' : 'started',
            status: item.status || (done ? 'completed' : 'running'),
            command: item.command || (item.changes?.map(c => c.path).join(', ') || ''),
            text: (item.aggregatedOutput || '').slice(-2000),
          });
        }
        if (done && item?.type === 'agentMessage' && item.text) {
          lastMessage = item.text;
          if (item.phase === 'final_answer') finalText = item.text;
          else emit('progress', { itemId: item.id, text: item.text.slice(0, 4000) });
        }
      }
      if (msg.method === 'turn/completed' && turnId && p.turn?.id === turnId) {
        if (!stopping && pendingRedirect && p.turn?.status === 'interrupted') {
          const nextRedirect = pendingRedirect;
          pendingRedirect = null;
          turnId = null;
          finalText = null;
          lastMessage = null;
          emit('progress', { text: '已中断跑偏轮次，正在沿同一会话原地纠偏…' });
          void rpc('turn/start', {
            threadId,
            input: buildUserInput(nextRedirect.text, nextRedirect.resources),
            ...(nextRedirect.id ? { clientUserMessageId: nextRedirect.id } : {}),
            ...(threadModel ? { model: threadModel } : {}),
            ...(threadEffort ? { effort: threadEffort } : {}),
            ...(workspaceWritePolicy ? { sandboxPolicy: workspaceWritePolicy } : {}),
          }, 60_000).then(receipt => {
            if (receipt?.turn?.id && !turnId) {
              turnId = receipt.turn.id;
              emit('turn', { sessionId: threadId, turnId });
            }
          }).catch(err => finish('failed', err.message));
          return;
        }
        const final = finalText || lastMessage;
        if (final) emit('result', { text: final, confirmed: p.turn.status === 'completed' });
        const map = { completed: 'completed', interrupted: 'stopped', failed: 'failed' };
        finish(map[p.turn.status] || 'failed', p.turn.error?.message);
      }
      return;
    }
    const req = requests.get(msg.id);
    if (!req) return;
    requests.delete(msg.id);
    clearTimeout(req.timer);
    if (msg.error) req.reject(new Error(msg.error.message || 'Codex app-server error'));
    else req.resolve(msg.result);
  });

  server.on('error', err => finish('failed', `无法启动 codex：${err.message}`));
  server.once('close', () => finish(turnId ? 'unknown' : 'failed', 'Codex app-server closed unexpectedly'));

  globalThis.__handleInput = async msg => {
    if (msg.type === 'stop') { stopping = true; pendingRedirect = null; await interrupt(); return; }
    if (!turnId || stopping || ending) {
      if (msg.id) emit('input_ack', { id: msg.id, ok: false, error: 'Codex 当前没有进行中的轮次，无法接收实时插话' });
      return;
    }
    if (msg.type === 'answer') {
      const pr = prompts.get(msg.requestId);
      if (pr) {
        prompts.delete(msg.requestId);
        send({ id: pr.id, result: pr.answer(msg.text) });
        emit('resolved', { id: msg.requestId });
      }
      return;
    }
    if (msg.interrupt === true) {
      pendingRedirect = { id: msg.id, text: msg.text, resources: msg.materialized_resources || [] };
      emit('progress', { text: '收到硬改道指令，正在中断当前跑偏轮次…' });
      try {
        await interrupt({ throwOnError: true });
        if (msg.id) emit('input_ack', { id: msg.id, ok: true, mode: 'hard_redirected' });
      } catch (err) {
        pendingRedirect = null;
        const errMsg = err?.message || 'Codex turn/interrupt failed';
        emit('progress', { text: `Codex 硬中断失败：${errMsg.slice(0, 240)}` });
        if (msg.id) emit('input_ack', { id: msg.id, ok: false, error: errMsg });
      }
      return;
    }
    try {
      await rpc('turn/steer', { threadId, expectedTurnId: turnId, input: buildUserInput(msg.text, msg.materialized_resources), clientUserMessageId: msg.id });
      if (msg.id) emit('input_ack', { id: msg.id, ok: true, mode: 'delivered' });
    } catch (err) {
      const errMsg = err?.message || 'Codex turn/steer failed';
      emit('progress', { text: `Codex 实时插话失败：${errMsg.slice(0, 240)}` });
      if (msg.id) emit('input_ack', { id: msg.id, ok: false, error: errMsg });
    }
  };

  try {
    await rpc('initialize', { clientInfo: { name: 'summon-bot', title: 'Summon Bot', version: '1' }, capabilities: { experimentalApi: true } }, 60_000);
    send({ method: 'initialized' });
    if (stopping) return finish('stopped');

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
    threadId = response.thread?.id;
    threadModel = response.model || response.thread?.model || null;
    threadEffort = response.reasoningEffort || response.thread?.reasoningEffort || null;
    if (!threadId) throw new Error('Codex did not return a thread ID');
    emit('session', {
      sessionId: threadId,
      ...(threadModel ? { reported_model: threadModel } : {}),
      ...(threadEffort ? { reported_effort: threadEffort } : {}),
      sandbox: effectiveSandbox,
    });
    if (stopping) return finish('stopped');

    const receipt = await rpc('turn/start', {
      threadId,
      input: buildUserInput(text, startPayload.materialized_resources),
      ...(callId ? { clientUserMessageId: callId } : {}),
      ...(threadModel ? { model: threadModel } : {}),
      ...(threadEffort ? { effort: threadEffort } : {}),
      ...(workspaceWritePolicy ? { sandboxPolicy: workspaceWritePolicy } : {}),
    }, 60_000);
    if (receipt?.turn?.id && !turnId) {
      turnId = receipt.turn.id;
      emit('turn', { sessionId: threadId, turnId });
    }
    if (stopping) await interrupt();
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
