import { facts, tool } from '../protocol.mjs';

const trigger = '列出两项派送选择，分别登记时段和地点。';
const questions = [
  { id: 'period', title: '派送时段', option: 'noon', label: '中午' },
  { id: 'dock', title: '收件地点', option: 'east', label: '东门' },
];
export async function scriptModel(run, { bot, purpose, request }) {
  if (bot !== 'lead') return;
  const inputs = facts(request.messages);
  if (purpose === 'fast_read') {
    const batch = inputs.findLast(f => f.type === 'fast_read_batch');
    const items = [];
    for (const id of batch.pending_message_ids) {
      const msg = await run.api.get('/events/' + encodeURIComponent(id));
      items.push({ message_id: id, route: msg.content === trigger ? 'main' : 'quiet' });
    }
    return { text: JSON.stringify({ items }) };
  }
  if (purpose !== 'conversation') return;
  const prior = run.cardTools || [];
  if (prior.length === 2) return { text: '已记入各自的问题。' };
  if (prior.length && !request.messages.some(m => m.role === 'tool' && m.tool_call_id === prior[0])) return { text: '等待选项入账。' };
  const q = questions[prior.length];
  const answer = tool('send', { message: { text: q.title, prompt: { kind: 'question', title: q.title,
    questions: [{ id: q.id, label: q.title, mode: 'single', required: true, allow_custom: false, options: [{ id: q.option, label: q.label }] }] },
    end_turn: prior.length === 1 } }, request);
  run.cardTools = [...prior, answer.callId];
  return answer;
}

export async function execute({ api, rooms, bots }, { expect, http, until }) {
  const path = '/rooms/' + rooms.desk.id + '/messages';
  await api.post(path, { clientId: 'delivery-choice', text: trigger });
  const cards = await until('both independently created lead cards visible', async () => {
    const page = await api.get(path);
    const found = questions.map(q => page.messages.find(m => m.senderId === bots.lead && m.prompt?.questions[0].id === q.id));
    return found.every(Boolean) && page.room.pending_prompt?.count === 2 && found;
  });
  const [period, dock] = cards;
  const response = (card, q, option) => ({
    text: '派送选择', prompt_response: { prompt_message_id: card.id, answers: [{ question_id: q, selected_ids: [option] }] },
  });
  if (rooms.desk.title === '无效选项') {
    const bad = await http('POST', path, response(period, 'period', 'east'));
    const pending = await api.get(path);
    expect('03.05 an option from the other card is rejected and both cards remain pending',
      bad.status >= 400 && bad.status < 500 && Boolean(bad.body?.error) && pending.room.pending_prompt?.count === 2 &&
      !pending.messages.some(m => m.promptResponse), { status: bad.status, pending: pending.room.pending_prompt?.count });
  }
  const answered = await api.post(path, { ...response(period, 'period', 'noon'), clientId: 'answer-period' });
  const midway = await api.get(path);
  const reply = midway.messages.find(m => m.id === answered.message.id);
  expect('03.04 first response links to period/noon while the dock card remains open',
    reply?.promptResponse?.prompt_message_id === period.id && reply.promptResponse.answers[0].selected_ids[0] === 'noon' &&
    reply.replyTo === period.id && midway.room.pending_prompt?.count === 1 && midway.room.pending_prompt.message_id === dock.id,
    { period: period.id, dock: dock.id, reply: reply?.id });
  await api.post(path, { text: '跳过地点', clientId: 'skip-dock', prompt_response: { prompt_message_id: dock.id, skipped: true, answers: [] } });
  const final = await api.get(path);
  const responses = final.messages.filter(m => m.promptResponse);
  expect('03.04 skip closes only dock and each card has exactly one linked response',
    !final.room.pending_prompt && responses.length === 2 && responses.filter(m => m.promptResponse.prompt_message_id === period.id).length === 1 &&
    responses.some(m => m.promptResponse.prompt_message_id === dock.id && m.promptResponse.skipped && !m.promptResponse.answers.length));
}
