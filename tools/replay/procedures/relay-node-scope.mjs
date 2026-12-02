import { actor, peerHttp, registerNode } from './relay-http.mjs';
import { roomHistory } from './room-inputs.mjs';
import { facts } from '../protocol.mjs';

export async function scriptModel(run, { bot, purpose, request }) {
  if (bot !== 'lead' || purpose !== 'conversation') return;
  const current = facts(request.messages).findLast(f => f.type === 'current_room_inputs');
  if (current?.room !== run.rooms.desk.id || !current.message_ids?.length) return;
  const sources = await Promise.all(current.message_ids.map(id => run.api.get('/events/' + encodeURIComponent(id))));
  run.note('relay.lead.inputs', { room: current.room, messages: sources.map(m => ({ id: m.id, client: m.clientId })) });
  if (sources.every(m => m.roomId === current.room && m.senderId === 'user' &&
    ['shared-key', 'tunnel-send'].includes(m.clientId) && /^(库房登记|已核对库房) [01]$/u.test(m.content)))
    return { text: '库房回执已阅。' };
}

async function postWhileSubscribed(hub, token, send) {
  const stream = await fetch(new URL('/hub/events', hub.url), {
    headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(22000),
  });
  const reader = stream.body.getReader(), decoder = new TextDecoder();
  try {
    const sent = await send();
    let carry = '';
    while (true) {
      const next = await reader.read();
      if (next.done) return { sent };
      carry += decoder.decode(next.value, { stream: true });
      const frames = carry.split(/\r?\n\r?\n/u);
      carry = frames.pop();
      for (const frame of frames) {
        const data = frame.split(/\r?\n/u).find(line => line.startsWith('data: '));
        if (!data) continue;
        const event = JSON.parse(data.slice(6));
        if (event.type === 'node.event' && event.event?.type === 'message') return { sent, event };
      }
    }
  } finally { await reader.cancel().catch(() => {}); }
}

export async function execute(run, { expect, until, startHub, startWeb, stopWeb }) {
  const hub = await startHub();
  const nodes = [await startWeb(), await startWeb({ node: 'peer' })];
  const accounts = [actor('north'), actor('south')], tokens = [], nodeIds = [], attachments = [];
  let invite = hub.invite;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i], account = accounts[i];
    const made = await registerNode(node, hub, account, invite, '库房');
    expect('Pair independently owned node ' + i, made.status === 201 && made.data.authenticated);
    nodeIds.push(made.data.localNodeId);
    const loggedIn = await peerHttp(hub.url, '/hub/auth/login', { method: 'POST', body: account });
    tokens.push(loggedIn.data.token);
    if (!i) {
      const result = await peerHttp(hub.url, '/hub/admin/invites', { method: 'POST', token: tokens[0], body: { role: 'user', maxUses: 1 } });
      invite = result.data.invite.code;
    }
    const file = await node.api.post('/attachments', { name: 'rack.txt', data: Buffer.from('RACK-' + i).toString('base64') });
    const record = await node.api.post('/rooms/' + node.rooms.desk.id + '/messages', { clientId: 'shared-key', text: '库房登记 ' + i, attachments: [file.id] });
    attachments.push(record.message.attachments[0].url);
  }
  const listing = index => peerHttp(hub.url, '/hub/nodes', { token: tokens[index] }).then(r => r.data.nodes);
  for (let i = 0; i < nodes.length; i++) {
    const web = nodes[i], id = nodeIds[i], room = web.rooms.desk.id;
    const listed = await until('Hub lists owned online node ' + i, async () => {
      const list = await listing(i);
      return list.some(n => n.id === id && n.online) && list;
    });
    expect('17.02 accounts do not share same-named node identities', nodeIds[0] !== nodeIds[1] && listed.length === 1 && listed[0].id === id);
    const remote = path => '/nodes/' + encodeURIComponent(id) + path;
    const opts = { token: tokens[i], headers: { 'x-summon-protocol': String(web.api.protocol) } };
    const messages = await peerHttp(hub.url, remote('/api/rooms/' + room + '/messages'), opts);
    const file = await peerHttp(hub.url, remote(attachments[i]), opts);
    const { sent, event } = await postWhileSubscribed(hub, tokens[i], () =>
      peerHttp(hub.url, remote('/api/rooms/' + room + '/messages'), { ...opts, method: 'POST',
        body: { clientId: 'tunnel-send', text: '已核对库房 ' + i } }));
    const lookup = await peerHttp(hub.url, remote('/api/events/' + encodeURIComponent(sent.data.message.id)), opts);
    const actual = await roomHistory(web.api, room);
    const opposite = await roomHistory(nodes[1 - i].api, nodes[1 - i].rooms.desk.id);
    expect('17.04 tunnel reads its own contents and file; tunneled writes go only to the selected node',
      messages.status === 200 && messages.data.messages.some(m => m.content === '库房登记 ' + i) &&
      file.status === 200 && file.data === 'RACK-' + i && event?.nodeId === id &&
      lookup.data.id === sent.data.message.id && lookup.data.roomId === room && lookup.data.content === '已核对库房 ' + i &&
      actual.some(m => m.id === sent.data.message?.id && m.content === '已核对库房 ' + i) &&
      !opposite.some(m => m.content === '已核对库房 ' + i), { node: id, room, message: sent.data.message?.id, eventNode: event?.nodeId });
  }
  const nodeId = nodeIds[1];
  const updated = await peerHttp(hub.url, '/hub/nodes/' + nodeId, { method: 'PATCH', token: tokens[1], body: { name: '冬季库房' } });
  expect('17.03 rename changes the displayed name of the original node', updated.status === 200 && (await listing(1)).some(n => n.id === nodeId && n.name === '冬季库房'));
  await stopWeb('peer');
  await until('renamed node goes offline', async () => (await listing(1)).some(n => n.id === nodeId && !n.online));
  await startWeb({ node: 'peer' });
  await until('same paired node reconnects', async () => (await listing(1)).some(n => n.id === nodeId && n.online));
  await peerHttp(hub.url, '/hub/nodes/' + nodeId, { method: 'DELETE', token: tokens[1] });
  const detached = await peerHttp(hub.url, '/nodes/' + nodeId + '/api/state', { token: tokens[1], headers: { 'x-summon-protocol': String(run.api.protocol) } });
  expect('17.03 unpaired connector cannot forward as the old node', !(await listing(1)).some(n => n.id === nodeId) && detached.status >= 400);
}
