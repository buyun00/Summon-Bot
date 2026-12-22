export async function execute({ api, rooms, opt }, { expect, pauseChatBots }) {
  if (opt.mode === 'scripted') await pauseChatBots();
  const path = '/rooms/' + rooms.desk.id + '/messages';
  const posted = [];
  async function send(clientId, text) {
    const result = await api.post(path, { clientId, text });
    posted.push(result.message);
    return result;
  }
  const repeated = '收录春季样本。';
  const first = await send('catalog-1', repeated);
  const second = await send('catalog-2', repeated);
  const readback = await Promise.all([first, second].map(m =>
    api.get(path + '/receipt?clientId=' + encodeURIComponent(m.message.clientId))));
  const initial = (await api.get(path)).messages;
  expect('03.02 identical text with distinct client IDs survives in history and each saved receipt',
    first.message.id !== second.message.id && first.call_id !== second.call_id &&
    initial.filter(m => m.senderId === 'user' && m.content === repeated).length === 2 &&
    readback.every((r, i) => r.message.id === posted[i].id && r.message.callId === [first, second][i].call_id &&
      r.message.clientId === posted[i].clientId && r.message.content === repeated), { ids: posted.map(m => m.id) });

  await send('catalog-3', '翻页边界前 P-03');
  await send('catalog-4', '翻页边界后 P-04');
  await send('catalog-5', '第一页末 P-05');
  const known = posted.map(m => m.id);
  let page = await api.get(path + '?limit=2');
  expect('03.08 newest page establishes a real cursor', Boolean(page.cursor) && page.messages.some(m => m.id === known.at(-1)));
  const afterPage = await send('catalog-6', '翻页中途新增 P-06');
  const seen = [...page.messages];
  const cursors = new Set();
  while (page.cursor) {
    expect('03.08 history cursor advances', !cursors.has(page.cursor), { cursor: page.cursor });
    cursors.add(page.cursor);
    page = await api.get(path + '?limit=2&cursor=' + encodeURIComponent(page.cursor));
    seen.unshift(...page.messages);
  }
  const allIds = seen.map(m => m.id);
  const userIds = seen.filter(m => m.senderId === 'user').map(m => m.id);
  expect('03.08 stable history traversal returns each original ID once in order, excluding the later arrival',
    new Set(allIds).size === allIds.length && JSON.stringify(userIds) === JSON.stringify(known), { expected: known, actual: userIds });
  const latest = (await api.get(path + '?limit=100')).messages.filter(m => m.senderId === 'user');
  expect('03.08 returning to latest discovers the new message and keeps both boundary records',
    JSON.stringify(latest.map(m => m.id)) === JSON.stringify([...known, afterPage.message.id]));
}
