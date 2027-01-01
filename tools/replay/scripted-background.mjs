import { content, facts } from './protocol.mjs';
import { requireThat } from './scenarios.mjs';

// All scenario types share the same product wire contracts. A procedure may intercept
// its own input before this point. An unrecognized conversation still fails the case.
export function scriptedBackground(run, { bot, purpose, request }) {
  const reply = data => ({ text: JSON.stringify(data) });
  if (purpose === 'tension_supervisor' || purpose === 'tension_supervisor_hub') {
    const inputs = facts(request.messages);
    const objInput = inputs.findLast(f => f.type === 'user_objective_extract' || f.type === 'user_objective_update');
    if (objInput) {
      requireThat(bot === 'global' && objInput.room_id, 'behavior', 'Supervisor objective extraction requires a room id');
      run.note('supervisor.objective', { bot, room: objInput.room_id, type: objInput.type });
      if (objInput.type === 'user_objective_update') {
        return reply({
          changed: false,
          objectives: Array.isArray(objInput.existing_user_objective) ? objInput.existing_user_objective : [],
        });
      }
      const firstRef = objInput.room_user_messages?.[0]?.ref
        || objInput.user_sources_index?.room_messages?.[0]?.ref
        || objInput.hub_directives?.[0]?.source_id
        || objInput.user_sources_index?.hub_directives?.[0]?.source_id
        || null;
      return reply({
        changed: true,
        objectives: [{
          end_use: 'Complete the user request in this room accurately.',
          refs: firstRef ? [firstRef] : [],
          counterexample: 'Marking work complete without delivering what the user asked for.',
          limits: 'Stay within the stated user request.',
        }],
      });
    }
    const dirInput = inputs.findLast(f => f.type === 'tension_supervisor_direction_check');
    if (dirInput) {
      requireThat(bot === 'global' && dirInput.room_id && Array.isArray(dirInput.tasks_for_direction_check),
        'behavior', 'Supervisor direction check requires a room id and task list');
      run.note('supervisor.direction', { bot, room: dirInput.room_id, tasks: dirInput.tasks_for_direction_check.map(t => t.task_id) });
      return reply({
        task_checks: dirInput.tasks_for_direction_check.map(t => ({
          task_id: t.task_id,
          objective_match: 'matched',
          real_path: 'Observed room task progress matches recorded state.',
          gap: 'No direction mismatch observed.',
          verdict: 'ok',
        })),
      });
    }
    const anchor = inputs.findLast(f => f.type === 'tension_supervisor_anchor');
    const delta = inputs.findLast(f => f.type === 'tension_supervisor_delta');
    requireThat(bot === 'global' && anchor?.room_id && anchor.room_id === delta?.room_id &&
      Array.isArray(delta.tasks) &&
      Array.isArray(delta.triggers) && delta.triggers.length && delta.triggers.every(t => t.id && t.kind &&
        (t.from_hub === true) === (purpose === 'tension_supervisor_hub')),
      'behavior', 'Supervisor requires a matching room anchor, delta and scoped triggers');
    run.note('supervisor.input', { bot, room: delta.room_id, triggers: delta.triggers.map(t => t.kind) });
    return reply({ verdict: 'ok', open_concerns: [], watches: [], predictions: [], rejected_routes: [],
      ...(purpose === 'tension_supervisor_hub' ? { hub_reply: { summary: 'Review complete.' } } : {}) });
  }
  if (purpose === 'discovery') {
    const input = facts(request.messages).findLast(f => f.type === 'discovery_input');
    requireThat(input?.batch_id && input.trigger_reason && input.directory?.as_of &&
      Array.isArray(input.directory.recent_signals) && Array.isArray(input.directory.work_cases_catalog?.items),
      'behavior', 'Discovery lacks a batch identity or evidence directory');
    run.note('discovery.input', { bot, batch: input.batch_id, trigger: input.trigger_reason });
    return reply({ conclusion: 'No new work is warranted.', worth_notifying: false, chosen_actions: [{ kind: 'silent' }] });
  }
  if (purpose === 'reflection') {
    const input = facts(request.messages).findLast(f => f.type === 'reflection_input');
    requireThat(input?.problem_id && input.kind, 'behavior', 'Reflection has no problem identity');
    run.note('reflection.input', { bot, problem: input.problem_id, kind: input.kind });
    return reply(run.spec.reflection ?? {
      conclusion: 'No new decision is warranted.', worth_notifying: false, claim_updates: [],
      chosen_actions: [{ kind: 'wait', reactivation_conditions: ['New independent evidence'] }], abandon: false,
    });
  }
  if (purpose === 'pulse_glance')
    return reply(run.spec.pulse_glance ?? { action: 'sleep' });
  if (bot !== 'global') return;
  if (purpose === 'task_observer') {
    const anchor = facts(request.messages).find(f => f.type === 'room_observer_anchor');
    requireThat(anchor?.room_name, 'behavior', 'Observer request lacks a room anchor');
    return reply({ panel_updates: [], escalate_to_lead: null, alert: null });
  }
  if (purpose === 'room_dream') {
    const batch = dreamInput(request);
    requireThat(batch, 'behavior', 'Room dream request lacks scoped history');
    return reply({ memory_ops: [], cognition_claims: [], open_questions: [] });
  }
  if (purpose === 'gate') {
    const user = request.messages.findLast(m => m.role === 'user');
    const input = user && parseObject(content(user)[0]);
    requireThat(input?.stage_label && input.user_message_text, 'behavior', 'Invalid release clarification');
    return reply({ verdict: 'reject', reason: 'No explicit release in this fixture' });
  }
}

function parseObject(text) {
  try { return JSON.parse(text); } catch { return null; }
}

export function dreamInput(request) {
  return request.messages.filter(m => m.role === 'user').flatMap(content).map(parseObject)
    .findLast(f => f?.room?.short_id && Array.isArray(f.new_messages));
}
