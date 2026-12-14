import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { fastReadBatch } from './protocol.mjs';
import { ReplayError, procedureUrl, requireThat } from './scenarios.mjs';
import { usage } from './observe.mjs';
import { scriptedBackground } from './scripted-background.mjs';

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
  const background = scriptedBackground(run, input);
  if (background) return background;
  if (purpose === 'fast_read') {
    const batch = fastReadBatch(request.messages);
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
    // When seeding history for a user-initiated task, quiet fast reads still
    // allow an unanswered-message fallback. Pause only the synthetic chat bots.
    async pauseChatBots() {
      requireThat(run.opt.mode === 'scripted', 'scenario', 'Only scripted cases may pause fixture bots');
      for (const id of Object.values(run.bots)) {
        const path = '/bots/' + id;
        const bot = await run.api.get(path);
        if (bot.enabled) await run.api.request(path, 'PATCH', { revision: bot.revision, enabled: false });
      }
      run.note('fixture.chat_paused');
    },
    finalizeIdleRoom(alias) {
      const roomId = run.rooms[alias]?.id;
      requireThat(roomId, 'scenario', 'Unknown idle room: ' + alias);
      return run.api.idleStep('finalize', { roomId });
    },
    async scanAttention(deltaMs) {
      requireThat(Number.isSafeInteger(deltaMs) && deltaMs > 0, 'scenario', 'Supply a positive clock advance');
      const result = await run.api.idleStep('scan', { at: run.advanceClock(deltaMs) });
      run.note('attention.scan', result);
      return result;
    },
    reconnect: () => run.api.connect(),
    async restart() {
      if (run.spec.drive_idle) await usage(run);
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
