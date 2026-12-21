export async function execute({ api, rooms, bots, opt }, { expect, http, pauseChatBots }) {
  // An unanswered opening can wake the lead while this case is archiving and restoring the room.
  if (opt.mode === 'scripted') await pauseChatBots();
  const opening = '首批校样只登记目录 R-17。';
  const created = await api.post('/rooms', { mode: 'group', title: '校样目录', members: [bots.editor],
    attached_workspaces: [rooms.desk.workspaceId], lead_bot: bots.lead, opening_message: opening, clientId: 'open-catalog' });
  const path = '/rooms/' + created.id;
  const first = await api.get(path);
  const marker = first.messages.find(m => m.content === opening);
  const initialMembers = ['user', bots.lead, bots.editor].sort();
  expect('02.01 a shared project has separate room workspaces, the selected team and one opening',
    first.room.name === '校样目录' && first.room.attached_workspaces?.[0]?.id === rooms.desk.workspaceId &&
    first.room.room_workspace?.id && first.room.room_workspace.id !== rooms.desk.roomWorkspaceId &&
    first.room.lead_bot_id === bots.lead && JSON.stringify(first.room.members.toSorted()) === JSON.stringify(initialMembers) &&
    marker?.senderId === 'user' && marker.roomId === created.id && first.messages.filter(m => m.content === opening).length === 1,
    { id: created.id, openingId: marker?.id, members: first.room.members });

  const copyB = (await api.get(path)).room;
  const renamed = await api.request(path, 'PATCH', { title: '春季校样目录', revision: first.room.revision });
  const editB = { pin_add: [{ kind: 'event', id: marker.id }], revision: copyB.revision };
  const stale = await http('PATCH', path, editB);
  const afterConflict = (await api.get(path)).room;
  expect('02.03 stale pin is rejected while the earlier title remains',
    stale.status === 409 && stale.body?.code === 'revision_conflict' && afterConflict.name === renamed.name &&
    afterConflict.revision === renamed.revision && !afterConflict.pins.some(p => p.id === marker.id),
    { status: stale.status, code: stale.body?.code, revision: afterConflict.revision });
  await api.request(path, 'PATCH', { ...editB, revision: afterConflict.revision });
  const pinned = (await api.get(path)).room;
  expect('02.03 fresh edit preserves both intentions', pinned.name === '春季校样目录' &&
    pinned.pins.filter(p => p.kind === 'event' && p.id === marker.id).length === 1 && pinned.revision > renamed.revision);

  const archived = await api.post(path + '/archive', { revision: pinned.revision });
  const listings = await api.get('/state');
  expect('02.05 only the archived listing contains the original room', !listings.rooms.some(r => r.id === created.id) &&
    listings.archivedRooms.filter(r => r.id === created.id && r.archived_at).length === 1);
  await api.post(path + '/restore', { revision: archived.revision });
  const restored = await api.get(path);
  const active = await api.get('/state');
  expect('02.05 restoration keeps original id, members, pin and opening; there is one active copy',
    active.rooms.filter(r => r.name === pinned.name).length === 1 && active.rooms.some(r => r.id === created.id) &&
    !active.archivedRooms.some(r => r.id === created.id) && restored.room.id === created.id &&
    restored.room.room_workspace?.id === first.room.room_workspace.id &&
    restored.room.attached_workspaces?.[0]?.id === rooms.desk.workspaceId &&
    JSON.stringify(restored.room.members.toSorted()) === JSON.stringify(initialMembers) &&
    restored.room.pins.some(p => p.id === marker.id) && restored.messages.filter(m => m.id === marker.id && m.content === opening).length === 1,
    { id: restored.room.id, opening: marker.id });
}
