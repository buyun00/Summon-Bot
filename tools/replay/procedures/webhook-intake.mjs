import { facts, tool } from '../protocol.mjs';
import { usageRows } from '../observe.mjs';

export function scriptModel(run, { bot, purpose, request }) {
  if (bot !== 'lead' || purpose !== 'conversation') return;
  const event = facts(request.messages).findLast(f => f.type === 'current_event' && f.event?.type === 'external.event')?.event;
  if (!event) return { text: '入站事件已处理。' };
  const ticket = event.payload?.ticket;
  if (!/^BOX-[0-9]+$/.test(ticket || '')) throw new Error('No ticket in the current external event');
  return tool('send', { message: { text: '受理箱号 ' + ticket, end_turn: true } }, request);
}

export async function execute(run, { expect, until }) {
  const { api, rooms, bots } = run;
  const history = async id => (await api.get('/rooms/' + id + '/messages')).messages;
  const hook = (room, name, mode) => api.post('/rooms/' + room + '/webhooks', { name, mode, push_apns: false,
    ...(mode === 'event' ? { bot_id: bots.lead } : {}) });
  async function post(hook, key, payload, token = hook.token) {
    const response = await fetch(new URL(hook.ingest_path, api.url), { method: 'POST', headers: {
      'content-type': 'application/json', 'x-webhook-token': token, 'x-idempotency-key': key,
    }, body: JSON.stringify(payload) });
    return { status: response.status, body: await response.json() };
  }
  const n = await hook(rooms.desk.id, '封箱通知', 'notify');
  const north = await hook(rooms.desk.id, '北票', 'event');
  const south = await hook(rooms.south.id, '南票', 'event');
  const before = new Set((await usageRows(api)).map(r => r.id));
  const notice = await post(n, 'notify-51', { text: 'NOTICE-51 归档' });
  const publicNotice = (await history(rooms.desk.id)).filter(m => m.content?.includes('NOTICE-51'));
  const recipients = await api.get('/events/' + encodeURIComponent(notice.body.message_id) + '/deliveries');
  const newUsage = (await usageRows(api)).filter(r => !before.has(r.id) && r.roomId === rooms.desk.id);
  const sessions = await api.get('/executions?room=' + rooms.desk.id);
  expect('11.01 notification creates one visible message with zero Bot deliveries, inference or sessions',
    notice.status === 200 && publicNotice.length === 1 && publicNotice[0].id === notice.body.message_id &&
    recipients.deliveries.length === 0 && newUsage.length === 0 && !sessions.items.some(e => e.kind === 'session'));

  const denied = await post(north, 'refused', { ticket: 'BOX-888' }, 'synthetic-wrong');
  const hookPath = '/rooms/' + rooms.desk.id + '/webhooks/' + north.webhook.id;
  const off = await api.request(hookPath, 'PATCH', { enabled: false, revision: north.webhook.revision });
  const disabled = await post(north, 'refused', { ticket: 'BOX-888' });
  expect('11.04 invalid and disabled senders have distinct failures', denied.status === 401 && denied.body.code === 'unauthorized' &&
    disabled.status === 403 && disabled.body.code === 'webhook_disabled');
  await api.request(hookPath, 'PATCH', { enabled: true, revision: off.webhook.revision });
  const one = await post(north, 'shared-box', { ticket: 'BOX-211' });
  const duplicate = await post(north, 'shared-box', { ticket: 'BOX-999' });
  const other = await post(south, 'shared-box', { ticket: 'BOX-502' });
  expect('11.03 idempotency at one ingress returns the first event identity; the second ingress gets its own event',
    one.status === 200 && !one.body.deduplicated && duplicate.status === 200 && duplicate.body.deduplicated &&
    duplicate.body.event_id === one.body.event_id && other.status === 200 && !other.body.deduplicated && other.body.event_id !== one.body.event_id,
    { north: one.body.event_id, duplicate: duplicate.body.event_id, south: other.body.event_id });
  for (const [received, config, room, ticket] of [[one, north, rooms.desk, 'BOX-211'], [other, south, rooms.south, 'BOX-502']]) {
    const id = received.body.event_id;
    const event = await api.get('/events/' + encodeURIComponent(id));
    const delivered = await until('external event processed and ticket published in source room', async () => {
      const { deliveries } = await api.get('/events/' + encodeURIComponent(id) + '/deliveries');
      const matches = (await history(room.id)).filter(m => m.senderId === bots.lead && m.content === '受理箱号 ' + ticket);
      return deliveries.some(d => d.bot_id === bots.lead && d.status === 'processed') && matches.length && matches;
    });
    const call = await api.get('/calls/' + encodeURIComponent(delivered[0].callId));
    expect('11.02 accepted event reaches target inbox and its actual send call exposes the ticket',
      event.webhook_id === config.webhook.id && event.source === 'local' && event.roomId === room.id && event.bot_id === bots.lead &&
      event.payload.ticket === ticket && delivered.length === 1 && call.source_event_ids?.includes(id),
      { event: id, room: room.id, public: delivered[0].id });
  }
  const all = [...await history(rooms.desk.id), ...await history(rooms.south.id)];
  expect('11.03 only the original payloads have a public effect, one in each correct room',
    ['BOX-211','BOX-502'].every(code => all.filter(m => m.senderId === bots.lead && m.content.includes(code)).length === 1) &&
    all.every(m => !m.content?.includes('BOX-999')));
  const logs = await api.get(hookPath + '/logs');
  expect('11.04 rejection made no business event and a re-enabled ingress accepted new work',
    !all.some(m => m.content?.includes('BOX-888')) && logs.items.some(l => l.error_code === 'webhook_disabled' && !l.result?.event_id) &&
    logs.items.some(l => l.result?.event_id === one.body.event_id));

  // Remove ordinary recipients in this isolated group to exercise the separate no-target branch.
  for (const id of [bots.lead, bots.egg]) {
    const bot = await api.get('/bots/' + id);
    await api.request('/bots/' + id, 'PATCH', { revision: bot.revision, enabled: false });
  }
  const none = await post(north, 'empty', { ticket: 'BOX-404' });
  expect('11.04 group with no eligible recipient rejects the new event without a message or inbox event',
    none.status === 409 && none.body.code === 'no_target_bot' && !none.body.event_id &&
    !(await history(rooms.desk.id)).some(m => m.content?.includes('BOX-404')));
}
