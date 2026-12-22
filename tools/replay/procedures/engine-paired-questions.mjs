import { requireThat } from '../scenarios.mjs';

export async function scriptEngine(run, { start, input, startCall }) {
  if (start) {
    run.workCall = start.callId;
    run.answers = [];
    return [{ type: 'request', id: 'period', kind: 'question', text: '选择哪一天？' },
      { type: 'request', id: 'dock', kind: 'question', text: '在哪个码头？' },
      { type: 'request', id: 'pass', kind: 'question', text: '需要哪个临时通行证？' }];
  }
  requireThat(startCall === run.workCall && input?.type === 'answer', 'behavior', 'Answer reached the wrong engine call');
  run.answers.push({ id: input.id, request: input.requestId, text: input.text });
  if (run.answers.length === 1) return [{ type: 'withdrawn', id: 'pass' }];
  return [{ type: 'result', text: run.answers.map(a => a.request + '=' + a.text).join(' '), confirmed: true },
    { type: 'outcome', status: 'completed' }];
}
export async function execute(run, { expect, http, until, pauseChatBots }) {
  if (run.opt.mode === 'scripted') await pauseChatBots();
  const { api, rooms } = run;
  const room = rooms.desk.id;
  const user = await api.post('/rooms/' + room + '/messages', { clientId: 'load-request', text: '核对装载日期和收货点。' });
  const work = await api.post('/executions', { engine: 'codex', input: '装载核对', access: 'read',
    space: { kind: 'room', id: room }, workspace: rooms.desk.workspaceId, origin_message_id: user.message.id });
  const path = '/executions/session/' + work.target.id;
  const pending = () => api.get(path);
  const reply = { target: work.target, kind: 'reply' };
  await until('both distinct input requests simultaneously pending in one session', async () => {
    const ids = (await pending()).pending_requests?.map(r => r.request_id) || [];
    return ['dock','period','pass'].every(id => ids.includes(id));
  });
  const missed = await http('POST', '/executions/input', { ...reply, input: '无目标' });
  expect('07.05 ambiguous reply is rejected before any engine input', missed.status === 409 && missed.body.code === 'request_not_found' &&
    run.answers.length === 0 && (await pending()).pending_requests.length === 3, { status: missed.status, session: work.target.id });
  const dock = await api.post('/executions/input', { ...reply, request_id: 'dock', input: '东码头' });
  await until('engine receives dock reply, only date remains', async () => {
    const p = (await pending()).pending_requests || [];
    return run.answers.length === 1 && p.length === 1 && p[0].request_id === 'period';
  });
  const late = await http('POST', '/executions/input', { ...reply, request_id: 'pass', input: '过期通行证' });
  const remaining = (await pending()).pending_requests || [];
  expect('07.05 withdrawn pass rejects late input while period remains answerable', late.status === 409 &&
    late.body?.code === 'request_not_found' && run.answers.length === 1 && remaining.length === 1 && remaining[0].request_id === 'period',
    { rejected: late.body?.code, remaining: remaining.map(q => q.request_id) });
  const date = await api.post('/executions/input', { ...reply, request_id: 'period', input: '周五' });
  const terminal = await until('original session completes with no pending questions', async () => {
    const s = await pending();
    return s.status === 'completed' && !s.pending_requests?.length && s;
  });
  const expected = [{ id: dock.call_id, request: 'dock', text: '东码头' }, { id: date.call_id, request: 'period', text: '周五' }];
  expect('07.05 both reversed answers reached their own request and input call in the original session',
    run.workCall === work.call_id && JSON.stringify(expected) === JSON.stringify(run.answers) &&
    terminal.origin_message_id === user.message.id && dock.target.id === work.target.id && date.target.id === work.target.id,
    { work: work.call_id, inputs: run.answers });
}
