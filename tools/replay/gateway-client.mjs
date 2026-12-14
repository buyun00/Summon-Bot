import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { ReplayError, requireThat } from './scenarios.mjs';

export class Gateway {
  constructor(run, dir) { this.run = run; this.dir = dir; this.token = randomUUID(); }
  async start() {
    const handshake = Promise.withResolvers();
    this.ready = handshake.promise;
    const child = fork('/opt/summon/gateway.mjs', [], {
      cwd: this.dir, uid: 1000, gid: 1000, stdio: ['ignore','ignore','pipe','ipc'],
      env: { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: join(this.dir, 'home'), TMPDIR: join(this.dir, 'tmp'), LANG: 'C.UTF-8', NODE_NO_WARNINGS: '1' },
    });
    this.child = child;
    const startup = Promise.withResolvers();
    child.once('error', startup.reject);
    child.on('message', async message => {
      if (message?.fixtureVision) this.run.note('fixture.vision', { connection: 'selected', simulated: true });
      if (message?.deniedProgram) {
        this.run.note('process.denied', { program: message.deniedProgram });
        this.run.fail(new ReplayError('behavior', 'Requested an undeclared external program: ' + message.deniedProgram));
      }
      if (message?.url || message?.error) startup.resolve(message);
      if (!message?.authorize) return;
      let ok = false;
      try { await handshake.promise; await this.run.permit(message.scope); ok = true; }
      catch (error) { this.run.fail(error); }
      if (child.connected) child.send({ permit: message.authorize, ok }, () => {});
    });
    let last = '';
    this.dead = new Promise(done => child.once('exit', (code, signal) => {
      if (this.child === child && !this.stopping) this.run.fail(new ReplayError('runtime', 'Gateway exited: ' + (signal || code) + ' ' + last));
      done();
    }));
    child.stderr.on('data', chunk => { last = (last + chunk).slice(-1400); });
    let timer;
    try {
      const baseUrl = this.run.opt.mode === 'live-bot' ? JSON.parse(process.env.SUMMON_REPLAY_PROVIDER).baseUrl : undefined;
      child.send({ dataRoot: join(this.dir, 'data'), token: this.token, baseUrl,
        idleDriver: this.run.spec.drive_idle === true && this.run.opt.mode === 'scripted',
        background: { shared: this.run.observerBinding, purposes: this.run.globalBindings },
        workspaces: Object.values(this.run.rooms).map(room => room.path) });
      const result = await Promise.race([startup.promise, this.dead.then(() => ({ error: 'Gateway exited before bootstrap. ' + last })),
        new Promise(resolve => { timer = setTimeout(() => resolve({ error: 'Gateway startup timed out' }), 20000); })]);
      requireThat(result.url, 'runtime', result.error || 'Gateway did not start');
      this.url = result.url;
      this.protocol = (await this.get('/bootstrap')).protocolVersion;
      requireThat(this.protocol, 'runtime', 'Missing protocol version');
      await this.connect();
      this.run.note('gateway.ready');
    } finally { clearTimeout(timer); handshake.resolve(); }
  }
  async idleStep(action, fields) {
    const child = this.child;
    const id = randomUUID();
    requireThat(child?.connected && this.run.spec.drive_idle && this.run.opt.mode === 'scripted',
      'scenario', 'Idle checkpoints require a scripted procedure with drive_idle');
    const pending = Promise.withResolvers();
    const reply = message => {
      if (message?.idleReply !== id) return;
      if (message.error) pending.reject(new ReplayError('runtime', message.error));
      else pending.resolve(message.result);
    };
    const exited = () => pending.reject(new ReplayError('runtime', 'Gateway stopped during ' + action));
    child.on('message', reply);
    child.once('exit', exited);
    try {
      child.send({ idleStep: id, action, ...fields });
      const result = await pending.promise;
      this.run.note('idle.' + action, result);
      return result;
    } finally {
      child.off('message', reply);
      child.off('exit', exited);
    }
  }
  headers() { return { authorization: 'Bearer ' + this.token, 'x-summon-protocol': String(this.protocol || ''), 'content-type': 'application/json' }; }
  async http(method, path, payload) {
    requireThat(typeof path === 'string' && path.startsWith('/') && !path.startsWith('//'), 'scenario', 'Supply a gateway API path');
    const res = await fetch(this.url + '/api' + path, { method, headers: this.headers(), redirect: 'error', signal: AbortSignal.timeout(6000),
      body: payload === undefined ? undefined : JSON.stringify(payload) });
    const raw = await res.text();
    const body = raw && res.headers.get('content-type')?.includes('json') ? JSON.parse(raw) : raw || null;
    return { status: res.status, body, headers: Object.fromEntries(res.headers) };
  }
  async request(path, method = 'GET', payload) {
    const { status, body } = await this.http(method, path, payload);
    requireThat(status >= 200 && status < 300, 'runtime', method + ' ' + path.split('?')[0] + ' returned ' + status + ' ' + JSON.stringify(body).slice(0, 300));
    return body;
  }
  get(path) { return this.request(path); }
  post(path, payload) { return this.request(path, 'POST', payload); }
  async connect() {
    this.stream?.abort();
    const controller = new AbortController();
    this.stream = controller;
    const subscribe = async () => {
      const res = await fetch(this.url + '/api/stream', { headers: this.headers(), signal: controller.signal });
      requireThat(res.ok && res.headers.get('content-type')?.includes('text/event-stream'), 'runtime', 'Event subscription failed');
      return res.body;
    };
    const initial = await subscribe();
    this.pump = (async () => {
      let body = initial;
      while (!controller.signal.aborted) {
        try {
          for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
            if (chunk.length) this.run.changed(); // Notifications invalidate snapshots, including replayed notifications.
          }
        } catch (error) { if (controller.signal.aborted) return; }
        if (!controller.signal.aborted) {
          body = await subscribe();
          this.run.note('stream.reconnected');
        }
      }
    })().catch(error => { if (!controller.signal.aborted) this.run.fail(error); });
  }
  async stop(crash = false) {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    this.stream?.abort();
    let timer;
    if (child.exitCode == null && !child.signalCode) {
      if (crash) child.kill('SIGKILL');
      else if (child.connected) child.send('close', () => {});
      timer = setTimeout(() => child.kill('SIGKILL'), 2200);
    }
    try { await this.dead; } finally { clearTimeout(timer); this.child = null; this.stopping = false; }
  }
}

export async function pages(api, path, field = 'items', cursorKey = 'next_cursor') {
  const out = [], visited = new Set();
  let cursor;
  do {
    const page = await api.get(path + (cursor ? (path.includes('?') ? '&' : '?') + 'cursor=' + encodeURIComponent(cursor) : ''));
    requireThat(Array.isArray(page[field]), 'runtime', 'Missing ' + field + ' in ' + path);
    out.push(...page[field]);
    cursor = page[cursorKey];
    if (cursor) {
      requireThat(!visited.has(cursor), 'runtime', 'Repeated cursor in ' + path);
      visited.add(cursor);
    }
  } while (cursor);
  return out;
}
