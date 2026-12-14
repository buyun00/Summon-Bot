import { facts } from '../protocol.mjs';
import { usage } from '../observe.mjs';
import { dreamInput } from '../scripted-background.mjs';
import { requireThat } from '../scenarios.mjs';

const subject = '补能记录';
const correction = '更正：短停补能只合并到全天概览，单独标出异常长停。';
const topics = ['补能记录是否合并短停', '补能记录如何标出长停'];
const hypothesis = '合并方式待核实';
const sent = data => ({ text: JSON.stringify(data) });

export function scriptModel(run, { bot, purpose, request }) {
  if (bot !== 'global') return;
  if (purpose === 'room_dream') {
    const batch = dreamInput(request);
    const msg = batch?.new_messages.find(text => text.includes(correction));
    const source = msg?.match(/\[(#\d+)\]/)?.[1];
    requireThat(source && !JSON.stringify(batch.new_messages).includes('UNRELATED-513'),
      'behavior', 'Dreamer must see the original numbered correction and stay in its own room');
    return sent({ memory_ops: [], cognition_claims: [
      { subject, proposition: correction, claim_type: 'preference', source_message_id: source, scope: 'room' },
      { subject: '未经确认', proposition: '总是播报具体位置', claim_type: 'instruction',
        source_message_id: '#987654321', scope: 'room' },
    ], open_questions: [...topics.map(decision_impact => ({ decision_impact, explicit_correction: true,
      source_message_id: source })), { decision_impact: '没有依据的普通问题', explicit_correction: false }] });
  }
  if (purpose !== 'reflection') return;
  const input = facts(request.messages).findLast(m => m.type === 'reflection_input');
  const claim = input?.existing_claims?.find(c => c.subject === subject);
  requireThat(claim?.id && topics.includes(input.decision_to_change) && input.kind === 'open_question',
    'behavior', 'Reflection must receive a qualified question and the scoped original claim');
  run.note('reflection.input', { problem: input.problem_id, claim: claim.id });
  return sent({ conclusion: '建议检查' + input.decision_to_change, worth_notifying: true,
    next_options: [{ kind: 'propose_idea', summary: input.decision_to_change }],
    claim_updates: [{ claim_type: 'hypothesis', subject: hypothesis, proposition: '需验证是否合并' }],
    prediction: { claim_id: claim.id, expected_observable: '用户采纳' + input.decision_to_change,
      falsifier: '用户明确不需要这项建议', confidence: 0.75 },
    restart_conditions: ['出现新行程'], abandon: false });
}

export async function execute(run, { expect, finalizeIdleRoom, scanAttention, restart, pauseChatBots }) {
  const { api, rooms } = run;
  const room = rooms.trips.id;
  const overview = () => api.get('/cognition/overview?room=' + room);
  const ideas = async () => (await api.get('/field/overview?room=' + room + '&include_closed=1')).ideas;
  const setMode = (enabled, shadow) => api.request('/proactive-settings', 'PATCH',
    { implicit_proactive_enabled: enabled, l4_shadow_enabled: shadow });
  const count = () => run.trace.filter(e => e.stage === 'model.request' && e.purpose === 'reflection').length;
  await setMode(false, true);
  await pauseChatBots();
  await api.post('/rooms/' + rooms.other.id + '/messages', { text: 'UNRELATED-513', clientId: 'unrelated' });
  let source;
  for (const [i, text] of ['开始记录', '上午出发', '中途补能', '途中短停', '结束行程', correction].entries()) {
    source = await api.post('/rooms/' + room + '/messages', { text, clientId: 'trip-' + i });
  }
  await finalizeIdleRoom('trips');
  const base = await overview();
  const pref = base.claims.find(c => c.subject === subject);
  const unsupported = base.claims.find(c => c.subject === '未经确认');
  const active = base.open_questions.filter(q => q.explicit_correction);
  expect('A real short message handle is grounded and a missing source cannot create an instruction',
    pref?.positive_evidence.some(e => e.independent && e.source_id === source.message.id) &&
    unsupported?.claim_type === 'hypothesis' && base.open_questions.length === 3 && active.length === 2);
  expect('Private trip knowledge stays scoped', !(await api.get('/cognition/overview?room=' + rooms.other.id))
    .claims.some(c => c.id === pref.id));
  const disabled = await scanAttention(60000);
  expect('Disabled implicit assistance consumes no reflection call',
    disabled.skipped === 'implicit_proactive_disabled' && disabled.dispatched === 0 && count() === 0);
  await setMode(true, true);
  const screened = await scanAttention(60000);
  const shadow = await overview();
  expect('Exactly the two corrected questions reach shadow evaluation, once per evidence version',
    screened.shadow && screened.screened === 2 && screened.dispatched === 2 &&
    count() === 2 && active.every(q => shadow.decisions.some(d => d.shadow && d.question_id === q.id &&
      d.evidence_version === q.evidence_version && d.chosen_option === 'propose_idea')));
  expect('Shadow proposals do not post, update formal claims or consume the questions',
    !(await ideas()).length && !shadow.claims.some(c => c.subject === hypothesis) &&
    shadow.open_questions.every(q => q.evidence_version_processed === 0));
  await restart();
  await scanAttention(3600000);
  expect('Unchanged evidence stays quiet across a restart and a later scan', count() === 2 &&
    (await overview()).decisions.filter(d => d.shadow).length === 2);
  await setMode(true, false);
  await scanAttention(60000);
  const formal = (await overview()).decisions.filter(d => !d.shadow && d.prediction?.claim_id === pref.id);
  const proposals = (await ideas()).filter(i => formal.some(d => d.id === i.decision_id));
  expect('Formal evaluation still runs and each proposal has its own prediction', count() === 4 &&
    formal.length === 2 && proposals.length === 2 && new Set(proposals.map(i => i.decision_id)).size === 2);
  const act = (idea, action) => api.post('/field/ideas/' + idea.id + '/action', { action, dispatch: false });
  const first = proposals[0], second = proposals[1];
  await act(first, 'snooze');
  const after = await overview();
  const decision = (snapshot, idea) => snapshot.decisions.find(d => d.id === idea.decision_id);
  const later = decision(after, first).outcomes;
  expect('Snooze affects timing only and leaves the other prediction unresolved',
    later.length === 1 && later[0].verdict === 'partial' && later[0].aspect === 'timing' &&
    decision(after, second).outcomes.length === 0);
  await act(second, 'dismiss');
  const corrected = await overview();
  const missed = decision(corrected, second);
  expect('Dismissal reaches the correct topic and lowers confidence without rewriting the prediction',
    missed.outcomes.length === 1 && missed.outcomes[0].verdict === 'miss' && missed.outcomes[0].aspect === 'topic' &&
    missed.prediction.confidence === 0.75 && missed.calibrated_confidence < 0.75 &&
    corrected.claims.find(c => c.id === pref.id)?.consecutive_misses === 1);
  await act(first, 'adopt');
  const repeated = await act(first, 'adopt');
  const final = await overview();
  const hits = decision(final, first).outcomes.filter(o => o.verdict === 'hit' && o.aspect === 'topic');
  expect('Replaying an adoption cannot double-count it or overwrite the other prediction',
    repeated.already_adopted && hits.length === 1 && decision(final, second).outcomes.length === 1);
  const quiet = await scanAttention(3600000);
  expect('No self-trigger from the previous reflection', quiet.dispatched === 0 && count() === 4);
  await usage(run);
  const ledger = run.usage.filter(r => r.purpose === 'reflection');
  expect('Each shadow and formal reflection remains attributable in the usage ledger across a restart',
    !run.usageWriteFailures && ledger.length === count() &&
    ledger.every(r => r.status === 'succeeded' && r.botId === 'platform-reflection' &&
      r.roomId === room && r.connectionId === run.globalBindings.reflection) &&
    new Set(ledger.map(r => r.runId)).size === count(),
    { requests: count(), recorded: ledger.length, write_failures: run.usageWriteFailures });
}
