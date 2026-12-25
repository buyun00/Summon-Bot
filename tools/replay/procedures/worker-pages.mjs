import { isDeepStrictEqual } from 'node:util';
import { requireThat } from '../scenarios.mjs';

const native = 'synthetic-worker-721';

export function scriptEngine(run, { start, worker }) {
  requireThat(start?.callId && worker && !worker.error, 'behavior', 'Worker could not use its read-only channel: ' +
    (worker?.error || 'missing start or channel'));
  run.turns.push({ call: start.callId, resumed: start.sessionId === native, sandbox: start.sandbox, ...worker });
  run.note('worker.page', { call: start.callId, offset: worker.offset, returned: worker.lastFile });
  return [{ type: 'session', sessionId: native }, { type: 'result', text: '回查完成', confirmed: true },
    { type: 'outcome', status: 'completed', reported_model: 'fixture-model', reported_effort: 'medium' }];
}

export async function execute(run, { expect, until, http, pauseChatBots }) {
  const { rooms, api, bots } = run;
  const room = rooms.desk;
  run.turns = [];
  const originals = [];
  const correction = '改用第十三份文件核对。';
  const path = '/rooms/' + room.id;
  await pauseChatBots();
  for (let n = 1; n <= 18; n++) {
    const text = n === 6 ? correction : '合成需求第 ' + n + ' 条';
    const posted = await api.post(path + '/messages', { text, clientId: 'brief-' + n });
    originals.push(posted.message.id);
  }
  const task = await api.post(path + '/tasks', { title: '核实原件', intent: 'inquiry', owner: bots.lead,
    origin_message_id: originals[0] });
  const resource_refs = Array.from({ length: 13 }, (_, i) =>
    ({ kind: 'workspace_file', workspace_id: room.workspaceId, path: 'p' + (i + 1) + '.txt' }));
  const work = await api.post('/executions', { engine: 'codex', space: { kind: 'room', id: room.id },
    task_id: task.id, origin_message_id: originals[0], access: 'read', sandbox: 'read-only', workspace: room.workspaceId, resource_refs,
    input: '核对第 3 条要求与第 13 个文件。' });
  const completed = turn => until('worker turn ' + turn + ' delivers a terminal result', async () => {
    const s = await api.get('/executions/session/' + work.target.id);
    return run.turns.length >= turn && s.status === 'completed' && s.can_continue;
  });
  await completed(1);
  const more = await api.post('/executions/input', { target: work.target, kind: 'next', input: '请再核对分页资料。' });
  await completed(2);
  expect('The second call resumes the same native worker', run.turns.length === 2 &&
    run.turns[0].call === work.call_id && !run.turns[0].resumed && run.turns[1].call === more.call_id &&
    run.turns[1].resumed && more.call_id !== work.call_id);
  for (const [index, turn] of run.turns.entries()) {
    expect('Turn ' + (index + 1) + ' honors the explicit read-only sandbox', turn.sandbox === 'read-only');
    expect('Turn ' + (index + 1) + ' keeps all originals in order, including the correction',
      turn.originalCount === originals.length && turn.truncated === false && turn.origin === originals[0] &&
      turn.sixthText === correction && isDeepStrictEqual(turn.originalIds, originals));
    expect('Turn ' + (index + 1) + ' reads the third original through the paged worker channel',
      turn.pageSize === 1 && turn.nextMessage === 3 && turn.middle === originals[2] &&
      turn.version === task.goal_revision);
    expect('Turn ' + (index + 1) + ' reads the actual thirteenth workspace file',
      turn.batch === 12 && turn.total === 13 && turn.offset === 12 && turn.lastFile === 'p13.txt' && turn.marker === 'PAGE-813');
  }
  await api.post(path + '/tasks/' + task.id, { active_constraints: ['范围已改变，仅做摘录'] });
  const revised = await http('POST', '/executions/input', { target: work.target, kind: 'next',
    expected_goal_revision: task.goal_revision, input: '沿用原范围' });
  const staleNotice = Array.isArray(revised.body?.proposal_notices)
    && revised.body.proposal_notices.some(n => n.code === 'goal_revision_stale' && n.expected_goal_revision === task.goal_revision);
  expect('A stale revision surfaces a soft notice instead of hard-blocking execution', revised.status === 200 && staleNotice);
}
