export async function execute(run, { expect, restart }) {
  const { api, bots, rooms } = run;
  const initial = await api.get('/state');
  const maintenanceId = initial.onboarding.roomId;
  const hubId = initial.rooms.find(room => room.is_hub)?.id;
  const ids = [maintenanceId, hubId, rooms.desk.id];
  const sameTeam = state => state.bots.length === 1 && state.bots[0].role_id === 'group-lead' &&
    state.bots[0].id === bots.lead && ids.every(id => {
      const room = state.rooms.find(item => item.id === id);
      return room?.lead_bot_id === bots.lead && room.members.length === 2 &&
        room.members.includes('user') && room.members.includes(bots.lead);
    });
  expect('01.01 one Summon leads maintenance, hub and a new group without an implicit specialist',
    new Set(ids).size === 3 && initial.rooms.some(r => r.is_maintenance && r.id === maintenanceId) && sameTeam(initial),
    { lead: bots.lead, maintenanceId, hubId, group: rooms.desk.id });

  const path = '/rooms/' + maintenanceId + '/messages';
  const beforeMessages = (await api.get(path)).messages.map(m => m.id);
  expect('01.04 a configured model permits entry without choosing an engine',
    initial.onboarding.hasActiveModel && initial.onboarding.status === 'completed');
  await restart();
  const resumed = await api.get('/onboarding');
  expect('01.04 reopening before explicit setup retains the active model and maintenance room',
    resumed.status === 'completed' && resumed.hasActiveModel && resumed.roomId === maintenanceId);
  const afterRestart = await api.get('/state');
  expect('01.01 restart preserves the lead and all three teams', sameTeam(afterRestart));
  const skipped = await api.post('/onboarding/start', { skipEngine: true });
  expect('01.04 explicit skip ends onboarding', skipped.status === 'completed' && Boolean(skipped.completedAt));
  await restart();
  const finished = await api.get('/onboarding');
  const reopened = await api.get('/state');
  const afterMessages = (await api.get(path)).messages.map(m => m.id);
  expect('01.04 reopening the completed flow preserves completion, original roles and maintenance work',
    finished.status === 'completed' && finished.completedAt === skipped.completedAt &&
    finished.startedAt === skipped.startedAt && finished.roomId === maintenanceId &&
    sameTeam(reopened) && JSON.stringify(afterMessages) === JSON.stringify(beforeMessages),
    { stage: finished.status, lead: bots.lead, maintenanceMessages: afterMessages });
}
