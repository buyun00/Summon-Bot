import { facts, tool } from '../protocol.mjs';
import { pages } from '../gateway-client.mjs';
import { usageRows } from '../observe.mjs';
import { requireThat } from '../scenarios.mjs';
import { receiptText, roomHistory, routeInputs, say, toolResult } from './room-inputs.mjs';

const task = '请把 subject.txt 的卷号与 shelf.txt 的架位合成一条编目记录，由 Pi 处理后发回。';
export async function scriptModel(run, { bot, purpose, request }) {
  if (bot !== 'lead') return;
  if (purpose === 'fast_read') return routeInputs(run, request, msg => msg.senderId === 'user' && msg.content === task);
  const fs = facts(request.messages);
  if (purpose === 'pi_session') {
    const ws = fs.findLast(f => f.type === 'session_resources')?.workspace;
    requireThat(ws?.id === run.rooms.desk.workspaceId, 'behavior', 'Pi invoked with a different workspace');
    if (!run.subjectCall) {
      const response = tool('read', { ref: ws, path: 'subject.txt' }, request);
      run.subjectCall = response.callId;
      return response;
    }
    if (!run.shelfCall) {
      const actual = toolResult(request, run.subjectCall, 'read').match(/卷号\s+([A-Z]+-\d+)/u)?.[1];
      requireThat(actual, 'behavior', 'Missing volume number in Pi first read');
      run.volume = actual;
      const response = tool('read', { ref: ws, path: 'shelf.txt' }, request);
      run.shelfCall = response.callId;
      return response;
    }
    const shelf = toolResult(request, run.shelfCall, 'read').match(/架位\s+([A-Z]+-\d+)/u)?.[1];
    requireThat(shelf, 'behavior', 'Missing shelf code in Pi second read');
    return { text: '档案索引 ' + run.volume + '/' + shelf };
  }
  if (purpose !== 'conversation') return;
  const receipt = fs.findLast(f => f.type === 'call_result' && f.target?.kind === 'session' && f.status === 'completed');
  if (receipt && !run.postedReceipt) {
    const key = receiptText(receipt)?.match(/([A-Z]+-\d+\/[A-Z]+-\d+)/u)?.[1];
    requireThat(key, 'behavior', 'The Pi result did not reach the lead model with both codes');
    run.postedReceipt = receipt;
    return say(request, '档案索引 ' + key);
  }
  if (!run.piDispatch && fs.some(f => f.type === 'current_room_inputs')) {
    run.piDispatch = true;
    return tool('open_session', { engine: 'pi', access: 'read', input: '分别读取 subject.txt 和 shelf.txt 后合成卷号/架位。', end_turn: true }, request);
  }
  return { text: '已处理该项编目。' };
}

export async function execute(run, { expect, until }) {
  const { api, rooms, bots } = run;
  const room = rooms.desk.id;
  const post = await api.post('/rooms/' + room + '/messages', { clientId: 'index-card', text: task });
  const messages = await until('lead publishes the two-file index from a real Pi receipt', async () => {
    const rows = await roomHistory(api, room);
    return rows.some(m => m.senderId === bots.lead && m.content === '档案索引 MS-731/T-29') && rows;
  });
  const session = run.postedReceipt?.target?.id;
  const detail = await api.get('/executions/session/' + session);
  const entries = await pages(api, '/executions/session/' + session + '?limit=100', 'messages');
  const results = entries.map(e => e.message).filter(m => m.role === 'toolResult' && m.toolName === 'read' && !m.isError);
  for (const [path, body] of Object.entries(rooms.desk.files)) {
    const calls = entries.flatMap(e => e.message.role === 'assistant' ? e.message.content : [])
      .filter(p => p.type === 'toolCall' && p.name === 'read' && p.arguments.path === path);
    expect('07.02 Pi read real file ' + path + ' and consumed that call result once', calls.length === 1 &&
      results.some(m => m.toolCallId === calls[0].id && m.details?.content === body), { session, calls: calls.map(c => c.id) });
  }
  const rows = await usageRows(api);
  const delivery = messages.filter(m => m.senderId === bots.lead && m.content === '档案索引 MS-731/T-29');
  const call = await api.get('/calls/' + delivery[0].callId);
  const listed = (await pages(api, '/executions?room=' + room)).find(e => e.kind === 'session' && e.id === session);
  expect('07.02 Pi session reached terminal state in the original room for the original user message',
    listed?.engine === 'pi' && listed.origin_message_id === post.message.id && listed.origin_room?.id === room &&
    listed.status === 'completed' && detail.id === session, { session, engine: listed?.engine, status: listed?.status,
      origin: listed?.origin_message_id, expectedOrigin: post.message.id, room: listed?.origin_room, detailId: detail.id });
  expect('07.02 public send links to the same terminal event seen by the lead', delivery.length === 1 &&
    call.source_event_ids?.includes(run.postedReceipt.result_ref.id), { send: call.id, sourceEvents: call.source_event_ids,
      receipt: run.postedReceipt.result_ref.id, publicMessages: delivery.map(m => m.id) });
  const piUsage = rows.filter(r => r.purpose === 'pi_session');
  expect('07.02 usage ledger records successful Pi inference for this lead and room',
    piUsage.some(r => r.botId === bots.lead && r.roomId === room && r.status === 'succeeded'), { expectedBot: bots.lead,
      expectedRoom: room, requests: piUsage.map(({ id, botId, roomId, status }) => ({ id, botId, roomId, status })) });
}
