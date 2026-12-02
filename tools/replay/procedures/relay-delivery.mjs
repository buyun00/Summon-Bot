import { actor, peerHttp, registerNode } from './relay-http.mjs';
import { roomHistory, say } from './room-inputs.mjs';
import { facts } from '../protocol.mjs';

export function scriptModel(run, { bot, purpose, request }) {
  if (bot !== 'lead' || purpose !== 'conversation') return;
  const current = facts(request.messages).findLast(f => f.type === 'current_event' && f.event?.type === 'external.event')?.event;
  if (!current?.payload?.box) return { text: '已阅入站事项。' };
  return say(request, '入库箱号 ' + current.payload.box);
}
export async function execute(run, controls) {
  const { expect, until, startHub, startWeb, stopWeb, dropNextHookAck } = controls;
  const hub = await startHub(), web = await startWeb(), room = run.rooms.desk.id;
  const path = '/rooms/' + room + '/webhooks';
  const config = await run.api.post(path, { name: '单据到库', mode: 'event', bot_id: run.bots.lead, push_apns: false });
  const account = actor('transport');
  const registered = await registerNode(web, hub, account, hub.invite, '库房');
  expect('Node paired to the synthetic account through the real connector', registered.status === 201 && registered.data.authenticated);
  const nodeId = registered.data.localNodeId;
  const client = await peerHttp(hub.url, '/hub/auth/login', { method: 'POST', body: account });
  const nodeOnline = async online => {
    const r = await peerHttp(hub.url, '/hub/nodes', { token: client.data.token });
    return r.data.nodes?.some(n => n.id === nodeId && n.online === online);
  };
  await until('Hub sees the paired node online', () => nodeOnline(true));
  const ingress = (key, box) => peerHttp(hub.url, config.short_path, { method: 'POST', headers: {
    'x-webhook-token': config.token, 'x-idempotency-key': key,
  }, body: { box } });
  const warm = await until('real connector has advertised the ingress to Hub', async () => {
    const r = await ingress('advertised', 'SYNC-17');
    return r.status === 200 && r.data.event_id && r;
  });
  await until('sync control is consumed in its own group', async () => (await roomHistory(run.api, room)).some(m => m.content === '入库箱号 SYNC-17'));
  const ackFault = run.spec.id === 'relay-lost-ack';
  await stopWeb();
  await until('Hub sees the node disconnected', () => nodeOnline(false));
  const box = ackFault ? 'ACK-47' : 'OFF-31', key = 'delivery-' + box;
  const queued = await ingress(key, box);
  expect('17.05 incoming caller sees a queue id while offline and no early business delivery',
    queued.status === 202 && queued.data.queued && queued.data.deduplicated === false && queued.data.queue_id &&
    !queued.data.event_id && !(await roomHistory(run.api, room)).some(m => m.content?.includes(box)),
    { queue: queued.data.queue_id, deduplicated: queued.data.deduplicated });
  if (ackFault) await dropNextHookAck();
  await startWeb();
  const logs = async () => (await run.api.get(path + '/' + config.webhook.id + '/logs')).items.filter(l => l.idempotency_key === key);
  const received = await until('replayed ingress reaches the target Bot', async () => (await logs()).find(l =>
    l.status === 'ok' && l.source === 'hub_replay' && l.result?.event_id));
  const eid = received.result.event_id;
  const delivered = await until('target consumes event and posts result from its payload', async () => {
    const inbox = (await run.api.get('/events/' + encodeURIComponent(eid) + '/deliveries')).deliveries;
    const matches = (await roomHistory(run.api, room)).filter(m => m.senderId === run.bots.lead && m.content === '入库箱号 ' + box);
    return matches.length && inbox.some(d => d.bot_id === run.bots.lead && d.status === 'processed') && matches;
  });
  const call = await run.api.get('/calls/' + delivered[0].callId);
  expect('17.05 visible result links to the queued event and source group', eid !== warm.data.event_id &&
    delivered.length === 1 && call.source_event_ids?.includes(eid) && queued.data.queued_at === received.queued_at,
    { queue: queued.data.queue_id, event: eid, message: delivered[0].id });
  if (!ackFault) return;
  await until('node received the same ingress via reconnect after losing its real acknowledgement', async () =>
    (await logs()).some(l => l.source === 'hub_replay' && l.status === 'deduplicated' && l.result?.event_id === eid));
  const ack = run.trace.find(t => t.stage === 'relay.ack.dropped');
  expect('17.06 transport lost a successful ACK and both deliveries share the same original business event',
    Boolean(ack?.deliveryId) && (await logs()).filter(l => l.status === 'ok').length === 1,
    { delivery: ack?.deliveryId, event: eid });
  await stopWeb();
  await until('node offline for independent queue readback', () => nodeOnline(false));
  const again = await ingress(key, box);
  expect('17.06 new offline submission gets a fresh queue ID only after the first entry has been settled',
    again.status === 202 && again.data.deduplicated === false && Boolean(again.data.queue_id) &&
    again.data.queue_id !== queued.data.queue_id,
    { original: queued.data.queue_id, subsequent: again.data.queue_id,
      originalDeduplicated: queued.data.deduplicated, subsequentDeduplicated: again.data.deduplicated });
  await startWeb();
  await until('second queue entry also follows original deduplication at the node', async () =>
    (await logs()).filter(l => l.status === 'deduplicated' && l.result?.event_id === eid).length >= 2);
  expect('17.06 all observed transports caused one message and one accepted event', (await roomHistory(run.api, room))
    .filter(m => m.senderId === run.bots.lead && m.content?.includes(box)).length === 1 && (await logs()).filter(l => l.status === 'ok').length === 1);
}
