import { actor, peerHttp } from './relay-http.mjs';

export async function execute(run, { startHub, expect }) {
  const hub = await startHub(), a = actor('account');
  const register = (user, invite) => peerHttp(hub.url, '/hub/auth/register', { method: 'POST', body: { ...user, inviteCode: invite } });
  const made = await register(a, hub.invite);
  const login = await peerHttp(hub.url, '/hub/auth/login', { method: 'POST', body: a });
  expect('17.01 registration and subsequent login identify the same synthetic user',
    made.status === 201 && login.status === 200 && made.data.user.id === login.data.user.id);
  const token = login.data.token;
  const invite = await peerHttp(hub.url, '/hub/admin/invites', { method: 'POST', token, body: { role: 'user', maxUses: 1 } });
  const revoke = await peerHttp(hub.url, '/hub/admin/invites/' + invite.data.invite.code, { method: 'DELETE', token });
  const unused = await register(actor('revoked'), invite.data.invite.code);
  expect('17.01 revoked invitation cannot create an account or issue a session', revoke.data.revoked &&
    unused.status >= 400 && unused.status < 500 && !unused.data.token);
  const nodes = await peerHttp(hub.url, '/hub/nodes', { token });
  const logout = await peerHttp(hub.url, '/hub/auth/logout', { method: 'POST', token, body: {} });
  const after = await peerHttp(hub.url, '/hub/nodes', { token });
  expect('17.01 logged-out credential loses node access', nodes.status === 200 && logout.status === 200 && after.status === 401);
}
