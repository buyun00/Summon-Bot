import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { basename } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { completion, dropReceiptBody, facts } from './protocol.mjs';
import { scripted } from './scripted-model.mjs';
import { visionReply } from './vision-fixture.mjs';
import { procedureModel } from './procedure.mjs';
import { requireThat } from './scenarios.mjs';

async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    requireThat(size <= 8 * 1024 * 1024, 'scenario', 'Model/control payload exceeds 8 MiB');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
function json(res, status, obj) { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); }

// A single model binding can serve several distinct request and usage types.
export function requestPurpose(binding, messages) {
  if (binding === 'fast_read' && facts(messages).some(f => f.type === 'pulse_glance')) return 'pulse_glance';
  if (binding === 'reflection') {
    const input = facts(messages).findLast(f => [
      'reflection_input', 'discovery_input', 'tension_supervisor_delta',
      'user_objective_extract', 'user_objective_update', 'tension_supervisor_direction_check',
    ].includes(f.type));
    if (input?.type === 'discovery_input') return 'discovery';
    if (input?.type === 'tension_supervisor_delta') {
      return input.triggers?.some(t => t.from_hub === true) ? 'tension_supervisor_hub' : 'tension_supervisor';
    }
    if (['user_objective_extract', 'user_objective_update', 'tension_supervisor_direction_check'].includes(input?.type)) {
      return 'tension_supervisor';
    }
  }
  return binding;
}

export async function boundary(run) {
  const token = randomUUID(), nonce = randomUUID();
  let url;
  const server = createServer(async (req, res) => {
    const cancel = new AbortController();
    res.on('close', () => cancel.abort());
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (path === '/' + nonce + '/engine') {
        requireThat(req.headers.authorization === 'Bearer ' + token, 'scenario', 'Engine control credential mismatch');
        const { summonStart: start, summonInput: input, startCall, worker } = await body(req);
        if (run.procedure) {
          requireThat(typeof run.procedure.scriptEngine === 'function' && (start?.callId || input?.id) && startCall,
            'behavior', 'Procedure received an undeclared engine frame');
          run.note(start ? 'summonStart' : 'summonInput', { call: startCall, input_call: input?.id, cwd: start?.cwd });
          const events = await run.procedure.scriptEngine(run, { start, input, startCall, worker, signal: cancel.signal });
          if (cancel.signal.aborted) return;
          requireThat(Array.isArray(events) && events.every(event => event && typeof event.type === 'string'), 'scenario', 'scriptEngine must return protocol events');
          return json(res, 200, { events });
        }
        if (input) {
          const j = run.jobs.find(j => j.starts.some(s => s.callId === startCall));
          requireThat(j?.on_input && input.type === 'answer' && input.id && input.requestId === j.on_input.request_id &&
            input.text === j.on_input.text, 'behavior', 'Unexpected summonInput for ' + startCall);
          j.engineInputCall = input.id;
          run.hit(j, 'summonInput', { call: startCall, input_call: input.id, request: input.requestId });
          json(res, 200, { events: j.on_input.emit });
          return;
        }
        requireThat(start?.callId && start.cwd && start.engineDir, 'scenario', 'Expected a summonStart frame');
        const matches = run.jobs.filter(j => j.on_start && j.dispatch.engine === basename(start.engineDir) &&
          j.on_start.input_contains && start.text?.includes(j.on_start.input_contains) && run.rooms[j.room]?.path === start.cwd);
        requireThat(matches.length === 1, matches.length ? 'scenario' : 'behavior', 'Expected one engine start rule for cwd=' + start.cwd + ' call=' + start.callId);
        const job = matches[0];
        const room = run.rooms[job.room];
        const mounts = start.mounted_workspaces || [];
        const docs = mounts.find(w => w.role === 'room_default');
        const project = mounts.find(w => w.role === 'attached');
        const writable = job.dispatch.access === 'write';
        requireThat(mounts.length === 2 && docs?.id === room.roomWorkspaceId && project?.id === room.workspaceId &&
          project.path === start.cwd && docs.path && docs.path === room.roomWorkspacePath &&
          docs.write === writable && project.write === (writable && room.write),
          'behavior', 'Engine received the wrong workspace set or permissions for ' + job.alias);
        // Both workspaces stay visible. Only a writable room is an extra write root.
        const extraDirs = start.extra_dirs ?? [];
        requireThat(Array.isArray(extraDirs) && (writable
          ? extraDirs.length === 1 && extraDirs[0] === docs.path
          : extraDirs.length === 0), 'behavior', 'Wrong extra writable directories for ' + job.alias);
        // The mounts reflect access. A bridge sandbox is a separate, explicit dispatch option.
        requireThat(start.sandbox === job.dispatch.sandbox && start.readOnly === undefined,
          'behavior', 'Engine sandbox differs from the requested policy for ' + job.alias);
        job.starts.push({ callId: start.callId, cwd: start.cwd });
        requireThat(job.starts.length <= job.expect.engine_starts, 'behavior', 'Excess engine starts for ' + job.alias);
        run.note('summonStart', { alias: job.alias, call: start.callId, cwd: start.cwd });
        const released = await new Promise(resolve => {
          job.release = () => resolve(true);
          cancel.signal.addEventListener('abort', () => resolve(false), { once: true });
          run.changed();
        });
        if (released && !res.destroyed) {
          run.note('summonEvent', { alias: job.alias, call: start.callId, event: job.emit.at(-1).type, status: job.emit.at(-1).status });
          json(res, 200, { events: job.emit });
        }
        return;
      }
      const [, key, edge, bot, binding, version, ...resource] = path.split('/');
      requireThat(key === nonce && ['model','wire'].includes(edge) && version === 'v1', 'scenario', 'Unknown script endpoint');
      if (req.method === 'GET' && resource.join('/') === 'models') return json(res, 200, { object: 'list', data: [{ id: 'script-model', object: 'model' }] });
      requireThat(req.method === 'POST' && resource.join('/') === 'chat/completions', 'scenario', 'Unsupported SDK request ' + resource.join('/'));
      const payload = await body(req);
      if (edge === 'wire') {
        for (const job of run.jobs) for (const start of job.starts) {
          if (dropReceiptBody(payload, start.callId)) run.note('wire removed receipt output', { call: start.callId });
        }
        const upstream = await fetch(url + path.replace('/wire/', '/model/'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: cancel.signal });
        res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') });
        await pipeline(Readable.fromWeb(upstream.body), res);
        return;
      }
      requireThat(payload.model === 'script-model' && payload.stream === true, 'scenario', 'Unexpected scripted SDK model or streaming mode');
      const id = 'chatcmpl-' + randomUUID();
      const canary = visionReply(payload);
      if (canary !== null) {
        run.note('fixture.vision', { bot, purpose: binding });
        await completion(res, payload.model, id, { text: canary });
        return;
      }
      requireThat(!run.live(bot, binding), 'scenario', 'Selected live request reached script routing: ' + bot + '/' + binding);
      const purpose = requestPurpose(binding, payload.messages);
      run.note('model.request', { bot, purpose, binding, setup: !run.baseline, provider_request: id });
      const answer = run.procedure ? await procedureModel(run, { bot, purpose, request: payload, signal: cancel.signal })
        : await scripted(run, bot, purpose, payload, cancel.signal);
      if (cancel.signal.aborted) return;
      requireThat(answer && typeof answer === 'object', 'scenario', 'Missing model response');
      if (answer.httpStatus !== undefined) {
        requireThat(Number.isInteger(answer.httpStatus) && answer.httpStatus >= 400 && answer.httpStatus <= 599, 'scenario', 'Expected an HTTP failure status');
        return json(res, answer.httpStatus, answer.body ?? { error: { message: 'Scripted provider fault' } });
      }
      await completion(res, payload.model, id, answer);
    } catch (error) {
      if (!cancel.signal.aborted && !run.closing) {
        run.fail(error);
        if (!res.headersSent) json(res, 422, { error: { message: 'Replay rule failed' } });
        else res.destroy();
      }
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = 'http://127.0.0.1:' + server.address().port;
  return { base: url + '/' + nonce + '/' + (run.opt.fault ? 'wire' : 'model'), control: {
    url: url + '/' + nonce + '/engine', token, readWorkerPages: run.spec.id === 'worker-pages' && run.opt.mode === 'scripted' },
    close() { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); } };
}
