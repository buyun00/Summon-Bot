import { clientIp, createRateLimiter, json, readJsonBody } from './http.mjs';

function parseAvatarDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') {
    throw Object.assign(new Error('头像格式无效，请上传 JPG、PNG 或 WebP 图片'), { status: 400, code: 'invalid_avatar' });
  }
  const match = dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/i);
  if (!match) {
    throw Object.assign(new Error('头像格式无效，请上传 JPG、PNG 或 WebP 图片'), { status: 400, code: 'invalid_avatar' });
  }
  const mime = match[1].toLowerCase();
  const buf = Buffer.from(match[2], 'base64');
  if (!buf.length || buf.length > 1024 * 1024) {
    throw Object.assign(new Error('头像不能超过 1 MB，请换一张图片'), { status: 413, code: 'avatar_too_large' });
  }
  const validMagic =
    (mime === 'image/jpeg' && buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ||
    (mime === 'image/png' && buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) ||
    (mime === 'image/webp' && buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP');
  if (!validMagic) {
    throw Object.assign(new Error('头像图片内容无效，请换一张图片'), { status: 400, code: 'invalid_avatar' });
  }
  return { buf, mime };
}

function isHttpsRequest(req, trustProxy) {
  if (req.socket?.encrypted) return true;
  if (trustProxy) {
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
    if (proto === 'https') return true;
  }
  return false;
}

function parseCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${name}=`)) return trimmed.slice(name.length + 1);
  }
  return '';
}

export function createHubAccounts({ store, trustProxy, maxUploadMb, protocolVersion, broadcastUser }) {
  const authRateLimit = createRateLimiter({ maxPerKey: 25, maxGlobal: 300, windowMs: 60_000 });

  function sessionCookieName(req) {
    return isHttpsRequest(req, trustProxy) ? '__Host-summon_hub_session' : 'summon_hub_session';
  }

  function buildSessionCookie(req, token, clear = false) {
    const secure = isHttpsRequest(req, trustProxy);
    const name = sessionCookieName(req);
    if (clear) return `${name}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
    return `${name}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${secure ? '; Secure' : ''}`;
  }

  function authenticateRequest(req) {
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      return store.verifySessionToken(token);
    }
    const cookieToken = parseCookie(req, sessionCookieName(req));
    if (cookieToken) return store.verifySessionToken(cookieToken);
    return null;
  }

  async function register(req, res) {
    if (!authRateLimit(clientIp(req, trustProxy))) {
      return json(res, 429, { error: '操作过于频繁，请一分钟后重试', code: 'rate_limited' }, { 'Retry-After': '60' });
    }
    const body = await readJsonBody(req);
    const user = store.registerWithInvite({
      inviteCode: body.inviteCode,
      username: body.username,
      password: body.password,
      displayName: body.displayName,
    });
    const session = store.createSession(user.id, {
      kind: body.clientType || 'web',
      label: body.deviceLabel || body.clientType || 'web',
    });
    const headers = (!body.clientType || body.clientType === 'web')
      ? { 'Set-Cookie': buildSessionCookie(req, session.token) }
      : {};
    return json(res, 201, {
      user,
      session: { id: session.id, kind: session.kind, label: session.label, expiresAt: session.expiresAt },
      token: session.token,
      maxUploadMb,
      protocolVersion: protocolVersion,
    }, headers);
  }

  async function login(req, res) {
    if (!authRateLimit(clientIp(req, trustProxy))) {
      return json(res, 429, { error: '登录尝试过于频繁，请一分钟后重试', code: 'rate_limited' }, { 'Retry-After': '60' });
    }
    const body = await readJsonBody(req);
    const user = store.authenticateUser(body.username, body.password);
    if (!user) return json(res, 401, { error: '用户名或密码错误', code: 'invalid_credentials' });
    const session = store.createSession(user.id, {
      kind: body.clientType || 'web',
      label: body.deviceLabel || body.clientType || 'web',
    });
    const headers = (!body.clientType || body.clientType === 'web')
      ? { 'Set-Cookie': buildSessionCookie(req, session.token) }
      : {};
    return json(res, 200, {
      user,
      session: { id: session.id, kind: session.kind, label: session.label, expiresAt: session.expiresAt },
      token: session.token,
      maxUploadMb,
      protocolVersion: protocolVersion,
    }, headers);
  }

  function logout(req, res, user, session) {
    store.deleteSession(user.id, session.id);
    return json(res, 200, { ok: true }, { 'Set-Cookie': buildSessionCookie(req, '', true) });
  }

  async function changePassword(req, res, user, session) {
    const body = await readJsonBody(req);
    const valid = store.authenticateUser(user.username, body.currentPassword);
    if (!valid) return json(res, 401, { error: '当前密码不正确', code: 'invalid_credentials' });
    store.updatePassword(user.id, body.newPassword, session.id);
    return json(res, 200, { ok: true });
  }

  async function updateProfile(req, res, user) {
    const body = await readJsonBody(req);
    const updated = store.updateUserProfile(user.id, { displayName: body.displayName });
    broadcastUser(user.id, { type: 'user.profile', user: updated });
    return json(res, 200, { user: updated });
  }

  function getAvatar(req, res, user) {
    const avatar = store.getUserAvatar(user.id);
    if (!avatar) return json(res, 404, { error: '尚未设置头像', code: 'avatar_not_found' });
    res.writeHead(200, {
      'Content-Type': avatar.mime,
      'Cache-Control': 'private, max-age=31536000, immutable',
      'Content-Length': String(avatar.data.length),
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : avatar.data);
    return;
  }

  async function updateAvatar(req, res, user) {
    const body = await readJsonBody(req, 2 * 1024 * 1024);
    const { buf, mime } = parseAvatarDataUrl(body.dataUrl);
    const updated = store.updateUserAvatar(user.id, buf, mime);
    broadcastUser(user.id, { type: 'user.profile', user: updated });
    return json(res, 200, { user: updated });
  }

  function clearAvatar(res, user) {
    const updated = store.clearUserAvatar(user.id);
    broadcastUser(user.id, { type: 'user.profile', user: updated });
    return json(res, 200, { user: updated });
  }

  async function admin(req, res, pathname, user) {
    let match;
    if (user.role !== 'admin') return json(res, 403, { error: '需要管理员权限', code: 'forbidden' });
    if (pathname === '/hub/admin/invites' && req.method === 'GET') {
      return json(res, 200, { invites: store.listInvites() });
    }
    if (pathname === '/hub/admin/invites' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const invite = store.createInvite({
        code: body.code || undefined,
        role: body.role === 'admin' ? 'admin' : 'user',
        createdBy: user.username,
        note: body.note || '',
        maxUses: Number(body.maxUses) || 1,
        expiresAt: body.expiresDays ? new Date(Date.now() + Number(body.expiresDays) * 86400000).toISOString() : null,
      });
      return json(res, 201, { invite });
    }
    if ((match = pathname.match(/^\/hub\/admin\/invites\/([^/]+)$/)) && req.method === 'DELETE') {
      const ok = store.revokeInvite(decodeURIComponent(match[1]));
      return json(res, ok ? 200 : 404, ok ? { revoked: true } : { error: '未找到邀请码' });
    }
    if (pathname === '/hub/admin/users' && req.method === 'GET') {
      return json(res, 200, { users: store.listUsers() });
    }
    if ((match = pathname.match(/^\/hub\/admin\/users\/([^/]+)$/)) && req.method === 'PATCH') {
      const targetId = decodeURIComponent(match[1]);
      const body = await readJsonBody(req);
      if (typeof body.disabled === 'boolean') {
        if (targetId === user.id && body.disabled) return json(res, 400, { error: '不能停用当前管理员账号' });
        store.setUserDisabled(targetId, body.disabled);
      }
      return json(res, 200, { user: store.getUserById(targetId) });
    }
    return json(res, 404, { error: '未找到管理接口' });
  }

  return {
    authenticateRequest, register, login, logout, changePassword, updateProfile,
    getAvatar, updateAvatar, clearAvatar, admin,
  };
}
