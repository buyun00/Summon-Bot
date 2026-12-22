export async function execute({ api, rooms, bots, opt }, { expect, pauseChatBots }) {
  if (opt.mode === 'scripted') await pauseChatBots();
  const path = '/rooms/' + rooms.desk.id;
  const ask = await api.post(path + '/messages', { text: '核对春季目录的版本。', clientId: 'spring-inquiry' });
  const change = await api.post(path + '/messages', { text: '编排冬季目录的序号。', clientId: 'winter-execute' });
  async function create(title, source, intent, step) {
    return api.post(path + '/tasks', { title, origin_message_id: source.message.id,
      intent, owner: bots.lead, steps: [{ id: step, title, status: 'in_progress', owner: bots.lead }] });
  }
  const first = await create('核对目录', ask, 'inquiry', 'check');
  const second = await create('编排目录', change, 'execute', 'arrange');
  const tasks = async () => (await api.get(path)).tasks;
  const read = async id => (await tasks()).find(t => t.id === id);
  const a = await read(first.id);
  const b = await read(second.id);
  expect('06.01 each task retains distinct intention, source message and the assigned lead', first.id !== second.id &&
    a?.intent === 'inquiry' && b?.intent === 'execute' && a.owner_bot_id === bots.lead && b.owner_bot_id === bots.lead &&
    a.origin_message_id === ask.message.id && b.origin_message_id === change.message.id, { first: a?.id, second: b?.id });
  const update = (task, body) => api.post(path + '/tasks/' + task.id, body);
  await update(first, { status: 'waiting', waiting_reason: '等待原始清样', step_updates: [{ id: 'check', status: 'waiting', note: '待考 A' }] });
  const untouched = await read(second.id);
  expect('06.03 first update leaves the other task revision and step untouched',
    untouched.revision === b.revision && untouched.steps[0].id === 'arrange' && untouched.steps[0].status === 'in_progress');
  await update(second, { live_summary: '冬季目录已编排 B-27', step_updates: [{ id: 'arrange', status: 'done', note: '定稿 B-27' }], status: 'completed' });
  const waiting = await read(first.id);
  const done = await read(second.id);
  expect('06.03 interleaved follow-up changes only its named task and preserves both source IDs',
    waiting.status === 'waiting' && waiting.waiting_reason === '等待原始清样' && waiting.steps[0].note === '待考 A' &&
    done.status === 'completed' && done.steps[0].note === '定稿 B-27' && done.live_summary.includes('B-27') &&
    waiting.origin_message_id === ask.message.id && done.origin_message_id === change.message.id);
  const receipt = await update(first, { action: 'stop' });
  const terminal = await tasks();
  const stopped = terminal.find(t => t.id === first.id);
  const delivered = terminal.find(t => t.id === second.id);
  expect('06.06 the user stop removes only the waiting task from the receipt and refreshed panel',
    receipt.room_id === rooms.desk.id && receipt.cancelled_task_ids?.length === 1 &&
    receipt.cancelled_task_ids[0] === first.id && !stopped && !waiting.alert &&
    !waiting.milestones.some(m => m.kind === 'done') &&
    receipt.work_state.tasks.every(t => t.id !== first.id) &&
    receipt.work_state.tasks.some(t => t.id === second.id && t.status === 'completed'),
    { cancelled: receipt.cancelled_task_ids, remaining: terminal.map(t => t.id) });
  expect('06.06 completion stays attributed to the original task with its own milestone',
    delivered?.status === 'completed' && delivered.updated_by?.id === 'user' &&
    delivered.revision === done.revision && delivered.owner_bot_id === bots.lead &&
    delivered.milestones.some(m => m.kind === 'done' && m.text.includes('编排目录')), { completed: delivered?.id });
}
