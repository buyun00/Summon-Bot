export async function execute({ api, rooms }, { expect, http }) {
  const file = { space: { kind: 'room', id: rooms.desk.id }, path: 'catalog.txt' };
  const original = await api.post('/files', { ...file, content_or_source: '纸本 12' });
  const path = '/files/' + original.id;
  const [copyA, copyB] = await Promise.all([api.get(path), api.get(path)]);
  const updated = await api.post('/files', { ...file, revision: copyA.revision, content_or_source: '纸本 17' });
  const stale = await http('POST', '/files', { ...file, revision: copyB.revision, content_or_source: '纸本 99' });
  const current = await api.get(path);
  const historic = await api.get(path + '?revision=' + copyB.revision);
  expect('10.04 stale writer gets revision_conflict', stale.status === 409 && stale.body?.code === 'revision_conflict',
    { status: stale.status, error: stale.body?.code });
  expect('10.04 the original reference returns its old contents and current returns the winning write',
    updated.id === original.id && current.id === historic.id && current.space?.id === file.space.id &&
    current.revision === updated.revision && current.revision > copyB.revision && historic.revision === copyB.revision &&
    current.content === '纸本 17' && historic.content === '纸本 12' && historic.latest_revision === current.revision,
    { file: current.id, historical: historic.revision, current: current.revision });
}
