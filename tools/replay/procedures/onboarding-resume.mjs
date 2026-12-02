export async function execute(run, { expect, restart }) {
  const { api, bots, rooms } = run;
  const initial = await api.get('/state');
  const maintenanceId = initial.onboarding.roomId;
  const identity = state => ['group-lead', 'eggbot'].map(role =>
    state.bots.filter(bot => bot.role_id === role).map(bot => bot.id));
  const expected = [[bots.lead], [bots.egg]];
  const sameIdentities = state => JSON.stringify(identity(state)) === JSON.stringify(expected);
  const membersMatch = state => [maintenanceId, rooms.desk.id].every(id => {
    const room = state.rooms.find(item => item.id === id);
    return room?.members.includes(bots.lead) && room.members.includes(bots.egg);
  });
  expect('01.01 fresh instance has the two distinct roles and their ordinary and maintenance room memberships',
    bots.lead !== bots.egg && maintenanceId !== rooms.desk.id && sameIdentities(initial) && membersMatch(initial),
    { roles: identity(initial), maintenanceId, group: rooms.desk.id });

  const path = '/rooms/' + maintenanceId + '/messages';
  const beforeMessages = (await api.get(path)).messages.map(m => m.id);
  const choice = await api.post('/onboarding/start', { chooseEngine: true });
  expect('01.04 selecting an engine is a persisted unfinished stage', choice.status === 'choosing_engine' && choice.hasActiveModel);
  await restart();
  const resumed = await api.get('/onboarding');
  expect('01.04 interrupted onboarding returns to the original choice and maintenance room',
    resumed.status === choice.status && resumed.startedAt === choice.startedAt && resumed.roomId === maintenanceId);
  const afterRestart = await api.get('/state');
  expect('01.01 restart preserves original role IDs and both room memberships', sameIdentities(afterRestart) && membersMatch(afterRestart));
  const skipped = await api.post('/onboarding/start', { skipEngine: true });
  expect('01.04 explicit skip ends onboarding', skipped.status === 'completed' && Boolean(skipped.completedAt));
  await restart();
  const finished = await api.get('/onboarding');
  const reopened = await api.get('/state');
  const afterMessages = (await api.get(path)).messages.map(m => m.id);
  expect('01.04 reopening the completed flow preserves completion, original roles and maintenance work',
    finished.status === 'completed' && finished.completedAt === skipped.completedAt &&
    sameIdentities(reopened) && JSON.stringify(afterMessages) === JSON.stringify(beforeMessages),
    { stage: finished.status, roleIds: identity(reopened), maintenanceMessages: afterMessages });
}
