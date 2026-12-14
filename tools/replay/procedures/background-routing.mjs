import { content, facts } from '../protocol.mjs';
import { dreamInput } from '../scripted-background.mjs';
import { usageRows } from '../observe.mjs';
import { requireThat } from '../scenarios.mjs';

export function scriptEngine(run, { start, input, startCall }) {
  if (start) {
    run.observedCall = start.callId;
    return [{ type: 'progress', text: '核对校样得到进度编号 SCAN-382' },
      { type: 'request', id: 'release', kind: 'question', text: '可以结束本次核对吗？' }];
  }
  requireThat(startCall === run.observedCall && input?.requestId === 'release', 'behavior', 'Unexpected observer engine input');
  return [{ type: 'result', text: '校样归档完毕', confirmed: true }, { type: 'outcome', status: 'completed' }];
}

export function scriptModel(run, { bot, purpose, request }) {
  if (bot !== 'global') {
    if (purpose === 'conversation') return { text: '已阅。' };
    return;
  }
  const userText = request.messages.filter(m => m.role === 'user').flatMap(content);
  if (purpose === 'task_observer') {
    const anchor = facts(request.messages).find(f => f.type === 'room_observer_anchor');
    const signal = userText.map(t => t.match(/进度编号 (SCAN-\d+)/u)?.[1]).find(Boolean);
    if (!signal) return;
    const shortId = userText.join('\n').match(/^- (\S{8})\([^)]+\) 校样核对(?: ::|$)/mu)?.[1];
    requireThat(shortId && anchor?.room_name === run.rooms.desk.title, 'behavior', 'Room anchor or target goal missing');
    run.observedInput = { room: anchor.room_name, task: shortId, code: signal };
    run.note('observer.input', run.observedInput);
    return { text: JSON.stringify({ panel_updates: [{ task_id: shortId, worth_showing: true, live_summary: '核对进度 ' + signal,
      milestone: '收到校样进度 ' + signal }], alert: null }) };
  }
  if (purpose === 'room_dream') {
    const payload = dreamInput(request);
    requireThat(payload, 'behavior', 'Room dream request lacks room and history');
    const old = payload.new_messages.join('\n');
    const code = old.match(/起始藏品号 (ARCH-\d+)/u)?.[1];
    requireThat(code, 'behavior', 'The original catalogue identifier is missing from the room dream input');
    run.dreamInput = { room: payload.room.short_id, trigger: payload.trigger, code, count: payload.new_messages.length,
      includesTail: old.includes('TAIL-519'), includesOther: old.includes('OTHER-774') };
    run.note('dream.input', run.dreamInput);
    return { text: JSON.stringify({ memory_ops: [{ op: 'add', section: 'open_loops', text: '起始藏品号 ' + code }], host_profile_append: [],
      knowledge_updates: [{ path: 'replay-catalogue.md', summary: '校对后的藏品号', content: '归档依据 ' + code }] }) };
  }
}

async function ledger(run, { expect, until }, purpose, actor, sessionId) {
  const room = run.rooms.desk.id;
  const rows = await until('background usage commits the selected synthetic request', async () => {
    const found = (await usageRows(run.api)).filter(r => !run.baseline.has(r.id) && r.purpose === purpose);
    return found.some(r => r.sessionId === sessionId && r.status === 'succeeded') && found;
  });
  expect('Every request for ' + purpose + ' belongs to its own actor, room, session and scripted connection',
    rows.every(r => r.botId === actor && r.roomId === room && r.sessionId === sessionId &&
      r.connectionId === run.globalBindings[purpose] && r.runId) && run.liveAttempts === 0,
    { purpose, requests: rows.map(({ id, botId, roomId, sessionId, runId, connectionId, status }) =>
      ({ id, botId, roomId, sessionId, runId, connectionId, status })), providerAttempts: run.liveAttempts });
}

async function observeTask(run, controls) {
  const { api, rooms, bots } = run, room = rooms.desk.id;
  const path = '/rooms/' + room, { expect, until } = controls;
  const source = await api.post(path + '/messages', { clientId: 'proof-task', text: '请核对本室的校样进度。' });
  const makeTask = title => api.post(path + '/tasks', { title, origin_message_id: source.message.id, intent: 'inquiry', owner: bots.lead });
  const target = await makeTask('校样核对');
  const other = await makeTask('次日盘点');
  const work = await api.post('/executions', { engine: 'codex', access: 'read', space: { kind: 'room', id: room },
    workspace: rooms.desk.workspaceId, task_id: target.id, origin_message_id: source.message.id, input: '核对并等待归档确认。' });
  const panel = await until('observer publishes the code from engine progress on the task panel', async () => {
    const tasks = (await api.get(path)).tasks;
    return tasks.find(t => t.id === target.id)?.live_summary === '核对进度 SCAN-382' && tasks;
  });
  const shown = panel.find(t => t.id === target.id), neighbor = panel.find(t => t.id === other.id);
  expect('Observer receives the linked task anchor and only that panel shows the engine progress code',
    target.id !== other.id && run.observedInput?.room === rooms.desk.title && run.observedInput?.task === target.id.slice(0, 8) &&
    run.observedInput?.code === 'SCAN-382' && run.observedCall === work.call_id &&
    shown.milestones.some(m => m.text === '收到校样进度 SCAN-382') && neighbor && !JSON.stringify(neighbor).includes('SCAN-382'),
    { work: work.call_id, session: work.target.id, room, task: target.id, otherTask: other.id });
  await ledger(run, controls, 'task_observer', 'platform-observer', 'room-observer:' + room);
  await api.post('/executions/input', { kind: 'reply', target: work.target, request_id: 'release', input: '可以归档' });
  await until('observed work completes after user releases the request', async () =>
    (await api.get('/executions/session/' + work.target.id)).status === 'completed');
}

async function observeDream(run, controls) {
  const { api, rooms } = run, { expect, until, http } = controls;
  await controls.pauseChatBots();
  const post = (room, clientId, text) => api.post('/rooms/' + room.id + '/messages', { clientId, text });
  await post(rooms.other, 'neighbor', '邻室盘点号 OTHER-774');
  // Keep a 15-message tail. One prefix must exceed the busy watermark yet fit one dream batch.
  const page = '这是一页已校对的合成馆藏记录。'.repeat(1040).slice(0, 15000);
  for (let i = 0; i < 16; i++) {
    await post(rooms.desk, 'catalogue-' + i, (i === 0 ? '起始藏品号 ARCH-208。' : '') + '编目页 ' + i + '\n' + page);
  }
  for (let i = 0; i < 15; i++) await post(rooms.desk, 'recent-' + i, '近期校样 TAIL-519，第 ' + i + ' 页。');
  const record = await until('room dream publishes a document based on its actual historical input', async () => {
    const res = await http('GET', '/knowledge/file?path=replay-catalogue.md');
    return res.status === 200 && res.body;
  });
  const seen = run.dreamInput;
  expect('Dreamer receives the original room history and publishes the code while preserving the live tail and room boundary',
    seen?.room?.length >= 8 && rooms.desk.id.replaceAll('-', '').startsWith(seen.room) &&
    seen.trigger === 'busy_watermark' && seen.code === 'ARCH-208' &&
    seen.count > 0 && !seen.includesTail && !seen.includesOther && record.content.includes('归档依据 ARCH-208'),
    { ...seen, knowledgePath: 'replay-catalogue.md' });
  await ledger(run, controls, 'room_dream', 'platform-dreamer', 'room-dream:' + rooms.desk.id);
}

export async function execute(run, controls) {
  if (run.spec.id === 'observer-routing') return observeTask(run, controls);
  return observeDream(run, controls);
}
