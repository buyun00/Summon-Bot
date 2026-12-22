import { facts, tool } from '../protocol.mjs';
import { routeInputs, toolResult } from './room-inputs.mjs';

const trigger = '列出两项派送选择，分别登记时段和地点。';
const schedule = '请独立登记派送时段。';
const questions = [
  { id: 'period', title: '派送时段', option: 'noon', label: '中午' },
  { id: 'dock', title: '收件地点', option: 'east', label: '东门' },
];
function card(request, q, end_turn) {
  return tool('send', { message: { text: q.title, prompt: { kind: 'question', title: q.title,
    questions: [{ id: q.id, label: q.title, mode: 'single', required: true, allow_custom: false, options: [{ id: q.option, label: q.label }] }] },
    end_turn } }, request);
}

export async function scriptModel(run, { bot, purpose, request }) {
  if (bot !== 'lead' && bot !== 'scheduler') return;
  if (purpose === 'fast_read') return routeInputs(run, request,
    msg => msg.senderId === 'user' && msg.content === (bot === 'lead' ? trigger : schedule));
  if (purpose !== 'conversation') return;
  if (bot === 'scheduler') {
    const inputs = facts(request.messages).findLast(f => f.type === 'current_room_inputs');
    const addressed = inputs?.message_ids.some(id => inputs.mentions?.[id]?.some(target => target.id === run.bots.scheduler));
    if (!addressed || run.periodSent) return { text: '已阅。' };
    run.periodSent = true;
    return card(request, questions[0], true);
  }
  const prior = run.cardTools || [];
  if (prior.length === 2) return { text: '已记入各自的问题。' };
  if (prior.length) toolResult(request, prior[0], 'send');
  const answer = card(request, questions[prior.length], prior.length === 1);
  run.cardTools = [...prior, answer.callId];
  return answer;
}

export async function execute({ api, rooms, bots, spec }, { expect, http, until }) {
  const path = '/rooms/' + rooms.desk.id + '/messages';
  const findCard = (page, sender, q) => page.messages.find(m =>
    m.senderId === sender && m.prompt?.questions[0].id === q.id);
  await api.post(path, { clientId: 'delivery-choice', text: trigger, mentions: [bots.lead] });
  const initial = await until('both lead cards visible', async () => {
    const page = await api.get(path);
    return questions.every(q => findCard(page, bots.lead, q)) && page;
  });
  const [replaced, dock] = questions.map(q => findCard(initial, bots.lead, q));
  expect('03.04 the second lead prompt supersedes its earlier card',
    replaced.promptAnswer?.closed && replaced.promptAnswer.by === bots.lead &&
    initial.room.pending_prompt?.count === 1 && initial.room.pending_prompt.message_id === dock.id,
    { replaced: replaced.id, dock: dock.id, pending: initial.room.pending_prompt?.count });

  await api.post(path, { clientId: 'delivery-period', text: schedule, mentions: [bots.scheduler] });
  const paired = await until('independent scheduler card visible', async () => {
    const page = await api.get(path);
    return findCard(page, bots.scheduler, questions[0]) && page;
  });
  const period = findCard(paired, bots.scheduler, questions[0]);
  const bothPending = page => page.room.pending_prompt?.count === 2 &&
    [period, dock].every(card => page.room.pending_prompts?.some(p => p.message_id === card.id));
  expect('03.04 both independent cards and their own options are pending',
    bothPending(paired) && [period, dock].every((m, i) => m.prompt.questions[0].options[0].id === questions[i].option),
    { period: period.id, dock: dock.id, pending: paired.room.pending_prompt?.count });
  const response = (card, q, option) => ({
    text: '派送选择', prompt_response: { prompt_message_id: card.id, answers: [{ question_id: q, selected_ids: [option] }] },
  });
  if (spec.id === 'invalid-card-option') {
    const bad = await http('POST', path, response(period, 'period', 'east'));
    const pending = await api.get(path);
    expect('03.05 an option from the other card is rejected and both cards remain pending',
      bad.status >= 400 && bad.status < 500 && Boolean(bad.body?.error) && bothPending(pending) &&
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
