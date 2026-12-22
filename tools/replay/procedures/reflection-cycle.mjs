import { facts } from '../protocol.mjs';
import { usage } from '../observe.mjs';
import { dreamInput } from '../scripted-background.mjs';
import { requireThat } from '../scenarios.mjs';

const subject = '补能记录';
const correction = '更正：短停补能只合并到全天概览，单独标出异常长停。';
const topics = ['补能记录是否合并短停', '补能记录如何标出长停'];
const ungrounded = '没有依据的普通问题';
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
      source_message_id: source })), { decision_impact: ungrounded, explicit_correction: false }] });
  }
  if (purpose !== 'reflection') return;
  const input = facts(request.messages).findLast(m => m.type === 'reflection_input');
  run.note('reflection.candidate', {
    kind: input?.kind, problem: input?.problem_id, mode: input?.mode,
    correction: input?.structural_facts?.explicit_correction, version: input?.evidence_version,
    sourceKinds: input?.trigger_evidence?.map(item => item?.kind || item?.source_kind),
  });
  // Enabling the scripted engine during setup also updates the global account subscription.
  if (input?.kind === 'cognitive_tension') {
    requireThat(input.problem_id && input.trigger_evidence?.length &&
      input.trigger_evidence.every(item => item.kind === 'external_event' && item.id?.startsWith('sub:')) &&
      !input.existing_claims?.some(c => c.subject === subject),
      'behavior', 'A global subscription must use external evidence and exclude private trip claims');
    return sent({ conclusion: '订阅变化不产生新任务', worth_notifying: false, chosen_actions: [{ kind: 'silent' }] });
  }
  if (input?.kind === 'open_question' && input.decision_to_change === ungrounded) {
    requireThat(input.structural_facts?.explicit_correction === false && input.evidence_version === 1,
      'behavior', 'An ungrounded question must not inherit the explicit correction signal');
    return sent({ conclusion: '缺乏独立依据', worth_notifying: false, chosen_actions: [{ kind: 'silent' }] });
  }
  const claim = input?.existing_claims?.find(c => c.subject === subject);
  requireThat(claim?.id && topics.includes(input.decision_to_change) && input.kind === 'open_question' &&
    input.structural_facts?.explicit_correction === true,
    'behavior', 'Reflection must receive a qualified question and the scoped original claim');
  run.note('reflection.input', { problem: input.problem_id, claim: claim.id });
  return sent({ conclusion: '建议检查' + input.decision_to_change, worth_notifying: true,
    chosen_actions: [{ kind: 'propose_idea', summary: input.decision_to_change }],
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
    { implicit_proactive_enabled: enabled, l4_shadow_enabled: shadow, discovery_enabled: false,
      max_concurrent_autonomous: 6 });
  const count = () => run.trace.filter(e => e.stage === 'reflection.candidate' && e.kind === 'open_question').length;
  const subscriptions = () => run.trace.filter(e => e.stage === 'reflection.candidate' && e.kind === 'cognitive_tension');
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
  const ordinary = base.open_questions.find(q => q.decision_impact === ungrounded);
  expect('A real short message handle is grounded and a missing source cannot create an instruction',
    pref?.positive_evidence.some(e => e.independent && e.source_id === source.message.id) &&
    unsupported?.claim_type === 'hypothesis' && base.open_questions.length === 3 && active.length === 2 && ordinary);
  expect('Private trip knowledge stays scoped', !(await api.get('/cognition/overview?room=' + rooms.other.id))
    .claims.some(c => c.id === pref.id));
  const disabled = await scanAttention(60000);
  expect('Disabled implicit assistance consumes no reflection call',
    disabled.skipped === 'implicit_proactive_disabled' && disabled.dispatched === 0 && count() === 0 && !subscriptions().length);
  await setMode(true, true);
  const screened = await scanAttention(60000);
  const shadow = await overview();
  expect('Only the two corrected questions receive shadow proposals, once per evidence version',
    screened.shadow && screened.screened === 3 + subscriptions().length && screened.dispatched === screened.screened &&
    count() === 3 && shadow.decisions.some(d => d.shadow && d.question_id === ordinary.id && d.chosen_option === 'silent') &&
    active.every(q => shadow.decisions.some(d => d.shadow && d.question_id === q.id &&
      d.evidence_version === q.evidence_version && d.chosen_option === 'propose_idea')));
  expect('Shadow proposals do not post, update formal claims or consume the questions',
    !(await ideas()).length && !shadow.claims.some(c => c.subject === hypothesis) &&
    shadow.open_questions.every(q => q.evidence_version_processed === 0));
  await restart();
  await scanAttention(3600000);
  expect('Unchanged evidence stays quiet across a restart and a later scan', count() === 3 &&
    (await overview()).decisions.filter(d => d.shadow && d.question_id).length === 3);
  await setMode(true, false);
  await scanAttention(60000);
  const evaluated = await overview();
  const formal = evaluated.decisions.filter(d => !d.shadow && d.prediction?.claim_id === pref.id);
  const proposals = (await ideas()).filter(i => formal.some(d => d.id === i.decision_id));
  expect('Formal evaluation still runs and each proposal has its own prediction', count() === 6 &&
    evaluated.decisions.some(d => !d.shadow && d.question_id === ordinary.id && d.chosen_option === 'silent') &&
    active.every(q => formal.some(d => d.question_id === q.id)) &&
    formal.length === 2 && proposals.length === 2 && new Set(proposals.map(i => i.decision_id)).size === 2);
  await checkFeedback({ api, room, overview, proposals, pref, expect });
  const quiet = await scanAttention(3600000);
  expect('No self-trigger from the previous reflection', quiet.dispatched === 0 && count() === 6);
  await usage(run);
  const all = run.usage.filter(r => ['reflection', 'reflection_shadow'].includes(r.purpose));
  const ledger = all.filter(r => r.roomId === room);
  expect('Subscription checks are separately accounted for and never assigned to the trip',
    all.length === count() + subscriptions().length &&
    all.filter(r => !r.roomId).length === subscriptions().length &&
    all.every(r => r.status === 'succeeded' && r.botId === 'platform-reflection' &&
      r.connectionId === run.globalBindings.reflection) && new Set(all.map(r => r.runId)).size === all.length);
  expect('Each shadow and formal reflection remains attributable in the usage ledger across a restart',
    !run.usageWriteFailures && ledger.length === count() &&
    ledger.filter(r => r.purpose === 'reflection_shadow').length === 3,
    { requests: count(), recorded: ledger.length, write_failures: run.usageWriteFailures });
}

async function checkFeedback({ api, room, overview, proposals, pref, expect }) {
  const act = (idea, action) => api.post('/field/ideas/' + idea.id + '/action', { action, dispatch: false });
  const first = proposals[0], second = proposals[1];
  const decision = (snapshot, idea) => snapshot.decisions.find(d => d.id === idea.decision_id);
  // A click is an observation. Only subsequent, independent evidence can calibrate a prediction.
  const recordEvidence = async (idea, aspect, verdict, text) => {
    const evidence = await api.post('/rooms/' + room + '/messages', { text, clientId: 'feedback-' + verdict });
    const body = { aspect, verdict, source_kind: 'user_message', source_id: evidence.message.id, summary: text };
    const path = '/cognition/decisions/' + idea.decision_id + '/outcome';
    await api.post(path, body);
    return () => api.post(path, body);
  };
  const observed = async (idea, action, previousOutcomes) => {
    const d = decision(await overview(), idea);
    expect(action + ' records exactly one behavioral fact without calibrating the prediction',
      d.behavioral_facts.filter(f => f.source_id === 'idea_' + action + ':' + idea.id).length === 1 &&
      d.outcomes.length === previousOutcomes && d.prediction.confidence === 0.75 &&
      (previousOutcomes > 0 || d.calibrated_confidence === 0.75));
  };
  await act(first, 'snooze');
  await observed(first, 'snooze', 0);
  await recordEvidence(first, 'timing', 'partial', '这个时机不合适，等行程结束再看。');
  const after = await overview();
  const later = decision(after, first).outcomes;
  expect('Snooze affects timing only and leaves the other prediction unresolved',
    later.length === 1 && later[0].verdict === 'partial' && later[0].aspect === 'timing' &&
    decision(after, second).outcomes.length === 0);
  await act(second, 'dismiss');
  await observed(second, 'dismiss', 0);
  await recordEvidence(second, 'topic', 'miss', '这条建议与本次行程无关，不需要。');
  const corrected = await overview();
  const missed = decision(corrected, second);
  expect('Dismissal reaches the correct topic and lowers confidence without rewriting the prediction',
    missed.outcomes.length === 1 && missed.outcomes[0].verdict === 'miss' && missed.outcomes[0].aspect === 'topic' &&
    missed.prediction.confidence === 0.75 && missed.calibrated_confidence < 0.75 &&
    corrected.claims.find(c => c.id === pref.id)?.consecutive_misses === 1);
  await act(first, 'adopt');
  const repeated = await act(first, 'adopt');
  await observed(first, 'adopt', 1);
  const replayEvidence = await recordEvidence(first, 'topic', 'hit', '已用这条建议整理行程，结果正确。');
  await replayEvidence();
  const final = await overview();
  const hits = decision(final, first).outcomes.filter(o => o.verdict === 'hit' && o.aspect === 'topic');
  expect('Replaying an adoption cannot double-count it or overwrite the other prediction',
    repeated.already_adopted && hits.length === 1 && decision(final, second).outcomes.length === 1);
}
