import { summonHubRoomId } from '../../../capabilities/bot-management/roles.mjs';

export async function execute({ api, rooms, bots }, { expect, restart, reconnect }) {
  await api.request('/proactive-settings', 'PATCH', {
    implicit_proactive_enabled: true, quiet_hours: { enabled: false },
  });
  const finish = async (room, title) => {
    const path = '/rooms/' + room.id + '/tasks';
    const task = await api.post(path, { title, owner: bots.lead, intent: 'execute' });
    const done = await api.post(path + '/' + task.id, { status: 'completed', live_summary: title });
    return { result_id: 'task:' + done.id, result_revision: done.goal_revision, room_id: room.id };
  };
  const pending = async () => (await api.get('/cognition/overview')).undisplayed_results;
  const cards = async () => (await api.get('/rooms/' + summonHubRoomId + '/messages?limit=100')).messages
    .filter(m => m.card?.delivery_meta?.result_id?.startsWith('digest:'));
  const presence = composing => api.post('/presence/transition', {
    device_id: 'desktop', type: 'focus_return', room_id: summonHubRoomId, visible: true, composing,
  });
  const visible = (device_id, room_id, visible_results) => api.post('/delivery/visibility',
    { device_id, room_id, visible_results });
  const art = await finish(rooms.art, 'ART-552');
  const audio = await finish(rooms.audio, 'SOUND-653');
  const ids = [art.result_id, audio.result_id];
  const pendingItems = async () => (await pending()).filter(r => ids.includes(r.result_id));
  expect('Both completed goals are still unseen', (await pendingItems()).length === 2);
  await visible('phone', rooms.art.id, []);
  const typing = await presence(true);
  expect('Being online or typing does not display a result or generate a digest',
    typing.yielded && typing.reason === 'user_composing' && (await cards()).length === 0 &&
    (await pendingItems()).length === 2);
  const first = await presence(false);
  const messages = await cards();
  const card = messages[0]?.card;
  expect('One hub message groups exactly the two new results', first.digest_count === 2 && messages.length === 1 &&
    messages[0].id === first.message_id && card.summary.includes('ART-552') && card.summary.includes('SOUND-653'));
  const bundled = (await pending()).find(r => r.result_id === card.delivery_meta.result_id);
  expect('The bundle retains both result IDs and versions and sending alone does not display them',
    bundled?.bundled_results?.length === 2 && [art, audio].every(x => bundled.bundled_results.some(
      r => r.result_id === x.result_id && r.result_revision === x.result_revision)) && (await pendingItems()).length === 2);
  await reconnect();
  const firstView = await visible('phone', summonHubRoomId, [card.delivery_meta]);
  const retry = await visible('phone', summonHubRoomId, [card.delivery_meta]);
  await visible('desktop', summonHubRoomId, [card.delivery_meta]);
  expect('One real visible ID consumes its children, retries are idempotent', firstView.updated_count === 1 &&
    retry.updated_count === 0 && (await pendingItems()).length === 0);
  // Start a fresh process so the in-memory presence throttle cannot hide duplicate delivery.
  await restart();
  const again = await presence(false);
  expect('A cold return cannot recreate a previously displayed bundle', !again.digest_count &&
    (await cards()).length === 1 && (await pendingItems()).length === 0);
  const taskUrl = '/rooms/' + rooms.art.id + '/tasks/' + art.result_id.slice(5);
  const reopened = await api.post(taskUrl, {
    status: 'active', title: 'ART-552 第二版', active_constraints: ['补上结论'],
    replace_steps: true, steps: [{ id: 'conclusion', title: '补上结论', owner: bots.lead, status: 'in_progress' }],
  });
  expect('The next version has real remaining work', reopened.status === 'active' &&
    reopened.goal_revision > art.result_revision);
  const revision = await api.post(taskUrl, { status: 'completed', live_summary: '已补上结论' });
  const beforeRetry = await pendingItems();
  expect('The new delivery exists before the old device reports visibility',
    revision.status === 'completed' && beforeRetry.length === 1 && beforeRetry[0].result_id === art.result_id &&
    beforeRetry[0].result_revision === revision.goal_revision);
  await visible('phone', rooms.art.id, [art]);
  const outstanding = await pendingItems();
  expect('A stale visibility update cannot consume the next revision of the same task',
    revision.goal_revision > art.result_revision && outstanding.length === 1 &&
    outstanding[0].result_id === art.result_id && outstanding[0].result_revision === revision.goal_revision);
  await visible('desktop', rooms.art.id, [{ ...art, result_revision: revision.goal_revision }]);
  expect('The current version clears only after an exact visibility report', (await pendingItems()).length === 0);
}
