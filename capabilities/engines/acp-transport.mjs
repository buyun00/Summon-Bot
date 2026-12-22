import { emit } from './acp-events.mjs';

export function createAcpTransport({ engineLabel, child, errRl, requests, session }) {
  let nextId = 0;
  errRl.on('line', line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    session.stderrTail = (session.stderrTail ? `${session.stderrTail}\n${trimmed}` : trimmed).slice(-4000);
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
  return { send, notify, rpc };
}

export function listenForAcpMessages({ exe, engineLabel, child, output, requests, session, send, finish, handleAgentRequest, handleSessionUpdate }) {
  output.on('line', line => {
    if (!line.trimStart().startsWith('{')) {
      if (line.trim()) {
        session.stderrTail = (session.stderrTail ? `${session.stderrTail}\n${line.trim()}` : line.trim()).slice(-4000);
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
    if (session.ending) return;
    if (session.stopping) return finish('stopped');
    const tail = session.stderrTail.trim();
    finish(session.turnInFlight ? 'unknown' : 'failed', tail || `${engineLabel} ACP 进程意外退出（${sig || `code ${code}`}）`);
  });
}
