export async function execute({ spec, api, rooms, bots }, { expect, pauseChatBots }) {
  await pauseChatBots();
  const room = rooms.work.id;
  const path = '/rooms/' + room;
  const source = await api.post(path + '/messages', { text: '首屏保留标题 A-721，先用单色。', clientId: 'brief-721' });
  const task = await api.post(path + '/tasks', { title: '首屏草图', intent: 'execute', owner: bots.lead,
    origin_message_id: source.message.id, active_constraints: ['保留标题 A-721', '使用单色'] });
  const update = body => api.post(path + '/tasks/' + task.id, body);
  const readTask = async () => (await api.get(path)).tasks.find(t => t.id === task.id);
  const cases = async id => (await api.get('/cognition/overview?room=' + id)).work_cases.filter(c => c.goal_id === task.id);
  if (spec.id === 'constraint-reset') {
    const before = await readTask();
    expect('The authoritative task has concrete instructions before the reset',
      before?.id === task.id && before.active_constraints?.length === 2 &&
      before.original_request_snapshot?.message_id === source.message.id);
    const cleared = await update({ active_constraints: [] });
    const repeat = await update({ active_constraints: [] });
    const done = await update({ status: 'completed' });
    expect('Clearing constraints revises the goal once and survives later updates',
      cleared.goal_revision === task.goal_revision + 1 && [cleared, repeat, done].every(t =>
        t.goal_revision === cleared.goal_revision && t.active_constraints?.length === 0));
    const storedTask = await readTask();
    const archived = (await cases(room))[0];
    expect('The authoritative task and linked work case preserve the historical request without reviving cleared constraints',
      storedTask?.id === task.id && storedTask.original_request_snapshot?.message_id === source.message.id &&
      storedTask.goal_revision === done.goal_revision && storedTask.active_constraints?.length === 0 &&
      archived?.goal_id === task.id && archived.original_request_snapshot?.message_id === source.message.id &&
      archived.goal_revision === done.goal_revision && archived.terminal_status === 'completed' &&
      !archived.active_constraints?.length,
      { task: task.id, goal_revision: done.goal_revision, task_constraints: storedTask?.active_constraints?.length,
        archived_constraints: archived?.active_constraints?.length });
    return;
  }
  await update({ active_constraints: ['保留标题 A-721', '允许双色'] });
  const done = await update({ status: 'completed', live_summary: '已交付双色方案' });
  const storedTask = await readTask();
  const history = await cases(room);
  const result = history[0];
  expect('Revisions keep one authoritative task, one linked work case, the actual user source and the final scope',
    storedTask?.id === task.id && storedTask.original_request_snapshot?.message_id === source.message.id &&
    storedTask.original_request_snapshot.text.includes('A-721') &&
    storedTask.goal_revision === done.goal_revision && done.goal_revision === 2 &&
    storedTask.active_constraints.map(c => c.text).join('/') === '保留标题 A-721/允许双色' &&
    history.length === 1 && result?.goal_id === task.id &&
    result.original_request_snapshot?.message_id === source.message.id && result.original_request_snapshot.text.includes('A-721') &&
    result.goal_revision === done.goal_revision && result.active_constraints === undefined);
  const feedback = result.user_feedback || [];
  expect('Changing scope is evidence of correction. Delivery alone cannot prove preference',
    result.terminal_status === 'completed' && result.usability_status === 'delivered' &&
    feedback.some(f => f.aspect === 'scope' && f.polarity === 'correction') &&
    feedback.some(f => f.source_kind === 'engine_receipt' && f.polarity === 'unknown') &&
    !feedback.some(f => f.polarity === 'positive'));
  expect('The unrelated room has no copy of the work case', (await cases(rooms.other.id)).length === 0);
}
