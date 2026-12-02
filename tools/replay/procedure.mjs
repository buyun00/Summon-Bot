import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { facts } from './protocol.mjs';
import { ReplayError, procedureUrl, requireThat } from './scenarios.mjs';
import { usage } from './observe.mjs';

export async function loadProcedure(spec) {
  const url = procedureUrl(spec.procedure);
  // A module can implement several variants. Each case gets its own module state.
  url.searchParams.set('run', randomUUID());
  const mod = await import(url.href);
  requireThat(typeof mod.execute === 'function', 'scenario', spec.procedure + ' must export execute(run, controls)');
  for (const hook of ['scriptModel', 'scriptEngine'])
    requireThat(mod[hook] === undefined || typeof mod[hook] === 'function', 'scenario', 'Invalid procedure hook ' + hook);
  return mod;
}

export async function procedureModel(run, input) {
  const answer = await run.procedure.scriptModel?.(run, input);
  if (answer !== undefined) return answer;
  const { bot, purpose, request } = input;
  if (bot === 'global' && purpose === 'task_observer')
    return { text: JSON.stringify({ panel_update: { worth_showing: false, live_summary: null, milestone: null }, alert: null }) };
  if (bot === 'global' && purpose === 'room_dream')
    return { text: JSON.stringify({ room_memory: 'Synthetic replay summary.' }) };
  if (purpose === 'fast_read') {
    const batch = facts(request.messages).findLast(f => f.type === 'fast_read_batch');
    requireThat(batch?.pending_message_ids?.length && batch.self?.id, 'behavior', 'Invalid fast_read_batch for ' + bot);
    return { text: JSON.stringify({ items: batch.pending_message_ids.map(message_id => ({ message_id, route: 'quiet' })) }) };
  }
  throw new ReplayError('scenario', 'Unscripted model request ' + bot + '/' + purpose);
}

export async function executeProcedure(run) {
  let checks = 0;
  const controls = {
    incomplete(reason) { throw new ReplayError('incomplete', String(reason)); },
    http: (method, path, body) => run.api.http(method, path, body),
    expect(label, condition, evidence) {
      requireThat(typeof label === 'string' && label.trim() && !(condition instanceof Promise), 'scenario', 'Supply a label and an evaluated assertion');
      run.step = label;
      run.note('assertion', { label, passed: Boolean(condition), evidence });
      requireThat(condition, 'behavior', label);
      checks++;
    },
    until: (label, probe) => run.until(label, probe),
    reconnect: () => run.api.connect(),
    async restart() {
      run.restarting = true;
      try {
        const web = Boolean(run.components?.nodes.get('primary')?.worker);
        if (web) await run.components.stopWeb();
        await run.api.stop(true);
        run.note('gateway.crashed');
        await run.api.start();
        if (web) await run.components.startWeb();
      } finally { run.restarting = false; }
    },
  };
  for (const name of ['startHub','stopHub','startWeb','stopWeb','dropNextHookAck']) {
    controls[name] = (...args) => {
      requireThat(run.components, 'incomplete', 'Declare components in the procedure YAML to use ' + name);
      return run.components[name](...args);
    };
  }
  const interrupted = Promise.withResolvers();
  const checkError = () => { if (run.error) interrupted.reject(run.error); };
  run.clock.on('change', checkError);
  const timer = setTimeout(() => interrupted.reject(new ReplayError(run.opt.mode === 'live-bot' ? 'incomplete' : 'behavior',
    'Procedure timed out at ' + run.step)), Math.max(1, run.deadline - performance.now()));
  try {
    run.step = run.spec.procedure;
    const work = async () => {
      if (run.error) throw run.error;
      await run.procedure.execute(run, controls);
      requireThat(checks > 0, 'incomplete', 'Procedure completed without an observable assertion');
      await run.until('procedure model requests settled', async () => {
        await usage(run);
        return run.usage.every(r => r.status !== 'pending');
      });
    };
    await Promise.race([interrupted.promise, work()]);
  } finally {
    clearTimeout(timer);
    run.clock.off('change', checkError);
  }
}
