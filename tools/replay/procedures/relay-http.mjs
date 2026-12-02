import { randomUUID } from 'node:crypto';

export const actor = suffix => ({ username: 'replay-' + suffix, password: randomUUID(), displayName: '编目员 ' + suffix });
export async function peerHttp(base, path, { method = 'GET', token, headers = {}, body } = {}) {
  const res = await fetch(new URL(path, base), { method, redirect: 'error', signal: AbortSignal.timeout(32000),
    headers: { ...(token && { authorization: 'Bearer ' + token }), ...(body && { 'content-type': 'application/json' }), ...headers },
    ...(body && { body: JSON.stringify(body) }) });
  const data = res.headers.get('content-type')?.includes('application/json') ? await res.json() : await res.text();
  return { status: res.status, data };
}
export async function registerNode(web, hub, account, invite, nodeName) {
  return peerHttp(web.url, '/hub/auth/register', { method: 'POST', token: web.accessToken,
    body: { ...account, inviteCode: invite, nodeName, hubUrl: hub.url } });
}
