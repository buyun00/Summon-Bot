export async function execute({ api, rooms, opt }, { expect, http, pauseChatBots }) {
  if (opt.mode === 'scripted') await pauseChatBots();
  const path = '/rooms/' + rooms.desk.id + '/messages';
  const fixtures = [
    { name: 'stamp.png', mimeType: 'image/png', bytes: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+nnV0AAAAASUVORK5CYII=', 'base64') },
    { name: 'catalog.md', mimeType: 'text/markdown', bytes: Buffer.from('春季编目编号 CAT-270') },
    { name: 'tile.bin', mimeType: 'application/octet-stream', bytes: Buffer.from([0, 81, 12, 176, 64, 255]) },
    ...Array.from({ length: 6 }, (_, i) => ({ name: 'note-' + i + '.txt', mimeType: 'text/plain', bytes: Buffer.from('note-' + i) })),
  ];
  const uploads = [];
  for (const f of fixtures) uploads.push(await api.post('/attachments', { name: f.name, mimeType: f.mimeType, data: f.bytes.toString('base64') }));
  const selection = uploads.slice(0, 8).map(f => f.id);
  const failed = await http('POST', path, { clientId: 'too-many', text: '九份候选', attachments: uploads.map(f => f.id) });
  const before = (await api.get(path)).messages;
  expect('10.03 ninth attachment rejects the entire message', failed.status === 400 && /8/.test(failed.body?.error || '') &&
    !before.some(m => m.clientId === 'too-many' || m.content === '九份候选'), { status: failed.status });
  const sent = await api.post(path, { clientId: 'final-selection', text: '八份定稿', attachments: selection });
  const history = (await api.get(path)).messages;
  const record = history.find(m => m.id === sent.message.id);
  expect('10.03 corrected send publishes exactly the final eight files once',
    history.filter(m => m.senderId === 'user').length === 1 && JSON.stringify(record?.attachments.map(a => a.id)) === JSON.stringify(selection));

  for (const [i, f] of fixtures.slice(0, 3).entries()) {
    const ref = record.attachments[i];
    const downloaded = await fetch(new URL(ref.url, api.url), { headers: api.headers() });
    expect('10.02 original download matches ' + f.name,
      downloaded.status === 200 && ref.name === f.name && f.bytes.equals(Buffer.from(await downloaded.arrayBuffer())), { file: ref.id });
  }
  const [image, document, binary] = record.attachments;
  const preview = await fetch(new URL(image.previewUrl, api.url), { headers: api.headers() });
  const doc = await api.get('/files/' + document.id);
  const raw = await api.get('/files/' + binary.id);
  expect('10.02 only the raster has an image preview and only the document yields its synthetic text',
    preview.status === 200 && preview.headers.get('content-type')?.startsWith('image/png') &&
    fixtures[0].bytes.equals(Buffer.from(await preview.arrayBuffer())) && doc.content?.includes('CAT-270') &&
    !binary.previewUrl && !document.previewUrl && !raw.content && !binary.openUrl);
}
