import { content, facts } from '../protocol.mjs';
import { pages } from '../gateway-client.mjs';
import { roomHistory, routeInputs, say } from './room-inputs.mjs';

export async function scriptModel(run, { bot, purpose, request }) {
  if (purpose === 'fast_read') return routeInputs(run, request, msg => bot === 'curator' &&
    msg.senderId === 'user' && msg.content?.includes('请登记样本'));
  if (purpose !== 'conversation') return;
  const trigger = facts(request.messages).findLast(f => f.type === 'current_room_inputs');
  if (!trigger || !['curator', 'editor'].includes(bot)) return { text: '已阅本群资料。' };
  const raw = request.messages.filter(m => m.role === 'user').flatMap(content);
  const found = raw.flatMap(s => [...s.matchAll(/请登记样本\s+([A-Z]+-\d+)/gu)].map(m => m[1])).at(-1);
  if (!found) return { text: '已阅。' };
  const key = bot + '/' + trigger.message_ids.join(',');
  run.memberInputs ??= new Map();
  if (run.memberInputs.has(key)) return { text: '样本已登记。' };
  const system = request.messages.filter(m => m.role === 'system').flatMap(content).join('\n');
  run.memberInputs.set(key, { bot, ids: trigger.message_ids, room: trigger.room, code: found, system });
  return say(request, '登记编号 ' + found);
}
export async function execute(run, { expect, until }) {
  const { api, rooms, bots } = run, { north, south } = rooms;
  const path = r => '/rooms/' + r.id;
  async function editRoom(r, change) {
    const current = (await api.get(path(r))).room;
    return api.request(path(r), 'PATCH', { revision: current.revision, ...change });
  }
  async function editBot(id, change) {
    const url = '/bots/' + id;
    return api.request(url, 'PATCH', { revision: (await api.get(url)).revision, ...change });
  }
  const post = (r, fields) => api.post(path(r) + '/messages', fields);
  async function record(r, code, bot = 'curator', extra = {}) {
    const source = await post(r, { clientId: code, text: '请登记样本 ' + code, mentions: [bots[bot]], ...extra });
    const delivery = await until('correctly addressed specialist records ' + code, async () =>
      (await roomHistory(api, r.id)).find(m => m.senderId === bots[bot] && m.content === '登记编号 ' + code));
    const event = await api.get('/calls/' + delivery.callId);
    const input = [...run.memberInputs.values()].find(i => i.bot === bot && i.ids.includes(source.message.id) && i.room === r.id);
    expect('Specialist send is linked to its own current input, room and source lookup', Boolean(input) &&
      event.source_event_ids?.includes(source.message.id), { specialist: bots[bot], origin: source.message.id, posted: delivery.id });
    return { source: source.message, delivery, input };
  }
  const list = async id => (await api.get('/events/' + encodeURIComponent(id) + '/deliveries')).deliveries;
  async function processed(r, tag) {
    const m = await post(r, { clientId: tag, text: '记录观察样本 ' + tag });
    return until('retained members completed inbox for ' + tag, async () => {
      const d = await list(m.message.id);
      return d.some(s => s.bot_id === bots.lead && s.status === 'processed') && d;
    });
  }

  if (run.spec.id === 'member-reuse') {
    await editRoom(south, { add_members: [bots.curator] });
    const [a, b] = [await record(north, 'N-31'), await record(south, 'S-47')];
    const [n, s] = await Promise.all([api.get(path(north)), api.get(path(south))]);
    const conversations = await Promise.all([north, south].map(async r =>
      (await pages(api, '/executions?room=' + r.id)).find(c => c.kind === 'conversation' && c.bot_id === bots.curator)));
    const profile = await api.get('/bots/' + bots.curator);
    expect('02.02 original specialist serves two groups with separate conversations and original duty',
      n.room.members.includes(bots.curator) && s.room.members.includes(bots.curator) &&
      profile.public_duty === '手稿编目' && conversations.every(Boolean) && conversations[0].id !== conversations[1].id &&
      !n.messages.some(m => m.content.includes('S-47')) && !s.messages.some(m => m.content.includes('N-31')),
      { bot: profile.id, conversations: conversations.map(c => c?.id), source: [a.source.id, b.source.id] });
  } else if (run.spec.id === 'member-removed') {
    const before = await record(north, 'R-12');
    await editRoom(north, { remove_members: [bots.curator] });
    const retained = await processed(north, 'R-13');
    const group = await api.get(path(north));
    expect('02.04 removed specialist has no ordinary delivery for the new message; old output remains identifiable',
      !group.room.members.includes(bots.curator) && !retained.some(d => d.bot_id === bots.curator) &&
      group.messages.some(m => m.id === before.delivery.id), { remaining: retained.map(d => d.bot_id) });
  } else if (run.spec.id === 'member-paused') {
    await record(north, 'P-11');
    await editBot(bots.curator, { enabled: false });
    const pause = await processed(north, 'P-12');
    const botUrl = '/bots/' + bots.curator;
    await api.post(botUrl + '/archive', { revision: (await api.get(botUrl)).revision });
    const archived = await processed(north, 'P-13');
    const state = await api.get('/state');
    const original = state.archivedBots.find(b => b.id === bots.curator);
    expect('02.06 paused and archived inputs did not start fresh specialist work', Boolean(original) &&
      [...pause, ...archived].filter(d => d.bot_id === bots.curator).every(d => !d.runs?.length));
    await api.post(botUrl + '/restore', { revision: original.revision });
    const profile = await editBot(bots.curator, { enabled: true });
    const resumed = (await api.get(path(north))).room;
    if (!resumed.members.includes(bots.curator)) await editRoom(north, { add_members: [bots.curator] });
    await record(north, 'P-14');
    expect('02.06 restored original Bot accepts new work with its original name and duty', profile.id === bots.curator &&
      profile.name === '方岚' && profile.public_duty === '手稿编目');
  } else if (run.spec.id === 'direct-room-scope') {
    const direct = await api.post('/rooms', { mode: 'direct', members: [bots.curator] });
    const d = await record(direct, 'DM-79');
    const g = await record(north, 'GR-85');
    const [priv, pub] = await Promise.all([roomHistory(api, direct.id), roomHistory(api, north.id)]);
    expect('02.07 direct and group inputs reach only their own conversations and the private code never appears in group history',
      d.input.room !== g.input.room && priv.some(m => m.id === d.delivery.id) && pub.some(m => m.id === g.delivery.id) &&
      !pub.some(m => m.content.includes('DM-79')) && !priv.some(m => m.content.includes('GR-85')));
  } else if (run.spec.id === 'address-by-id') {
    await editBot(bots.curator, { name: '共同校对员' });
    await editBot(bots.editor, { name: '共同校对员' });
    const left = await post(north, { text: '选择哪一条校样？', clientId: 'copy-left' });
    const right = await post(north, { text: left.message.content, clientId: 'copy-right' });
    const chosen = await record(north, 'CH-62', 'editor', { reply_to: right.message.id });
    const rows = await list(chosen.source.id);
    const publicMessage = (await roomHistory(api, north.id)).find(m => m.id === chosen.source.id);
    expect('03.03 same-named specialists and same-text parents are distinguished by IDs',
      left.message.id !== right.message.id && publicMessage.replyTo === right.message.id &&
      publicMessage.mentions.length === 1 && publicMessage.mentions[0] === bots.editor && publicMessage.content === '请登记样本 CH-62' &&
      rows.some(d => d.bot_id === bots.editor) && chosen.input.bot === 'editor' &&
      !(await roomHistory(api, north.id)).some(m => m.senderId === bots.curator && m.content.includes('CH-62')));
  } else {
    await api.request('/bots/' + bots.curator + '/file', 'PUT', { path: 'instructions.md', content: '编目时先核对版本 K7-19，最后记录卷号。' });
    const own = await record(north, 'C-15');
    const other = await record(north, 'E-16', 'editor');
    expect('09.08 changed specialist instruction reaches its actual request, another specialist keeps its own instructions',
      own.input.system.includes('K7-19') && other.input.system.includes('记录版面编号') && !other.input.system.includes('K7-19'));
  }
}
