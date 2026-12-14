import { fork } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Gateway } from './gateway-client.mjs';
import { Run } from './state.mjs';
import { boundary } from './server.mjs';
import { prepare, setup } from './world.mjs';
import { usage, usageRows } from './observe.mjs';
import { requireThat, ReplayError } from './scenarios.mjs';

// Web and Hub get their normal product modules and an unprivileged UID. Fixture code,
// expected results and any launch credentials outside this case remain with the driver.
class Worker {
  constructor(run, label, observed) {
    this.waiters = new Map();
    const dir = run.api.dir;
    this.child = fork('/opt/summon/replay-components.mjs', [], {
      cwd: dir, uid: 1000, gid: 1000, stdio: ['ignore','ignore','pipe','ipc'],
      env: { PATH: '/usr/local/bin:/usr/bin:/bin', LANG: 'C.UTF-8', NODE_NO_WARNINGS: '1', HOME: join(dir,'home'), TMPDIR: join(dir,'tmp') },
    });
    let tail = '';
    this.child.stderr.on('data', data => { tail = (tail + data).slice(-500); });
    this.child.on('message', msg => {
      if (msg.dropped) return observed(msg.dropped);
      const gate = this.waiters.get(msg.id);
      if (gate) msg.error ? gate.reject(new ReplayError('runtime', label + ': ' + msg.error)) : gate.resolve(msg.result);
    });
    this.closed = new Promise(resolve => this.child.once('close', (code, signal) => {
      const error = new ReplayError('runtime', label + ' exited ' + (signal || code) + ' ' + tail);
      for (const gate of this.waiters.values()) gate.reject(error);
      if (!this.stopping && !run.closing) run.fail(error);
      resolve();
    }));
    this.child.on('error', error => run.fail(error));
  }
  async request(action, options) {
    const id = randomUUID(), gate = Promise.withResolvers();
    this.waiters.set(id, gate);
    const timer = setTimeout(() => gate.reject(new ReplayError('runtime', 'Component did not answer ' + action)), 12000);
    this.child.send({ action, options, id }, error => { if (error) gate.reject(error); });
    try { return await gate.promise; } finally { clearTimeout(timer); this.waiters.delete(id); }
  }
  async close() {
    this.stopping = true;
    const kill = setTimeout(() => this.child.kill('SIGKILL'), 3000);
    try {
      if (this.child.connected) await this.request('close').catch(() => {});
      await this.closed;
    } finally { clearTimeout(kill); }
  }
}

export class Components {
  constructor(run) {
    this.run = run;
    this.nodes = new Map([['primary', { run }]]);
  }
  check(service) {
    requireThat(this.run.spec.components?.includes(service) && this.run.opt.mode === 'scripted', 'incomplete',
      'Component must be declared in a scripted procedure: ' + service);
  }
  async startHub() {
    this.check('hub');
    if (this.hub) return this.hubInfo;
    this.hub = new Worker(this.run, 'hub', () => {});
    const result = await this.hub.request('startHub', { dataDir: join(this.run.api.dir,'home','hub'), port: this.hubPort || 0 });
    this.hubPort = Number(new URL(result.url).port);
    this.hubInfo = { url: result.url, invite: result.invite || this.hubInfo?.invite };
    this.run.note('hub.ready', { url: result.url });
    return this.hubInfo;
  }
  async stopHub() {
    await this.hub?.close();
    this.hub = null;
  }
  async node(alias) {
    requireThat(/^[a-z][a-z0-9-]*$/.test(alias), 'scenario', 'Invalid node alias');
    if (this.nodes.has(alias)) return this.nodes.get(alias);
    const dir = await mkdtemp('/tmp/summon-node-');
    const sub = new Run(this.run.spec, this.run.opt);
    const node = { run: sub, dir };
    this.nodes.set(alias,node);
    sub.node = alias;
    sub.procedure = this.run.procedure;
    sub.deadline = this.run.deadline;
    sub.api = new Gateway(sub, dir);
    sub.fail = error => { this.run.fail(error); sub.error ??= error; sub.changed(); };
    sub.note = (stage, facts = {}) => { this.run.note(stage,{ ...facts, node: alias }); sub.changed(); };
    node.server = await boundary(sub);
    await prepare(sub, dir, node.server);
    await sub.api.start();
    await setup(sub);
    sub.baseline = new Set((await usageRows(sub.api)).map(r => r.id));
    return node;
  }
  async startWeb(options = {}) {
    this.check('web');
    const alias = options.node || 'primary';
    const node = await this.node(alias);
    const { run } = node;
    requireThat(!options.rotateToken || !node.worker, 'scenario', 'Stop this Web node before rotating its token');
    if (!node.worker) {
      node.accessToken = options.rotateToken || !node.accessToken ? randomBytes(32).toString('base64url') : node.accessToken;
      if (options.gameExports) {
        node.games = options.gameExports.map(({ id, room, title }) => {
          requireThat(run.rooms[room], 'scenario', 'Unknown game export workspace');
          return { id, root: run.rooms[room].path, title };
        });
      }
      node.worker = new Worker(run, 'web/' + alias, dropped => {
        node.armed = false;
        this.run.note('relay.ack.dropped', { node: alias, ...dropped });
      });
      const result = await node.worker.request('startWeb', { gatewayUrl: run.api.url, gatewayToken: run.api.token,
        dataRoot: join(run.api.dir,'data'), accessToken: node.accessToken, hubUrl: this.hub?.child.connected ? this.hubInfo?.url : undefined,
        port: node.port || 0, gameExports: node.games, armed: node.armed });
      node.url = result.url;
      node.port = Number(new URL(result.url).port);
      this.run.note('web.ready', { node: alias, url: node.url });
    }
    return { url: node.url, accessToken: node.accessToken, api: run.api, rooms: run.rooms, bots: run.bots };
  }
  async stopWeb(alias = 'primary') {
    this.check('web');
    const node = this.nodes.get(alias);
    requireThat(node, 'scenario', 'Unknown Web node: ' + alias);
    if (node.worker) {
      await node.worker.close();
      node.worker = null;
      this.run.note('web.stopped', { node: alias });
    }
  }
  async dropNextHookAck(alias = 'primary') {
    this.check('web');
    this.check('hub');
    const node = await this.node(alias);
    node.armed = true;
    if (node.worker) await node.worker.request('dropNextHookAck');
  }
  async finish() {
    for (const service of this.run.spec.components) requireThat(this.run.trace.some(entry => entry.stage === service + '.ready'),
      'incomplete', 'Declared component did not start: ' + service);
    for (const [alias, node] of this.nodes) {
      requireThat(!node.armed, 'incomplete', 'Hook ACK fault did not hit the tunnel on ' + alias);
      if (alias === 'primary') continue;
      await node.run.until('secondary node SDK calls settled', async () => {
        await usage(node.run);
        return node.run.usage.every(r => r.status !== 'pending');
      });
      this.run.note('node.usage', { node: alias, requests: node.run.usage, write_failures: node.run.usageWriteFailures });
    }
  }
  async close() {
    for (const [alias,node] of this.nodes) {
      await node.worker?.close();
      if (alias === 'primary') continue;
      node.run.closing = true;
      await node.run.api?.stop();
      await node.server?.close();
      await rm(node.dir, { recursive: true, force: true });
    }
    await this.stopHub();
  }
}
