import { mkdtemp, rm, access } from 'node:fs/promises';
import { once } from 'node:events';
import { performance } from 'node:perf_hooks';
import { options } from './options.mjs';
import { Run } from './state.mjs';
import { requireThat, selected } from './scenarios.mjs';
import { Gateway } from './gateway-client.mjs';
import { boundary } from './server.mjs';
import { prepare, setup } from './world.mjs';
import { liveActions, permitLive, settled, snapshot, usage, usageRows } from './observe.mjs';
import { tunnel } from './egress.mjs';
import { executeProcedure, loadProcedure } from './procedure.mjs';
import { Components } from './components.mjs';

async function send(run, j, retry) {
  const posting = run.api.post('/rooms/' + encodeURIComponent(run.rooms[j.room].id) + '/messages',
    { text: j.send.text, clientId: j.send.client_id }).then(async result => {
      requireThat(result.message?.id && result.call_id, 'runtime', 'User message/call id missing');
      if (retry) {
        requireThat(result.message.id === j.messageId && result.call_id === j.userCall, 'behavior', 'Retry changed ids for ' + j.alias);
        const room = run.rooms[j.room].id;
        const receipt = await run.api.http('GET', '/rooms/' + encodeURIComponent(room) + '/messages/receipt?clientId=' + encodeURIComponent(j.send.client_id));
        const message = receipt.body?.message;
        run.note('user.receipt', { alias: j.alias, room, client_id: j.send.client_id, status: receipt.status,
          message: message?.id, call: message?.callId, expected_message: j.messageId, expected_call: j.userCall });
        requireThat(receipt.status === 200 && message?.id === j.messageId && message.callId === j.userCall &&
          message.clientId === j.send.client_id && message.roomId === room && message.senderId === 'user',
          'behavior', 'Original message receipt differs after retry: ' + j.alias);
      } else {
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
    if (run.restart === alias && run.live('lead','conversation')) {
      j.previousUsage = new Set(run.usage.map(row => row.id));
      tls.hold(true);
    }
    j.release();
  } else if (action === 'reply') {
    await run.until('session input request ' + alias, async () => {
      await snapshot(run);
      return j.session?.pending_requests?.some(r => r.request_id === j.on_input.request_id);
    });
    const result = await run.api.post('/executions/input', { target: { kind: 'session', id: j.session.id },
      kind: 'reply', request_id: j.on_input.request_id, input: j.on_input.text, clientId: j.send.client_id + '-answer' });
    j.userInputCall = result.call_id;
    run.note('user.answer', { alias, session: j.session.id, call: j.userInputCall });
  } else if (action === 'delivered') {
    await run.until(run.step, async () => { await snapshot(run); return j.delivery; });
  } else if (action === 'restart_at_receipt') {
    await run.until(run.step, async () => {
      await snapshot(run);
      if (j.previousUsage && j.terminal) {
        const pending = run.usage.find(r => r.connectionId === run.opt.connection && r.botId === run.bots.lead &&
          r.purpose === 'conversation' && r.roomId === run.rooms[j.room].id && r.status === 'pending' && !j.previousUsage.has(r.id));
        if (pending) {
          j.heldReceipt = j.terminal.id;
          run.interruptedRequest = pending.id;
          run.note('provider request held before response', { event: j.terminal.id, request: pending.id });
        }
      }
      return j.heldReceipt && j.terminal?.id === j.heldReceipt;
    });
    run.restarting = true;
    await run.api.stop(true);
    run.restarted = true;
    run.note('gateway.crashed', { retained_call: j.call.id, retained_event: j.heldReceipt });
    tls?.hold(false);
    await run.api.start();
    run.restarting = false;
    const restored = await run.api.get('/events/' + encodeURIComponent(j.heldReceipt));
    requireThat(restored.call_id === j.call.id && restored.origin_message_id === j.messageId && restored.status === j.terminal.status,
      'behavior', 'Durable receipt changed across restart');
  }
}

// The transport and the durable usage ledger are independent observations. In
// particular, a missing ledger entry must not turn into a zero-token reflection.
function metrics(run) {
  const events = stage => run.trace.filter(e => e.stage === stage);
  const byPurpose = Object.create(null);
  const bucket = purpose => byPurpose[purpose] ??= {
    scripted_requests: 0, provider_attempts: 0, usage_rows: 0, succeeded: 0, reported_tokens: null, rows_without_tokens: 0,
  };
  const scripted = events('model.request');
  for (const e of scripted) if (!e.setup) bucket(e.purpose).scripted_requests++;
  for (const e of events('provider.authorized')) bucket(e.purpose).provider_attempts++;
  const peers = events('node.usage');
  for (const row of [...run.usage, ...peers.flatMap(e => e.requests)]) {
    const b = bucket(row.purpose);
    b.usage_rows++;
    if (row.status === 'succeeded') b.succeeded++;
    if (Number.isFinite(row.totalTokens)) b.reported_tokens = (b.reported_tokens ?? 0) + row.totalTokens;
    else b.rows_without_tokens++;
  }
  return {
    vision_fixtures: events('fixture.vision').length, setup_scripted_requests: scripted.filter(e => e.setup).length,
    engine_starts: events('summonStart').length,
    procedure_assertions: events('assertion').length, by_purpose: byPurpose,
    usage_write_failures: peers.some(e => e.write_failures) || (run.usageWriteFailures ?? null),
  };
}

async function execute(spec, opt) {
  opt = { ...opt, variant: spec.selection.variant, platform: spec.selection.platform };
  const run = new Run(spec, opt), root = await mkdtemp('/tmp/summon-replay-');
  const api = run.api = new Gateway(run, root);
  run.liveAttempts = 0;
  run.permit = scope => permitLive(run, scope);
  let server, budgetTimer, inFlight, actions;
  try {
    if (spec.kind === 'procedure') run.procedure = await loadProcedure(spec);
    if (spec.components?.length) {
      run.node = 'primary';
      run.components = new Components(run);
    }
    server = await boundary(run);
    await prepare(run, root, server);
    await api.start();
    await setup(run);
    run.baseline = new Set((await usageRows(api)).map(r => r.id));
    if (opt.mode === 'live-bot') {
      budgetTimer = setInterval(() => {
        if (inFlight || run.closing || run.restarting) return;
        const child = api.child;
        inFlight = usage(run).catch(e => { if (api.child === child && !run.restarting) run.fail(e); }).finally(() => { inFlight = null; });
      }, 200);
    }
    if (run.procedure) await executeProcedure(run);
    else {
      for (const s of spec.steps) { if (run.error) throw run.error; await step(run, ...Object.entries(s)[0]); }
      await run.until('processed deliveries and closed waits', () => settled(run));
    }
    await run.components?.finish();
    await usage(run, true);
    if (run.error) throw run.error;
    if (spec.id === 'report-lookup' && opt.mode === 'scripted') {
      requireThat(run.trace.some(e => e.stage === 'fixture.vision' && e.bot === 'lead' && e.purpose === 'conversation'),
        'incomplete', 'Lead model binding never reached the vision probe boundary');
    }
    if (opt.mode === 'live-bot') actions = await liveActions(run);
    if (opt.fault) requireThat(run.trace.some(t => t.stage === 'wire removed receipt output'), 'incomplete', 'Fault did not reach the model HTTP boundary');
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
    if (run.baseline && run.failure && api.child?.connected) {
      try {
        await usage(run);
        if (opt.mode === 'live-bot' && !actions) actions = await liveActions(run);
      } catch (error) { run.observationError = error.message; }
    }
    await run.components?.close();
    await api.stop();
    tls?.hold(false);
    await server?.close();
    await rm(root, { recursive: true, force: true });
    const components = [...new Set(run.trace.filter(e => ['web.ready','hub.ready'].includes(e.stage)).map(e => e.stage.split('.')[0]))];
    const appliedFault = opt.fault && run.trace.some(e => e.stage === 'wire removed receipt output') ? opt.fault : null;
    const platformAvailable = opt.platform === 'web' ? components.includes('web') : opt.platform === 'relay' && components.includes('hub');
    const boundary = components.length ? ['user gateway HTTP', ...components.map(c => c === 'web' ? 'product Web HTTP' : 'product Relay Hub')].join(' / ')
      : 'user gateway HTTP / model SDK / ExecRunner or built-in Pi';
    console.log(JSON.stringify({ case: spec.id, mode: opt.mode, record: 'replay.case', boundary, requested: spec.selection, components,
      platform: platformAvailable ? opt.platform : null, variant: !opt.fault || appliedFault ? opt.variant : null, applied_fault: appliedFault,
      result: run.failure?.category || 'passed', ...run.failure, elapsed_ms: Math.round(performance.now() - run.started),
      trace: run.trace, usage: run.usage, metrics: metrics(run), provider_http_attempts: run.liveAttempts,
      ...(actions ? { target_actions: actions } : {}), ...(run.observationError ? { observation_error: run.observationError } : {}) },
      (_, value) => typeof value === 'string' && process.env.SUMMON_REPLAY_KEY ? value.replaceAll(process.env.SUMMON_REPLAY_KEY, '[redacted]') : value));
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
