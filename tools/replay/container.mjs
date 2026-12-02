import { mkdtemp, rm, access } from 'node:fs/promises';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { options } from './options.mjs';
import { Run } from './state.mjs';
import { requireThat, selected } from './scenarios.mjs';
import { Gateway } from './gateway-client.mjs';
import { boundary } from './server.mjs';
import { prepare, setup } from './world.mjs';
import { liveActions, settled, snapshot, usage, usageRows } from './observe.mjs';
import { tunnel } from './egress.mjs';

async function send(run, j, retry) {
  const posting = run.api.post('/rooms/' + encodeURIComponent(run.rooms[j.room].id) + '/messages',
    { text: j.send.text, clientId: j.send.client_id }).then(result => {
      requireThat(result.message?.id && result.call_id, 'runtime', 'User message/call id missing');
      if (retry) requireThat(result.message.id === j.messageId && result.call_id === j.userCall, 'behavior', 'Retry changed ids for ' + j.alias);
      else {
        requireThat(!j.messageId, 'scenario', 'Use retry for an existing request');
        j.messageId = result.message.id;
        j.userCall = result.call_id;
      }
      run.note(retry ? 'user.retry' : 'user.send', { alias: j.alias, message: j.messageId, call: j.userCall });
    });
  j.posting = posting;
  await posting;
}
async function step(run, action, alias) {
  const j = run.jobs.find(j => j.alias === alias);
  run.step = action + ' ' + alias;
  if (action === 'send' || action === 'retry') return send(run, j, action === 'retry');
  if (action === 'reconnect') {
    await run.api.connect();
    run.note('user.reconnect');
    await snapshot(run);
    return;
  }
  if (action === 'waiting') {
    await run.until(run.step, async () => {
      const { conversations } = await snapshot(run);
      return j.release && j.session && j.call?.wait_refs?.some(w => w.status === 'waiting') &&
        conversations.some(c => c.id === j.session.owner_conversation_id && c.status === 'waiting');
    });
    run.note('platform.waiting', { alias, session: j.session.id, call: j.call.id });
  } else if (action === 'release') {
    requireThat(j.release, 'scenario', 'Engine was released before it started: ' + alias);
    j.release();
  } else if (action === 'delivered') {
    await run.until(run.step, async () => { await snapshot(run); return j.delivery; });
  } else if (action === 'restart_at_receipt') {
    requireThat(!run.live('lead','conversation'), 'incomplete', 'This crash window requires a scripted receipt consumer');
    await run.until(run.step, async () => { await snapshot(run); return j.heldReceipt && j.terminal?.id === j.heldReceipt; });
    await run.api.stop(true);
    run.restarted = true;
    run.note('gateway.crashed', { retained_call: j.call.id, retained_event: j.heldReceipt });
    await run.api.start();
  }
}

async function execute(spec, opt) {
  const run = new Run(spec, opt), root = await mkdtemp('/tmp/summon-replay-');
  const api = run.api = new Gateway(run, root);
  let server, budgetTimer, inFlight, actions;
  try {
    server = await boundary(run);
    await prepare(run, root, server);
    await api.start();
    await setup(run);
    run.baseline = new Set((await usageRows(api)).map(r => r.id));
    if (opt.mode === 'live-bot') {
      budgetTimer = setInterval(() => {
        if (inFlight || run.closing) return;
        inFlight = usage(run).catch(e => run.fail(e)).finally(() => { inFlight = null; });
      }, 200);
    }
    for (const s of spec.steps) { if (run.error) throw run.error; await step(run, ...Object.entries(s)[0]); }
    await run.until('processed deliveries and closed waits', () => settled(run));
    await usage(run, true);
    requireThat(!opt.fault, 'behavior', 'missing-receipt-body was accepted by the system');
    return 0;
  } catch (failure) {
    const error = run.error || failure;
    const code = error.kind === 'behavior' ? 1 : 2;
    run.failure = { category: error.kind || 'runtime', message: error.message, step: run.step || 'setup', last_snapshot: run.last };
    return code;
  } finally {
    run.closing = true;
    clearInterval(budgetTimer);
    await inFlight;
    if (opt.mode === 'live-bot' && run.baseline) {
      try { await usage(run); actions = await liveActions(run); } catch (error) { run.observationError = error.message; }
    }
    await api.stop();
    await server?.close();
    await rm(root, { recursive: true, force: true });
    console.log(JSON.stringify({ case: spec.id, mode: opt.mode, boundary: 'user gateway HTTP / model SDK / ExecRunner or built-in Pi',
      result: run.failure?.category || 'passed', ...run.failure, elapsed_ms: Math.round(performance.now() - run.started),
      trace: run.trace, usage: run.usage, ...(actions ? { target_tools: actions } : {}), ...(run.observationError ? { observation_error: run.observationError } : {}) }));
  }
}

let tls;
try {
  requireThat(process.platform === 'linux' && process.getuid() === 0 && import.meta.dirname === '/opt/summon/tools/replay', 'runtime', 'Use the disposable replay image');
  await access('/.dockerenv');
  const opt = options(process.argv.slice(2)), cases = selected(opt);
  if (opt.mode === 'live-bot') {
    const dest = new URL(JSON.parse(process.env.SUMMON_REPLAY_PROVIDER).baseUrl);
    tls = tunnel({ host: '127.0.0.1', port: Number(dest.port || 443) }, '/egress/provider.sock');
    await once(tls, 'listening');
  }
  let code = 0;
  for (const spec of cases) {
    const result = await execute(spec, opt);
    if (result === 1 || !code) code = result;
  }
  process.exitCode = code;
} catch (error) { console.error(error.message); process.exitCode = 2; }
finally { tls?.close(); }
