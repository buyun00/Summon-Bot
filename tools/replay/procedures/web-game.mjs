export async function execute(run, { startWeb, expect }) {
  const web = await startWeb({ gameExports: [{ id: 'exhibit', room: 'desk', title: '编目游戏' }] });
  const open = (url, headers = {}) => fetch(new URL(url, web.url), { headers, signal: AbortSignal.timeout(6000) });
  const headers = { authorization: 'Bearer ' + web.accessToken };
  async function launch(version) {
    const page = await open('/api/games/exhibit/' + version + '/', headers);
    const path = (await page.text()).match(/<iframe\b[^>]*\bsrc="([^"]+)"/u)?.[1];
    expect('16.06 launcher returns the selected published version ' + version, page.ok && path?.includes('/_play/' + version + '/'),
      { version, status: page.status });
    return new URL(path, web.url);
  }
  const spring = await launch('spring');
  const historical = await open(new URL('old.txt', spring));
  const current = await launch('winter');
  const [entry, clue, unpublished, former] = await Promise.all([
    open(current), open(new URL('clue.txt', current)), open(new URL('notes.txt', current)), open(new URL('old.txt', current)),
  ]);
  expect('16.06 each launcher serves its own published entry and media type', historical.ok &&
    await historical.text() === 'SPRING-43' && entry.ok && (await entry.text()).includes('冬季展览') &&
    clue.ok && clue.headers.get('content-type')?.startsWith('text/plain') && await clue.text() === 'WINTER-68');
  expect('16.06 ordinary draft and spring-only asset are absent from the winter version',
    unpublished.status === 404 && former.status === 404, { draft: unpublished.status, previous: former.status });
}
