import { roomHistory } from './room-inputs.mjs';

async function open(base, path, init = {}) {
  return fetch(new URL(path, base), { redirect: 'error', signal: AbortSignal.timeout(6000), ...init });
}
async function login(web) {
  const r = await open(web.url, '/auth/session', { method: 'POST', headers: { authorization: 'Bearer ' + web.accessToken } });
  return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0], authenticated: (await r.json()).authenticated };
}
export async function execute(run, { expect, startWeb, stopWeb, pauseChatBots }) {
  await pauseChatBots();
  const { api, rooms } = run, id = rooms.desk.id;
  const messagePath = '/api/rooms/' + id + '/messages';
  const file = await api.post('/attachments', { name: 'entry.txt', data: Buffer.from('SCROLL-119').toString('base64'), mimeType: 'text/plain' });
  const marker = await api.post('/rooms/' + id + '/messages', { text: '该群校样卷号为 WEB-314', clientId: 'facade-mark', attachments: [file.id] });
  let web = await startWeb();
  const anonymous = await open(web.url, '/');
  const auth = await login(web);
  expect('Web session is issued through the actual login route', auth.status === 200 && auth.authenticated && Boolean(auth.cookie));
  const headers = { cookie: auth.cookie, 'x-summon-protocol': String(api.protocol) };
  const resource = marker.message.attachments[0].url;
  const readMarker = async () => {
    const r = await open(web.url, messagePath, { headers });
    return r.ok && (await r.json()).messages.some(m => m.id === marker.message.id && m.content.includes('WEB-314'));
  };
  if (run.spec.id === 'web-cookie') {
    const page = await open(web.url, '/', { headers });
    const freshTab = await open(web.url, messagePath, { headers: { 'x-summon-protocol': String(api.protocol) } });
    const anonPage = await anonymous.text();
    expect('16.01 anonymous page contains only the login shell and another client cannot read workspace data',
      anonymous.status === 401 && anonPage.includes('type="password"') && !anonPage.includes('WEB-314') && freshTab.status === 401);
    const connects = [];
    for (let i = 0; i < 2; i++) {
      const feed = await open(web.url, '/api/stream', { headers });
      const reader = feed.body.getReader();
      try {
        const first = new TextDecoder().decode((await reader.read()).value);
        connects.push(feed.ok && first.includes('connected'));
      } finally { await reader.cancel().catch(() => {}); }
    }
    expect('16.01 authenticated refresh serves the application and the user can read their original room',
      page.status === 200 && (await page.text()).includes('id="main-content"') && connects.every(Boolean) && await readMarker());
  } else if (run.spec.id === 'web-rotation') {
    expect('16.02 old token and cookie were usable before rotation', await readMarker() && (await open(web.url, resource, { headers })).status === 200);
    const oldToken = web.accessToken;
    await stopWeb();
    web = await startWeb({ rotateToken: true });
    const next = await login(web);
    // The disposable listener can acquire a different port, which changes the local cookie name.
    headers.cookie = next.cookie.split('=')[0] + '=' + auth.cookie.slice(auth.cookie.indexOf('=') + 1);
    const results = [];
    for (const path of ['/', resource, '/api/stream']) {
      const old = await open(web.url, path, { headers });
      results.push(old.status);
      await old.body?.cancel();
    }
    const wrong = await open(web.url, '/auth/session', { method: 'POST', headers: { authorization: 'Bearer ' + oldToken } });
    headers.cookie = next.cookie;
    expect('16.02 old credentials fail on page, stream and file while the new session restores the original group',
      wrong.status === 401 && results.every(s => s === 401) && next.authenticated && await readMarker() &&
      await (await open(web.url, resource, { headers })).text() === 'SCROLL-119', { oldStatuses: results });
  } else if (run.spec.id === 'web-limits') {
    await checkRateLimit({ web, messagePath, headers, api, id, expect });
  } else {
    await checkResources({ web, resource, messagePath, headers, api, id, expect });
  }
}

async function checkRateLimit({ web, messagePath, headers, api, id, expect }) {
  const bad = [];
  for (let attempt = 0; attempt < 21; attempt++) {
    const r = await open(web.url, '/auth/session', { method: 'POST', headers: { authorization: 'Bearer invalid-replay-token' } });
    bad.push({ status: r.status, retryAfter: Number(r.headers.get('retry-after')) });
    await r.body?.cancel();
    if (r.status === 429) break;
  }
  const active = await open(web.url, messagePath, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ text: '限流窗口仍可归档', clientId: 'during-rate-limit' }) });
  const accepted = await active.json();
  const readback = await open(web.url, messagePath, { headers });
  const webMessages = (await readback.json()).messages || [];
  expect('16.03 ordinary failed logins reach the configured limit and provide a positive retry window',
    bad.some(r => r.status === 401) && bad.at(-1).status === 429 && bad.at(-1).retryAfter > 0);
  expect('16.03 an already authenticated user posts and reads one new message during the limit',
    active.ok && readback.ok && webMessages.filter(m => m.id === accepted.message?.id &&
      m.clientId === 'during-rate-limit' && m.content === '限流窗口仍可归档').length === 1 &&
    (await roomHistory(api, id)).filter(m => m.id === accepted.message?.id).length === 1,
    { webPost: active.status, webGet: readback.status, message: accepted.message?.id });
}

async function checkResources({ web, resource, messagePath, headers, api, id, expect }) {
  const fileResult = await open(web.url, resource, { headers });
  const internal = await open(web.url, '/api/internal/webhooks-sync', { headers });
  const controller = new AbortController();
  const stream = await open(web.url, '/api/stream', { headers, signal: controller.signal });
  const reader = stream.body.getReader(), decoder = new TextDecoder();
  try {
    const initial = decoder.decode((await reader.read()).value);
    const posted = await api.post('/rooms/' + id + '/messages', { text: '流中更新 EV-97', clientId: 'stream-event' });
    let wire = '';
    while (!wire.includes('"type":"message"')) {
      const next = await reader.read();
      if (next.done) break;
      wire += decoder.decode(next.value, { stream: true });
    }
    const refreshed = await (await open(web.url, messagePath, { headers })).json();
    expect('16.05 file, SSE invalidation and internal resource have distinct public behavior',
      await fileResult.text() === 'SCROLL-119' && internal.status === 404 && stream.status === 200 &&
      stream.headers.get('content-type')?.includes('text/event-stream') && initial.includes('connected') &&
      wire.includes('"type":"message"') && !wire.includes(posted.message.content) &&
      refreshed.messages.some(m => m.id === posted.message.id && m.content === '流中更新 EV-97'),
      { internal: internal.status, posted: posted.message.id });
  } finally { controller.abort(); await reader.cancel().catch(() => {}); }
}
