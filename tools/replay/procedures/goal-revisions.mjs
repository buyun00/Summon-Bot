import { requireThat } from '../scenarios.mjs';

export function scriptModel(run, { bot, purpose }) {
  if (purpose !== 'conversation') return;
  requireThat(bot === 'lead' && run.approving, 'behavior', 'Steward resumed before a valid approval');
  return { text: '记录本次阶段放行。' };
}

export async function execute(run, { http, expect }) {
  const path = '/rooms/' + run.rooms.design.id;
  const step = { id: 'draft', title: '交付草图', owner: run.bots.lead, status: 'in_progress' };
  const original = await run.api.post(path + '/tasks', {
    title: '分阶段制作', intent: 'execute', owner: run.bots.lead, steps: [step],
    active_constraints: ['只交草图'], gate: { kind: 'user_approval', stage_id: 'draft',
      locked: true, label: '草图确认', reason: '确认草图后再制作', current: 1, total: 2 },
  });
  const url = path + '/tasks/' + original.id;
  const update = args => run.api.post(url, args);
  const approve = task => http('POST', url, { action: 'approve_gate', gate_id: task.gate.gate_id,
    goal_revision: task.goal_revision, revision: task.revision, stage_id: task.gate.stage_id });
  const read = async () => (await run.api.get(path)).tasks.find(t => t.id === original.id);
  expect('A locked goal has a concrete approval version', original.status === 'waiting' &&
    original.gate?.locked && original.gate.gate_id && original.goal_revision === 1);
  const same = await update({ live_summary: '等待确认', active_constraints: [{ text: '只交草图' }],
    replace_steps: true, steps: [step] });
  expect('Progress and retransmission preserve the same scope', same.goal_revision === original.goal_revision &&
    same.gate.gate_id === original.gate.gate_id && same.gate.locked);
  const changed = await update({ active_constraints: ['只交线稿，不上色'] });
  expect('A real change invalidates the previous gate exactly once', changed.goal_revision === same.goal_revision + 1 &&
    changed.gate.locked && changed.gate.gate_id !== same.gate.gate_id &&
    changed.gate.locked_goal_revision === changed.goal_revision);
  const stale = await approve(same);
  const empty = await http('POST', url, { action: 'approve_gate' });
  const resume = await http('POST', url, { action: 'resume', goal_revision: changed.goal_revision, revision: changed.revision });
  const current = await read();
  expect('Ordinary resume cannot bypass a locked stage even at the current revision',
    resume.status === 409 && resume.body.code === 'gate_locked' && current.gate.locked);
  expect('Missing or old approval cannot consume the new gate', stale.status === 409 && stale.body.code === 'gate_stale' &&
    empty.status === 409 && empty.body.code === 'gate_version_required' && current.gate.locked &&
    current.gate.gate_id === changed.gate.gate_id);
  run.approving = true;
  const attempts = await Promise.all([approve(current), approve(current)]);
  const accepted = attempts.find(r => r.status === 200);
  const loser = attempts.find(r => r.status === 409);
  const released = await read();
  expect('Two clients can release the same version only once', accepted?.body.task?.id === original.id &&
    loser?.body.code === 'gate_already_unlocked' && released.gate.locked === false &&
    released.gate.consumed_evidence_ids.length === 1 && released.gate.released_by?.kind === 'user');
}
