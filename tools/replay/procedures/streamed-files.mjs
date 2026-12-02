import { content, facts, tool } from '../protocol.mjs';
import { pages } from '../gateway-client.mjs';
import { usageRows } from '../observe.mjs';
import { roomHistory, routeInputs, say } from './room-inputs.mjs';

const editions = [['spring.txt', '春季目录 SPR-41'], ['winter.txt', '冬季目录 WIN-86']];
const initialText = '请保存本次编目材料。', retryText = '请重新保存同一份编目材料。';

function saveCall(request, room, [path, text]) {
  return tool('save_file', { space: { kind: 'room', id: room }, path, content_or_source: text }, request);
}

function framesFor(calls, interleaved) {
  const chunks = calls.map((c, index) => {
    const json = JSON.stringify(c.args);
    // Split inside the UTF-8 text value. Neither prefix is a complete tool invocation.
    const cut = json.indexOf(c.args.content_or_source) + 2;
    return [
      { index, id: c.callId, type: 'function', function: { name: c.tool, arguments: '' } },
      { index, function: { arguments: json.slice(0, cut) } }, { index, function: { arguments: json.slice(cut) } },
    ];
  });
  const parts = interleaved ? [chunks[0][0], chunks[0][1], chunks[1][0], chunks[1][1], chunks[0][2], chunks[1][2]] : chunks.flat();
  return [{ delta: { role: 'assistant', content: '正在' } }, { delta: { content: '归档。' } },
    ...parts.map(call => ({ delta: { tool_calls: [call] } })),
    { delta: {}, finish_reason: 'tool_calls', usage: { prompt_tokens: 36, completion_tokens: 20, total_tokens: 56 } }];
}

function observedCalls(request, calls) {
  const messages = request.messages;
  return calls.map(({ callId }) => {
    const issued = messages.filter(m => m.role === 'assistant').flatMap(m => m.tool_calls || []).find(c => c.id === callId);
    const returned = messages.findLast(m => m.role === 'tool' && m.tool_call_id === callId);
    const json = text => { try { return JSON.parse(text); } catch { return null; } };
    const args = json(issued?.function?.arguments), result = returned && json(content(returned).join('\n'));
    return { callId, name: issued?.function?.name, args, file: result?.ref?.id, path: result?.path, revision: result?.revision };
  });
}

export async function scriptModel(run, { bot, purpose, request }) {
  if (bot !== 'lead') return;
  if (purpose === 'fast_read') return routeInputs(run, request, msg => msg.senderId === 'user' && [initialText, retryText].includes(msg.content));
  if (purpose !== 'conversation') return;
  if (run.writes?.length && !run.feedback && request.messages.some(m => m.role === 'tool' && run.writes.some(c => c.callId === m.tool_call_id))) {
    run.feedback = observedCalls(request, run.writes);
    run.note('stream.tool_results', { results: run.feedback });
    if (run.feedback.every(f => f.path && f.file)) return say(request, '已归档 ' + run.feedback.map(f => f.path).join('、'));
    return { text: '缺少完整的归档回执。' };
  }
  const current = facts(request.messages).findLast(f => f.type === 'current_room_inputs');
  if (current?.room !== run.rooms.desk.id || !current.message_ids?.length) return { text: '已阅。' };
  const sources = await Promise.all(current.message_ids.map(id => run.api.get('/events/' + encodeURIComponent(id))));
  const retry = sources.some(m => m.clientId === 'catalogue-retry');
  const first = sources.some(m => m.clientId === 'catalogue-original');
  if (!first && !retry) return { text: '已阅。' };
  if (run.spec.id === 'stream-cutoff' && !retry) {
    if (run.breakCall) return { text: '等待用户重试归档。' };
    const c = saveCall(request, current.room, editions[0]);
    run.breakCall = c.callId;
    const args = JSON.stringify(c.args);
    const prefix = args.slice(0, args.indexOf(c.args.content_or_source) + 2);
    run.note('stream.cutoff', { call: c.callId, characters: prefix.length, completeCharacters: args.length });
    return { frames: [{ delta: { role: 'assistant' } }, { delta: { tool_calls: [
      { index: 0, id: c.callId, type: 'function', function: { name: c.tool, arguments: prefix } },
    ] } }], end: 'disconnect' };
  }
  if (run.writes) return { text: '本次应答已结束。' };
  run.writes = (retry ? editions.slice(0, 1) : editions).map(record => saveCall(request, current.room, record));
  const mixed = run.spec.id === 'stream-interleaved';
  run.note('stream.complete_response', { order: mixed ? 'interleaved' : 'ordered', calls: run.writes.map(c => c.callId) });
  return { frames: framesFor(run.writes, mixed), end: 'done' };
}

export async function execute(run, { expect, until }) {
  const room = run.rooms.desk.id, cutoff = run.spec.id === 'stream-cutoff';
  const post = (clientId, text) => run.api.post('/rooms/' + room + '/messages', { clientId, text });
  const files = () => pages(run.api, '/files?room=' + room);
  async function terminalLead(messageId) {
    const { deliveries } = await run.api.get('/events/' + messageId + '/deliveries');
    const runs = deliveries.find(d => d.bot_id === run.bots.lead)?.runs || [];
    return runs.find(r => ['completed', 'failed', 'interrupted', 'stopped', 'unknown'].includes(r.state));
  }
  let source = await post('catalogue-original', initialText);
  if (cutoff) {
    await until('SDK has finished the truncated response', async () => run.breakCall && (await usageRows(run.api))
      .some(r => r.botId === run.bots.lead && r.purpose === 'conversation' && r.roomId === room &&
        !run.baseline.has(r.id) && r.status !== 'pending'));
    const original = await until('the original lead turn settles before admitting a new user retry', () => terminalLead(source.message.id));
    const initial = await files();
    expect('05.05 interrupted tool arguments do not create any room file before the user retries',
      initial.length === 0, { cutCall: run.breakCall, run: original, paths: initial.map(f => f.path) });
    source = await post('catalogue-retry', retryText);
  }
  const wanted = cutoff ? editions.slice(0, 1) : editions;
  const report = await until('real SDK processes the completed tool response', async () => {
    if (run.feedback) return { feedback: run.feedback };
    if (!run.writes) return false;
    return (await terminalLead(source.message.id)) && { feedback: run.feedback || [] };
  });
  const actual = await files();
  expect('Distinct tool results return with the original IDs, intact arguments and their own stored files',
    report.feedback.length === wanted.length && new Set(report.feedback.map(f => f.file)).size === wanted.length &&
    report.feedback.every((f, i) => f.callId === run.writes[i].callId && f.name === 'save_file' && f.args?.space?.id === room &&
      f.args.path === wanted[i][0] && f.args.content_or_source === wanted[i][1] && f.path === wanted[i][0] && f.revision === 1 &&
      actual.some(a => a.id === f.file && a.path === f.path)),
    { expected: run.writes.map(c => c.callId), feedback: report.feedback, files: actual.map(({ id, path, revision }) => ({ id, path, revision })) });
  expect('Only the requested number of files is visible', actual.length === wanted.length, { files: actual.length });
  for (const [i, [path, body]] of wanted.entries()) {
    const f = await run.api.get('/files/' + report.feedback[i].file);
    expect('One complete write to ' + path + ' belongs to the original room and Bot', f.content === body &&
      f.revision === 1 && f.author?.id === run.bots.lead && f.space?.id === room, { file: f.id, revision: f.revision });
  }
  const text = '已归档 ' + wanted.map(([path]) => path).join('、');
  const sent = await until('user sees the names taken from the real tool results', async () =>
    (await roomHistory(run.api, room)).find(m => m.senderId === run.bots.lead && m.content === text));
  const send = await run.api.get('/calls/' + sent.callId);
  expect('Published outcome links to the completed request', send.source_event_ids.includes(source.message.id) &&
    (!cutoff || run.breakCall !== run.writes[0].callId), { message: sent.id, origin: source.message.id, call: sent.callId });
}
