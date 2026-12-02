import { pages } from './gateway-client.mjs';
import { requireThat } from './scenarios.mjs';
import { performance } from 'node:perf_hooks';

const apiId = encodeURIComponent;
const check = (value, msg) => requireThat(value, 'behavior', msg);
export async function usageRows(api) {
  const out = [];
  for (let offset = 0; ; offset += 100) {
    const page = await api.get('/usage?period=all&limit=100&offset=' + offset);
    out.push(...page.requests);
    if (!page.hasMore) return [...new Map(out.map(r => [r.id, r])).values()];
  }
}
export async function usage(run, final = false) {
  const rows = (await usageRows(run.api)).filter(r => !run.baseline.has(r.id));
  const live = run.opt.mode === 'live-bot';
  const allowed = new Set([...Object.values(run.bindings).flatMap(map => Object.values(map).map(v => v.connection_id)), 'global-task_observer']);
  for (const row of rows) requireThat(allowed.has(row.connectionId), 'runtime', 'Unexpected model connection for ' + row.botId + '/' + row.purpose + ': ' + row.connectionId);
  run.usage = rows.map(({ id, botId, roomId, purpose, connectionId, model, status, totalTokens, responseModel, responseId, httpStatus, usageSource }) =>
    ({ id, botId, roomId, purpose, connectionId, model, status, totalTokens, responseModel, responseId, httpStatus, usageSource }));
  if (!live) return;
  const target = rows.filter(r => r.connectionId === run.opt.connection);
  for (const r of target) requireThat(r.botId === run.bots[run.opt.bot] && run.opt.purposes.includes(r.purpose), 'runtime', 'Non-target live invocation ' + r.id + ' ' + r.botId + '/' + r.purpose);
  const tokens = target.reduce((sum, r) => sum + (r.totalTokens || 0), 0);
  requireThat(target.length <= run.opt.maxCalls && tokens <= run.opt.maxTokens, 'incomplete', 'Live budget exhausted; calls=' + target.length + ' known tokens=' + tokens);
  requireThat(!target.some(r => r.id !== run.interruptedRequest && ['failed','unknown'].includes(r.status)), 'runtime', 'Live provider did not complete a request');
  if (final) for (const p of run.opt.purposes) requireThat(target.some(r => r.purpose === p && r.status === 'succeeded' && r.sentModel && r.httpStatus >= 200 && r.httpStatus < 300),
    'incomplete', 'No successful live provider response for ' + p);
  return target;
}

export async function permitLive(run) {
  requireThat(run.baseline && !run.error && !run.closing, 'incomplete', 'Live request outside the scored case');
  const target = await usage(run);
  requireThat(target.some(r => r.status === 'pending'), 'incomplete', 'Live HTTP attempt lacks a pending target usage record');
  const tokens = target.reduce((sum, r) => sum + (r.totalTokens || 0), 0);
  requireThat(run.liveAttempts < run.opt.maxCalls && tokens < run.opt.maxTokens && performance.now() < run.deadline,
    'incomplete', 'Live HTTP budget exhausted before sending the next request');
  run.liveAttempts++;
  run.note('provider.authorized', { attempt: run.liveAttempts, pending: target.filter(r => r.status === 'pending').map(r => r.id) });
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
  check(!messages.some(m => m.senderId === run.bots.egg), 'EggBot publicly replied to a lookup');
  await usage(run);
  run.last = { sessions: sessions.map(({ id, engine, status }) => ({ id, engine, status })),
    messages: messages.map(m => [m.senderId, m.id]), conversations: conversations.map(c => [c.id, c.status]) };
  return { messages, conversations };
}
export async function settled(run) {
  const { messages, conversations } = await snapshot(run);
  if (run.jobs.some(j => !j.delivery)) return false;
  for (const j of run.jobs) {
    check(j.starts.length === j.expect.engine_starts, 'Wrong engine start count for ' + j.alias);
    if (j.dispatch) {
      if (!j.terminal || !j.call.wait_refs?.length || j.call.wait_refs.some(w => !['processed','inline'].includes(w.status))) return false;
      check(j.call.status === j.expect.session_status && j.sessionState === j.expect.session_status &&
        j.session.origin_message_id === j.messageId, 'Unfinished session ' + j.alias);
    }
    if (j.expect.file) {
      const file = await run.api.get('/workspaces/' + apiId(run.rooms[j.room].workspaceId) + '?path=' + apiId(j.expect.file.path));
      check(file.content === j.expect.file.content, 'Read-only file changed: ' + j.expect.file.path);
    }
    for (const bot of ['lead','egg']) if (!run.live(bot,'fast_read')) check(j.hits.has(bot + '.fast_read'), 'Missing required fast-read stage for ' + bot + '/' + j.alias);
    if (!run.live('lead','conversation')) {
      check(j.hits.has('dispatch') && j.hits.has(j.dispatch ? 'receipt.send' : 'tool.rejected'), 'Uncovered scripted stage for ' + j.alias);
    }
    if (j.pi_read && !run.live('lead','pi_session')) check(j.hits.has('pi.read') && j.hits.has('pi.result'), 'Missing Pi file read');
    if (j.on_input) check(j.engineInputCall && j.engineInputCall === j.userInputCall, 'Engine did not receive the user input call for ' + j.alias);
    const relevant = messages.filter(m => m.id === j.messageId || m.id === j.delivery.id);
    for (const message of relevant) {
      const { deliveries } = await run.api.get('/events/' + apiId(message.id) + '/deliveries');
      const expected = message.senderId === 'user' ? Object.values(run.bots) : [];
      if (expected.some(bot => !deliveries.some(d => d.bot_id === bot)) || deliveries.some(d => d.status !== 'processed')) return false;
    }
  }
  if (conversations.some(c => !['idle','completed'].includes(c.status))) return false;
  if (run.usage.some(r => r.status === 'pending')) return false;
  return true;
}

export async function liveActions(run) {
  const target = run.bots[run.opt.bot], tools = [], messages = [], inbox = [];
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
