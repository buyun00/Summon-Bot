export async function execute({ api, rooms }, { http, expect, restart }) {
  const draft = await api.post('/mandates', { title: '仅调查工具变化', room_id: rooms.desk.id,
    scope: { rooms: [rooms.desk.id] }, allowed_actions: ['discover'], resources: { engines: ['codex'] } });
  const action = (op, version) => http('POST', '/mandates/' + draft.id + '/' + op, { version });
  const read = async () => (await api.get('/mandates?room=' + rooms.desk.id)).items.find(m => m.id === draft.id);
  expect('Creating a draft does not authorize execution', draft.status === 'draft' && !draft.confirmed_at);
  const active = await action('confirm', draft.version);
  const stale = await action('confirm', draft.version);
  expect('Confirm binds the shown version and an old confirmation cannot be replayed',
    active.status === 200 && active.body.status === 'active' && active.body.version === draft.version + 1 &&
    stale.status === 409 && stale.body.code === 'mandate_stale');
  const pause = await action('pause', active.body.version);
  const paused = await read();
  const staleResume = await action('resume', active.body.version);
  expect('Pausing invalidates an outstanding resume', pause.status === 200 && paused.status === 'paused' &&
    staleResume.status === 409 && staleResume.body.code === 'mandate_stale');
  const resume = await action('resume', paused.version);
  expect('A current resume keeps the original scope', resume.status === 200 && resume.body.status === 'active' &&
    resume.body.allowed_actions.join() === 'discover' && resume.body.scope.rooms.join() === rooms.desk.id);
  const revoke = await action('revoke', resume.body.version);
  await restart();
  const closed = await read();
  const retry = await action('confirm', closed.version);
  expect('Revocation survives restart and refuses reactivation', revoke.status === 200 &&
    closed.status === 'revoked' && retry.status === 409 && retry.body.code === 'mandate_closed' &&
    (await read()).status === 'revoked');
}
