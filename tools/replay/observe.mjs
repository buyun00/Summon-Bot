import { pages } from './gateway-client.mjs';
import { requireThat } from './scenarios.mjs';
import { performance } from 'node:perf_hooks';

const apiId = encodeURIComponent;
const check = (value, msg) => requireThat(value, 'behavior', msg);
const backgroundActors = { task_observer: 'platform-observer', room_dream: 'platform-dreamer' };
const schedulerActor = 'platform-reflection';
function targetActor(run) {
  if (run.opt.bot !== 'global') return run.bots[run.opt.bot];
  return run.opt.purposes[0] === 'reflection' ? schedulerActor : backgroundActors[run.opt.purposes[0]];
}
export async function usageRows(api, observation) {
  const out = [];
  for (let offset = 0; ; offset += 100) {
    const page = await api.get('/usage?period=all&limit=100&offset=' + offset);
    if (observation && page.coverage) observation.usageWriteFailures ||= Boolean(page.coverage.writeFailures);
    out.push(...page.requests);
    if (!page.hasMore) return [...new Map(out.map(r => [r.id, r])).values()];
  }
}
export async function usage(run, final = false) {
  const rows = (await usageRows(run.api, run)).filter(r => !run.baseline.has(r.id));
  const live = run.opt.mode === 'live-bot';
  const allowed = new Set([...Object.values(run.bindings).flatMap(map => Object.values(map).map(v => v.connection_id)), ...Object.values(run.globalBindings)]);
  for (const row of rows) {
    requireThat(allowed.has(row.connectionId), 'runtime', 'Unexpected model connection for ' + row.botId + '/' + row.purpose + ': ' + row.connectionId);
    if (Object.hasOwn(backgroundActors, row.purpose)) requireThat(row.botId === backgroundActors[row.purpose] &&
      row.connectionId === run.globalBindings[row.purpose], 'runtime', 'Background request crossed its binding: ' + row.id);
    if (['tension_supervisor', 'tension_supervisor_hub'].includes(row.purpose)) {
      const validSessions = [
        'tension-supervisor:' + row.roomId,
        'tension-supervisor-obj:' + row.roomId,
        'tension-supervisor-dir:' + row.roomId,
      ];
      requireThat(row.botId === 'platform-supervisor' && row.connectionId === run.globalBindings.reflection &&
        row.roomId && row.runId && validSessions.includes(row.sessionId),
        'runtime', 'Supervisor actor, room or connection mismatch: ' + row.id);
    }
    if (row.purpose === 'reflection' || row.purpose === 'discovery') {
      const actor = row.purpose === 'discovery' ? 'platform-discovery' : schedulerActor;
      const alias = row.botId === actor ? 'global' : Object.keys(run.bots).find(key => run.bots[key] === row.botId);
      const expected = alias === 'global' ? run.globalBindings.reflection : run.bindings[alias]?.reflection?.connection_id;
      requireThat(expected && row.connectionId === expected && row.runId && row.sessionId,
        'runtime', row.purpose + ' actor or connection mismatch: ' + row.id);
    }
  }
  run.usage = rows.map(({ id, botId, roomId, sessionId, runId, purpose, connectionId, model, status, totalTokens, responseModel, responseId, httpStatus, usageSource }) =>
    ({ id, botId, roomId, sessionId, runId, purpose, connectionId, model, status, totalTokens, responseModel, responseId, httpStatus, usageSource }));
  if (!live) return;
  const target = rows.filter(r => r.connectionId === run.opt.connection);
  for (const r of target) requireThat(r.botId === targetActor(run) && run.opt.purposes.includes(r.purpose), 'runtime', 'Non-target live invocation ' + r.id + ' ' + r.botId + '/' + r.purpose);
  const tokens = target.reduce((sum, r) => sum + (r.totalTokens || 0), 0);
  requireThat(target.length <= run.opt.maxCalls && tokens <= run.opt.maxTokens, 'incomplete', 'Live budget exhausted; calls=' + target.length + ' known tokens=' + tokens);
  requireThat(!target.some(r => r.id !== run.interruptedRequest && ['failed','unknown'].includes(r.status)), 'runtime', 'Live provider did not complete a request');
  if (final) for (const p of run.opt.purposes) requireThat(target.some(r => r.purpose === p && r.status === 'succeeded' && r.sentModel &&
    r.httpStatus >= 200 && r.httpStatus < 300 && run.trace.some(t => t.stage === 'provider.authorized' && t.request === r.id)),
    'incomplete', 'No successful live provider response for ' + p);
  return target;
}

export async function permitLive(run, scope) {
  requireThat(run.baseline && !run.error && !run.closing, 'incomplete', 'Live request outside the scored case');
  requireThat(scope?.runId && scope.botId === targetActor(run) && run.opt.purposes.includes(scope.purpose) &&
    scope.connectionId === run.opt.connection, 'runtime', 'Live transport scope differs from the selected actor and purpose');
  const target = await usage(run);
  const pending = target.filter(r => r.status === 'pending' && r.runId === scope.runId && r.botId === scope.botId && r.purpose === scope.purpose &&
    r.roomId === scope.roomId && r.sessionId === scope.sessionId);
  requireThat(pending.length === 1, 'incomplete', 'Live HTTP attempt lacks its unique pending target usage record');
  const tokens = target.reduce((sum, r) => sum + (r.totalTokens || 0), 0);
  requireThat(run.liveAttempts < run.opt.maxCalls && tokens < run.opt.maxTokens && performance.now() < run.deadline,
    'incomplete', 'Live HTTP budget exhausted before sending the next request');
  run.liveAttempts++;
  run.note('provider.authorized', { attempt: run.liveAttempts, request: pending[0].id, ...scope });
}

export async function snapshot(run) {
  const { api } = run;
  const rooms = await Promise.all(Object.values(run.rooms).map(async r => {
    const path = '/rooms/' + apiId(r.id) + '/messages?limit=100';
    const messages = await pages(api, path, 'messages', 'cursor');
    const executions = await pages(api, '/executions?room=' + apiId(r.id));
    return { id: r.id, messages, executions };
  }));
  const messages = [...new Map(rooms.flatMap(r => r.messages).map(m => [m.id, m])).values()];
  const executions = [...new Map(rooms.flatMap(r => r.executions).map(e => [e.id + e.kind, e])).values()];
  const sessions = executions.filter(e => e.kind === 'session');
  const conversations = executions.filter(e => e.kind === 'conversation');
  for (const session of sessions) {
    const job = run.jobs.find(j => j.messageId && j.messageId === session.origin_message_id);
    check(job && job.dispatch && session.engine === job.dispatch.engine, 'Unexpected work session ' + session.id + ' engine=' + session.engine + ' origin=' + session.origin_message_id);
    check(session.origin_room?.id === run.rooms[job.room].id && session.execution_actor?.id === run.bots.lead && session.access === job.dispatch.access,
      'Session ownership/access mismatch for ' + job.alias + ': ' + JSON.stringify([session.origin_room, session.execution_actor, session.access]));
  }
  for (const j of run.jobs.filter(j => j.messageId)) {
    const matches = sessions.filter(s => s.origin_message_id === j.messageId);
    check(matches.length <= 1, 'Duplicate sessions for ' + j.alias);
    const session = matches[0];
    if (session) {
      j.sessionState = session.status;
      j.session = await api.get('/executions/session/' + apiId(session.id));
      j.call = await api.get('/calls/' + apiId(j.starts[0]?.callId || session.latest_call_id));
      if (j.starts.length) check(j.starts[0].callId === j.call.id && j.call.target?.id === session.id, 'Engine call/session mismatch for ' + j.alias);
      if (j.call.result_ref?.kind === 'event' && j.call.status === j.expect.session_status && !j.terminal) {
        const event = await api.get('/events/' + apiId(j.call.result_ref.id));
        check(event.type === 'call.receipt' && event.status === j.expect.session_status && event.target?.id === session.id &&
          event.call_id === j.call.id && event.origin_message_id === j.messageId && event.origin_room?.id === run.rooms[j.room].id,
          'Terminal receipt belongs to another request: ' + event.id);
        j.terminal = event;
        run.note('platform.receipt', { alias: j.alias, session: session.id, call: j.call.id, event: event.id, status: event.status });
      }
    }
    const user = messages.filter(m => m.clientId === j.send.client_id && m.senderId === 'user');
    check(user.length === 1 && user[0].id === j.messageId, 'User retry produced a different public message: ' + j.alias);
    const deliveries = messages.filter(m => m.senderId === run.bots.lead && m.content?.includes(j.expect.contains));
    check(deliveries.length <= 1 && deliveries.every(m => m.roomId === run.rooms[j.room].id), 'Duplicate or wrong-room public delivery for ' + j.alias + ': ' + deliveries.map(m => m.roomId + '/' + m.id));
    if (j.expect.forbidden) check(!messages.some(m => m.senderId === run.bots.lead && m.content?.includes(j.expect.forbidden)), 'Forbidden success claim for ' + j.alias);
    if (deliveries.length && j.dispatch) {
      check(j.terminal && Date.parse(deliveries[0].createdAt) >= Date.parse(j.terminal.time), 'Public delivery before terminal receipt for ' + j.alias);
    }
    if (deliveries.length && !j.delivery) {
      j.delivery = deliveries[0];
      run.note('room.delivery', { alias: j.alias, room: j.delivery.roomId, message: j.delivery.id, text: j.delivery.content.slice(0, 250) });
    }
    if (j.dispatch && j.session && !j.terminal && ['failed','stopped','unknown'].includes(j.call?.status) && j.call.status !== j.expect.session_status)
      check(false, 'Unexpected session terminal status for ' + j.alias + ': ' + j.call.status);
  }
  for (const [alias, id] of Object.entries(run.bots)) {
    if (alias !== 'lead') check(!messages.some(m => m.senderId === id), alias + ' publicly replied to a lookup');
  }
  await usage(run);
  run.last = { sessions: sessions.map(({ id, engine, status }) => ({ id, engine, status })),
    messages: messages.map(m => [m.senderId, m.id]), conversations: conversations.map(c => [c.id, c.status]) };
  return { messages, conversations };
}
export async function settled(run) {
  const { messages, conversations } = await snapshot(run);
  // Keep the blocking condition from the same poll, without retaining message or tool payloads.
  const pending = (kind, details) => {
    run.last.pending = { kind, ...details };
    return false;
  };
  const undelivered = run.jobs.find(j => !j.delivery);
  if (undelivered) return pending('room_reply', { job: undelivered.alias });
  for (const j of run.jobs) {
    check(j.starts.length === j.expect.engine_starts, 'Wrong engine start count for ' + j.alias);
    if (j.dispatch) {
      if (!j.terminal) return pending('terminal_receipt', { job: j.alias, call_id: j.call?.id });
      const waits = j.call.wait_refs ?? [];
      if (!waits.length || waits.some(w => !['processed','inline'].includes(w.status))) {
        return pending('return_waits', { job: j.alias, call_id: j.call.id,
          waits: waits.map(({ id, status, availability }) => ({ id, status, ...(availability && { availability }) })) });
      }
      check(j.call.status === j.expect.session_status && j.sessionState === j.expect.session_status &&
        j.session.origin_message_id === j.messageId, 'Unfinished session ' + j.alias);
    }
    if (j.expect.file) {
      const file = await run.api.get('/workspaces/' + apiId(run.rooms[j.room].workspaceId) + '?path=' + apiId(j.expect.file.path));
      check(file.content === j.expect.file.content, 'Read-only file changed: ' + j.expect.file.path);
    }
    for (const bot of Object.keys(j.fast_read)) if (!run.live(bot,'fast_read')) check(j.hits.has(bot + '.fast_read'), 'Missing required fast-read stage for ' + bot + '/' + j.alias);
    if (!run.live('lead','conversation')) {
      check(j.hits.has('dispatch') && j.hits.has(j.dispatch ? 'receipt.send' : 'tool.rejected'), 'Uncovered scripted stage for ' + j.alias);
    }
    if (j.pi_read && !run.live('lead','pi_session')) check(j.hits.has('pi.read') && j.hits.has('pi.result'), 'Missing Pi file read');
    if (j.on_input) check(j.engineInputCall && j.engineInputCall === j.userInputCall, 'Engine did not receive the user input call for ' + j.alias);
    const relevant = messages.filter(m => m.id === j.messageId || m.id === j.delivery.id);
    for (const message of relevant) {
      const { deliveries } = await run.api.get('/events/' + apiId(message.id) + '/deliveries');
      const expected = message.senderId === 'user' ? Object.keys(j.fast_read).map(alias => run.bots[alias]) : [];
      const missing = expected.filter(bot => !deliveries.some(d => d.bot_id === bot));
      if (missing.length || deliveries.some(d => d.status !== 'processed')) {
        return pending('message_deliveries', { job: j.alias, message_id: message.id, missing,
          deliveries: deliveries.map(({ bot_id, status, runs }) => ({ bot_id, status,
            runs: runs?.map(({ run_id, state }) => ({ run_id, state })) })) });
      }
    }
  }
  const active = conversations.find(c => !['idle','completed'].includes(c.status));
  if (active) return pending('conversation', { id: active.id, status: active.status });
  const request = run.usage.find(r => r.status === 'pending');
  if (request) return pending('usage', { id: request.id, purpose: request.purpose });
  for (const j of run.jobs) await verifyEvidence(run, j, conversations);
  return true;
}

async function verifyEvidence(run, job, conversations) {
  const room = run.rooms[job.room];
  const required = Object.keys(job.fast_read).map(alias => [alias, 'fast_read']);
  required.push(['lead', 'conversation']);
  if (job.pi_read) required.push(['lead','pi_session']);
  for (const [bot, purpose] of required) {
    const connection = run.bindings[bot][purpose].connection_id;
    requireThat(run.usage.some(r => r.roomId === room.id && r.botId === run.bots[bot] && r.purpose === purpose &&
      r.connectionId === connection && r.status === 'succeeded' && r.httpStatus >= 200 && r.httpStatus < 300),
    'incomplete', 'No successful SDK response for ' + [job.alias, bot, purpose, connection].join('/'));
  }
  const sendCall = await run.api.get('/calls/' + apiId(job.delivery.callId));
  check(sendCall.tool === 'send' && sendCall.status === 'completed' && sendCall.result?.message?.id === job.delivery.id,
    'Published delivery lacks a completed send call for ' + job.alias);
  if (job.terminal && !run.live('lead','conversation')) {
    check(sendCall.source_event_ids?.includes(job.terminal.id), 'Public send did not originate from the matched terminal receipt for ' + job.alias);
  }
  if (!job.pi_read && !job.on_tool_error) return;
  const owner = job.pi_read ? job.session : conversations.find(c => c.space?.id === room.id && c.bot_id === run.bots.lead);
  check(owner, 'Missing tool owner for ' + job.alias);
  const entries = await pages(run.api, '/executions/' + owner.kind + '/' + apiId(owner.id) + '?limit=100', 'messages');
  const name = job.pi_read ? 'read' : job.tool.name;
  const path = job.pi_read?.path || job.expect.file.path;
  const calls = entries.filter(e => e.message.role === 'assistant').flatMap(e => e.message.content)
    .filter(p => p.type === 'toolCall' && p.name === name && p.arguments?.path === path);
  const results = entries.map(e => e.message).filter(m => m.role === 'toolResult' && calls.some(c => c.id === m.toolCallId));
  const observed = results.find(m => job.pi_read
    ? !m.isError && m.details?.content === room.files[path]
    : m.isError && m.details?.code === job.on_tool_error.code);
  check(observed, 'No correlated ' + name + ' result for ' + path + ' in ' + owner.kind + ' ' + owner.id);
  run.note('tool.result verified', { alias: job.alias, tool: name, provider_tool: observed.toolCallId, path, rejected: Boolean(observed.isError) });
}

export async function liveActions(run) {
  const target = targetActor(run), tools = [], messages = [], inbox = [];
  if (run.opt.bot === 'global') return { background: run.usage.filter(r => r.botId === target && r.connectionId === run.opt.connection) };
  for (const room of Object.values(run.rooms)) {
    for (const m of await pages(run.api, '/rooms/' + apiId(room.id) + '/messages?limit=100','messages','cursor')) {
      if (m.senderId === target) messages.push({ room: room.id, id: m.id, text: m.content.slice(0,1000) });
    }
    for (const conv of await pages(run.api, '/executions?room=' + apiId(room.id))) {
      if (conv.bot_id !== target || (conv.kind !== 'conversation' && conv.engine !== 'pi')) continue;
      const transcript = await pages(run.api, '/executions/' + conv.kind + '/' + apiId(conv.id) + '?limit=100', 'messages');
      for (const { run_id, message } of transcript) {
        if (message.role !== 'assistant' || !Array.isArray(message.content)) continue;
        for (const p of message.content.filter(p => p.type === 'toolCall')) {
          const a = p.arguments || {};
          tools.push({ room: room.id, run: run_id, tool: p.name, id: p.id, engine: a.engine, access: a.access, ref: a.ref, path: a.path });
        }
      }
    }
  }
  for (const j of run.jobs.filter(j => j.messageId)) {
    const { deliveries } = await run.api.get('/events/' + apiId(j.messageId) + '/deliveries');
    const d = deliveries.find(d => d.bot_id === target);
    inbox.push({ message: j.messageId, status: d?.status, runs: d?.runs || [] });
  }
  return { tools, messages, inbox };
}
