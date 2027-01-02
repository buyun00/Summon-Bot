import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const sha256 = value => createHash('sha256').update(value).digest('hex');

export function hashPassword(password) {
  const salt = randomBytes(16).toString('base64url');
  const derived = scryptSync(password, salt, 64).toString('base64url');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, stored) {
  if (typeof password !== 'string' || typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const expected = Buffer.from(parts[2], 'base64url');
  const actual = scryptSync(password, parts[1], expected.length);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString('base64url');
}

export function generateInviteCode(prefix = 'SUMMON') {
  if (process.env.SUMMON_RELAY_REGION === 'global') prefix = prefix.replace(/^SUMMON(?=-|$)/, 'SUMMON-GLOBAL');
  const raw = randomBytes(6).toString('hex').toUpperCase();
  return `${prefix}-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

export class RelayStore {
  constructor(dbPath) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'user',
        disabled INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS invites (
        code TEXT PRIMARY KEY,
        role TEXT NOT NULL DEFAULT 'user',
        created_by TEXT,
        note TEXT NOT NULL DEFAULT '',
        max_uses INTEGER NOT NULL DEFAULT 1,
        used_count INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT,
        revoked INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL DEFAULT 'web',
        label TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

      CREATE TABLE IF NOT EXISTS nodes (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        platform TEXT NOT NULL DEFAULT 'unknown',
        hostname TEXT NOT NULL DEFAULT '',
        secret_hash TEXT NOT NULL,
        last_seen_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_nodes_user ON nodes(user_id);

      CREATE TABLE IF NOT EXISTS push_devices (
        device_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token TEXT NOT NULL,
        bundle_id TEXT NOT NULL,
        environment TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_push_devices_user ON push_devices(user_id);

      CREATE TABLE IF NOT EXISTS push_queue (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        node_name TEXT NOT NULL,
        room_id TEXT NOT NULL,
        room_name TEXT NOT NULL DEFAULT '',
        room_mode TEXT NOT NULL DEFAULT 'group',
        sender_name TEXT NOT NULL DEFAULT '',
        message_id TEXT NOT NULL,
        preview TEXT NOT NULL DEFAULT '',
        device_id TEXT NOT NULL,
        notification_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_at INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS node_hooks (
        short_id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        webhook_id TEXT NOT NULL,
        room_id TEXT NOT NULL DEFAULT '',
        token_hash TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_node_hooks_node ON node_hooks(node_id);

      CREATE TABLE IF NOT EXISTS hook_queue (
        id TEXT PRIMARY KEY,
        node_id TEXT NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        short_id TEXT NOT NULL,
        webhook_id TEXT NOT NULL,
        content_type TEXT NOT NULL DEFAULT 'application/json',
        body_base64 TEXT NOT NULL DEFAULT '',
        idempotency_key TEXT NOT NULL,
        queued_at TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_at INTEGER NOT NULL DEFAULT 0,
        last_error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_hook_queue_node_due ON hook_queue(node_id, next_at, queued_at);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_hook_queue_dedup ON hook_queue(short_id, idempotency_key);
    `);
    const pushCols = new Set(this.db.prepare('PRAGMA table_info(push_queue)').all().map(col => col.name));
    if (!pushCols.has('room_name')) this.db.exec("ALTER TABLE push_queue ADD COLUMN room_name TEXT NOT NULL DEFAULT ''");
    if (!pushCols.has('room_mode')) this.db.exec("ALTER TABLE push_queue ADD COLUMN room_mode TEXT NOT NULL DEFAULT 'group'");
    if (!pushCols.has('sender_name')) this.db.exec("ALTER TABLE push_queue ADD COLUMN sender_name TEXT NOT NULL DEFAULT ''");
    if (!pushCols.has('preview')) this.db.exec("ALTER TABLE push_queue ADD COLUMN preview TEXT NOT NULL DEFAULT ''");
    const userCols = new Set(this.db.prepare('PRAGMA table_info(users)').all().map(col => col.name));
    if (!userCols.has('avatar_data')) this.db.exec('ALTER TABLE users ADD COLUMN avatar_data BLOB');
    if (!userCols.has('avatar_mime')) this.db.exec('ALTER TABLE users ADD COLUMN avatar_mime TEXT');
    if (!userCols.has('avatar_version')) this.db.exec('ALTER TABLE users ADD COLUMN avatar_version INTEGER NOT NULL DEFAULT 0');
  }

  close() {
    this.db.close();
  }

  ensureBootstrapInvite(preferredCode) {
    const userCount = this.db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
    const inviteCount = this.db.prepare('SELECT COUNT(*) AS n FROM invites WHERE revoked = 0 AND used_count < max_uses').get().n;
    if (userCount > 0 || inviteCount > 0) return null;
    const code = (preferredCode || generateInviteCode('SUMMON-ADMIN')).trim().toUpperCase();
    this.createInvite({ code, role: 'admin', note: 'Initial admin bootstrap invite', maxUses: 1 });
    return code;
  }

  createInvite({ code = generateInviteCode(), role = 'user', createdBy = null, note = '', maxUses = 1, expiresAt = null } = {}) {
    const normalized = String(code).trim().toUpperCase();
    if (!/^[A-Z0-9-]{6,48}$/.test(normalized)) throw new Error('邀请码格式无效');
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO invites (code, role, created_by, note, max_uses, used_count, expires_at, revoked, created_at)
      VALUES (?, ?, ?, ?, ?, 0, ?, 0, ?)
    `).run(normalized, role === 'admin' ? 'admin' : 'user', createdBy, String(note || '').slice(0, 120), Math.max(1, Number(maxUses) || 1), expiresAt || null, now);
    return this.getInvite(normalized);
  }

  getInvite(code) {
    return this.db.prepare('SELECT * FROM invites WHERE code = ?').get(String(code || '').trim().toUpperCase()) || null;
  }

  listInvites() {
    return this.db.prepare('SELECT * FROM invites ORDER BY created_at DESC LIMIT 200').all();
  }

  revokeInvite(code) {
    const res = this.db.prepare('UPDATE invites SET revoked = 1 WHERE code = ?').run(String(code || '').trim().toUpperCase());
    return res.changes > 0;
  }

  registerWithInvite({ inviteCode, username, password, displayName }) {
    const cleanUser = String(username || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{1,31}$/.test(cleanUser)) {
      throw Object.assign(new Error('用户名需为 2–32 位字母、数字、点、下划线或短横线'), { status: 400, code: 'invalid_username' });
    }
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      throw Object.assign(new Error('密码长度需在 8–128 位之间'), { status: 400, code: 'invalid_password' });
    }
    const cleanName = String(displayName || username || '').trim().slice(0, 48) || cleanUser;
    const cleanCode = String(inviteCode || '').trim().toUpperCase();

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const invite = this.db.prepare('SELECT * FROM invites WHERE code = ?').get(cleanCode);
      if (!invite || invite.revoked) {
        throw Object.assign(new Error('邀请码无效或已停用'), { status: 400, code: 'invalid_invite' });
      }
      if (invite.used_count >= invite.max_uses) {
        throw Object.assign(new Error('邀请码已用完'), { status: 400, code: 'invite_exhausted' });
      }
      if (invite.expires_at && Date.parse(invite.expires_at) <= Date.now()) {
        throw Object.assign(new Error('邀请码已过期'), { status: 400, code: 'invite_expired' });
      }
      const existing = this.db.prepare('SELECT id FROM users WHERE username = ?').get(cleanUser);
      if (existing) {
        throw Object.assign(new Error('该用户名已被注册'), { status: 409, code: 'username_taken' });
      }
      const existingUsers = this.db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
      const role = existingUsers === 0 || invite.role === 'admin' ? 'admin' : 'user';
      const id = randomUUID();
      const now = new Date().toISOString();
      this.db.prepare(`
        INSERT INTO users (id, username, display_name, password_hash, role, disabled, created_at)
        VALUES (?, ?, ?, ?, ?, 0, ?)
      `).run(id, cleanUser, cleanName, hashPassword(password), role, now);
      this.db.prepare('UPDATE invites SET used_count = used_count + 1 WHERE code = ?').run(cleanCode);
      this.db.exec('COMMIT');
      return this.getUserById(id);
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  authenticateUser(username, password) {
    const cleanUser = String(username || '').trim().toLowerCase();
    const row = this.db.prepare('SELECT * FROM users WHERE username = ?').get(cleanUser);
    if (!row || !verifyPassword(password, row.password_hash)) return null;
    if (row.disabled) throw Object.assign(new Error('该账号已被停用'), { status: 403, code: 'account_disabled' });
    return this.sanitizeUser(row);
  }

  sanitizeUser(row) {
    if (!row) return null;
    const avatarVersion = Number(row.avatar_version || 0);
    const hasAvatar = Boolean(row.avatar_mime && avatarVersion > 0);
    return {
      id: row.id,
      username: row.username,
      displayName: row.display_name,
      role: row.role,
      disabled: Boolean(row.disabled),
      avatarVersion,
      avatarUrl: hasAvatar ? `/hub/auth/avatar?v=${avatarVersion}` : null,
      createdAt: row.created_at,
    };
  }

  getUserById(id) {
    return this.sanitizeUser(this.db.prepare('SELECT id, username, display_name, role, disabled, avatar_mime, avatar_version, created_at FROM users WHERE id = ?').get(id));
  }

  listUsers() {
    return this.db.prepare('SELECT id, username, display_name, role, disabled, avatar_mime, avatar_version, created_at FROM users ORDER BY created_at DESC').all().map(row => this.sanitizeUser(row));
  }

  updateUserProfile(userId, { displayName } = {}) {
    const clean = typeof displayName === 'string' ? displayName.trim() : '';
    if (clean.length < 1 || clean.length > 24) {
      throw Object.assign(new Error('名字需要 1–24 个字'), { status: 400, code: 'invalid_display_name' });
    }
    this.db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(clean, userId);
    return this.getUserById(userId);
  }

  updateUserAvatar(userId, buffer, mime) {
    if (!Buffer.isBuffer(buffer) || !buffer.length) {
      throw Object.assign(new Error('头像数据无效'), { status: 400, code: 'invalid_avatar' });
    }
    const cleanMime = ['image/jpeg', 'image/png', 'image/webp'].includes(mime) ? mime : 'image/jpeg';
    this.db.prepare('UPDATE users SET avatar_data = ?, avatar_mime = ?, avatar_version = COALESCE(avatar_version, 0) + 1 WHERE id = ?')
      .run(buffer, cleanMime, userId);
    return this.getUserById(userId);
  }

  clearUserAvatar(userId) {
    this.db.prepare('UPDATE users SET avatar_data = NULL, avatar_mime = NULL, avatar_version = COALESCE(avatar_version, 0) + 1 WHERE id = ?')
      .run(userId);
    return this.getUserById(userId);
  }

  getUserAvatar(userId) {
    const row = this.db.prepare('SELECT avatar_data AS data, avatar_mime AS mime, avatar_version AS version FROM users WHERE id = ?').get(userId);
    if (!row || !row.data || !row.mime) return null;
    const data = Buffer.isBuffer(row.data) ? row.data : Buffer.from(row.data);
    return { data, mime: row.mime, version: Number(row.version || 0) };
  }

  setUserDisabled(id, disabled) {
    const res = this.db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(disabled ? 1 : 0, id);
    if (disabled) this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    return res.changes > 0;
  }

  updatePassword(userId, newPassword, keepSessionId = null) {
    if (typeof newPassword !== 'string' || newPassword.length < 8 || newPassword.length > 128) {
      throw Object.assign(new Error('密码长度需在 8–128 位之间'), { status: 400, code: 'invalid_password' });
    }
    this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(newPassword), userId);
    if (keepSessionId) {
      this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(userId, keepSessionId);
    } else {
      this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
    }
  }

  createSession(userId, { kind = 'web', label = '', ttlMs = 30 * 86400000 } = {}) {
    const id = randomUUID();
    const token = randomToken(32);
    const now = Date.now();
    const iso = new Date(now).toISOString();
    const expiresAt = now + ttlMs;
    const cleanKind = ['web', 'desktop', 'ios', 'android'].includes(kind) ? kind : 'web';
    const cleanLabel = String(label || cleanKind).trim().slice(0, 80);
    this.db.prepare(`
      INSERT INTO sessions (id, user_id, token_hash, kind, label, created_at, last_seen_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, userId, sha256(token), cleanKind, cleanLabel, iso, iso, expiresAt);
    return { id, token, kind: cleanKind, label: cleanLabel, expiresAt };
  }

  verifySessionToken(token) {
    if (typeof token !== 'string' || token.length < 20 || token.length > 256) return null;
    const row = this.db.prepare(`
      SELECT s.id AS sid, s.user_id, s.kind, s.label, s.created_at AS s_created_at, s.last_seen_at, s.expires_at,
             u.id, u.username, u.display_name, u.role, u.disabled, u.avatar_mime, u.avatar_version, u.created_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
    `).get(sha256(token));
    if (!row) return null;
    const now = Date.now();
    if (row.disabled || row.expires_at <= now) {
      this.db.prepare('DELETE FROM sessions WHERE id = ?').run(row.sid);
      return null;
    }
    // Slide expiry if older than 1 day since last seen
    const lastSeenMs = Date.parse(row.last_seen_at) || 0;
    let expiresAt = row.expires_at;
    if (now - lastSeenMs > 3600000) {
      expiresAt = now + 30 * 86400000;
      this.db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?')
        .run(new Date(now).toISOString(), expiresAt, row.sid);
    }
    return {
      user: this.sanitizeUser(row),
      session: { id: row.sid, kind: row.kind, label: row.label, createdAt: row.s_created_at, lastSeenAt: row.last_seen_at, expiresAt },
    };
  }

  listSessions(userId) {
    const now = Date.now();
    this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND expires_at <= ?').run(userId, now);
    return this.db.prepare('SELECT id, kind, label, created_at AS createdAt, last_seen_at AS lastSeenAt, expires_at AS expiresAt FROM sessions WHERE user_id = ? ORDER BY last_seen_at DESC').all(userId);
  }

  deleteSession(userId, sessionId) {
    const res = this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id = ?').run(userId, sessionId);
    return res.changes > 0;
  }

  pairNode(userId, { name, platform = 'unknown', hostname = '' } = {}) {
    const id = randomUUID();
    const secret = randomToken(32);
    const cleanName = String(name || hostname || '我的电脑').trim().slice(0, 48) || '我的电脑';
    const cleanPlatform = ['win32', 'darwin', 'linux'].includes(platform) ? platform : 'unknown';
    const cleanHost = String(hostname || '').trim().slice(0, 80);
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO nodes (id, user_id, name, platform, hostname, secret_hash, last_seen_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, userId, cleanName, cleanPlatform, cleanHost, sha256(secret), now, now);
    return { id, userId, name: cleanName, platform: cleanPlatform, hostname: cleanHost, nodeSecret: secret, createdAt: now };
  }

  authenticateNode(nodeId, nodeSecret) {
    if (typeof nodeId !== 'string' || typeof nodeSecret !== 'string') return null;
    const row = this.db.prepare(`
      SELECT n.*, u.disabled AS user_disabled
      FROM nodes n
      JOIN users u ON u.id = n.user_id
      WHERE n.id = ?
    `).get(nodeId);
    if (!row || row.user_disabled) return null;
    const expected = Buffer.from(row.secret_hash, 'hex');
    const actual = Buffer.from(sha256(nodeSecret), 'hex');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
    return {
      id: row.id,
      userId: row.user_id,
      name: row.name,
      platform: row.platform,
      hostname: row.hostname,
      lastSeenAt: row.last_seen_at,
      createdAt: row.created_at,
    };
  }

  touchNode(nodeId, { platform, hostname } = {}) {
    const now = new Date().toISOString();
    const cleanPlatform = ['win32', 'darwin', 'linux'].includes(platform) ? platform : null;
    const cleanHost = typeof hostname === 'string' && hostname.trim() ? hostname.trim().slice(0, 80) : null;
    this.db.prepare(`
      UPDATE nodes
      SET last_seen_at = ?,
          platform = COALESCE(?, platform),
          hostname = COALESCE(?, hostname)
      WHERE id = ?
    `).run(now, cleanPlatform, cleanHost, nodeId);
  }

  getNode(userId, nodeId) {
    const row = this.db.prepare('SELECT id, user_id AS userId, name, platform, hostname, last_seen_at AS lastSeenAt, created_at AS createdAt FROM nodes WHERE user_id = ? AND id = ?').get(userId, nodeId);
    return row || null;
  }

  listNodes(userId) {
    return this.db.prepare('SELECT id, user_id AS userId, name, platform, hostname, last_seen_at AS lastSeenAt, created_at AS createdAt FROM nodes WHERE user_id = ? ORDER BY created_at ASC').all(userId);
  }

  countNodes(userId) {
    return this.db.prepare('SELECT COUNT(*) AS n FROM nodes WHERE user_id = ?').get(userId)?.n || 0;
  }

  renameNode(userId, nodeId, name) {
    const clean = String(name || '').trim().slice(0, 48);
    if (!clean) throw Object.assign(new Error('节点名称不能为空'), { status: 400, code: 'invalid_name' });
    const res = this.db.prepare('UPDATE nodes SET name = ? WHERE user_id = ? AND id = ?').run(clean, userId, nodeId);
    if (!res.changes) return null;
    return this.getNode(userId, nodeId);
  }

  deleteNode(userId, nodeId) {
    const res = this.db.prepare('DELETE FROM nodes WHERE user_id = ? AND id = ?').run(userId, nodeId);
    return res.changes > 0;
  }

  registerPushDevice(userId, { deviceId, token, bundleId, environment }) {
    const now = new Date().toISOString();
    const cleanToken = String(token).toLowerCase();
    // Avoid stale duplicate device entries for the same APNs token
    this.db.prepare('DELETE FROM push_devices WHERE token = ? AND device_id != ?').run(cleanToken, deviceId);
    this.db.prepare(`
      INSERT INTO push_devices (device_id, user_id, token, bundle_id, environment, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(device_id) DO UPDATE SET
        user_id = excluded.user_id,
        token = excluded.token,
        bundle_id = excluded.bundle_id,
        environment = excluded.environment,
        updated_at = excluded.updated_at
    `).run(deviceId, userId, cleanToken, bundleId, environment, now, now);
  }

  removePushDevice(deviceId, userId = null) {
    if (userId) {
      // Owner-scoped: another user's device id must not touch their queued jobs either.
      this.db.prepare('DELETE FROM push_devices WHERE device_id = ? AND user_id = ?').run(deviceId, userId);
      this.db.prepare('DELETE FROM push_queue WHERE device_id = ? AND user_id = ?').run(deviceId, userId);
    } else {
      this.db.prepare('DELETE FROM push_devices WHERE device_id = ?').run(deviceId);
      this.db.prepare('DELETE FROM push_queue WHERE device_id = ?').run(deviceId);
    }
  }

  listPushDevices(userId) {
    return this.db.prepare('SELECT device_id AS deviceId, user_id AS userId, token, bundle_id AS bundleId, environment, created_at AS createdAt FROM push_devices WHERE user_id = ?').all(userId);
  }

  enqueuePush({ userId, nodeId, nodeName, roomId, roomName = '', roomMode = 'group', senderName = '', messageId, preview = '', notificationId, createdAt }) {
    const devices = this.listPushDevices(userId);
    const cleanRoomName = String(roomName || '').trim().slice(0, 120);
    const cleanRoomMode = roomMode === 'direct' ? 'direct' : 'group';
    const cleanSenderName = String(senderName || '').trim().slice(0, 80);
    const cleanPreview = String(preview || '').trim().slice(0, 800);
    for (const device of devices) {
      const id = `${nodeId}:${messageId}:${device.deviceId}`;
      this.db.prepare(`
        INSERT OR IGNORE INTO push_queue (id, user_id, node_id, node_name, room_id, room_name, room_mode, sender_name, message_id, preview, device_id, notification_id, created_at, attempts, next_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)
      `).run(id, userId, nodeId, nodeName || 'PC', roomId, cleanRoomName, cleanRoomMode, cleanSenderName, messageId, cleanPreview, device.deviceId, notificationId || randomUUID(), createdAt || new Date().toISOString());
    }
  }

  listDuePushJobs(now = Date.now()) {
    return this.db.prepare('SELECT * FROM push_queue WHERE next_at <= ? ORDER BY created_at ASC LIMIT 50').all(now);
  }

  getPushDevice(deviceId) {
    return this.db.prepare('SELECT device_id AS deviceId, user_id AS userId, token, bundle_id AS bundleId, environment FROM push_devices WHERE device_id = ?').get(deviceId) || null;
  }

  removePushJob(id) {
    this.db.prepare('DELETE FROM push_queue WHERE id = ?').run(id);
  }

  deferPushJob(id, attempts, nextAt) {
    this.db.prepare('UPDATE push_queue SET attempts = ?, next_at = ? WHERE id = ?').run(attempts, nextAt, id);
  }

  replaceNodeHooks(nodeId, hooks = []) {
    if (typeof nodeId !== 'string' || !nodeId) return 0;
    const valid = [];
    const seenShort = new Set();
    for (const item of Array.isArray(hooks) ? hooks : []) {
      const shortId = typeof item?.shortId === 'string' ? item.shortId.trim().toLowerCase() : '';
      const webhookId = typeof item?.webhookId === 'string' ? item.webhookId.trim() : '';
      const tokenHash = typeof item?.tokenHash === 'string' ? item.tokenHash.trim().toLowerCase() : '';
      const roomId = typeof item?.roomId === 'string' ? item.roomId.trim() : '';
      if (!/^[a-z0-9]{6,24}$/.test(shortId) || !webhookId || !/^[a-f0-9]{64}$/.test(tokenHash)) continue;
      if (seenShort.has(shortId)) continue;
      seenShort.add(shortId);
      valid.push({ shortId, webhookId, roomId, tokenHash, enabled: item.enabled !== false ? 1 : 0 });
    }
    const nowIso = new Date().toISOString();
    const webhookIds = new Set(valid.map(item => item.webhookId));
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existingRows = this.db.prepare('SELECT short_id FROM node_hooks WHERE node_id = ?').all(nodeId);
      for (const row of existingRows) {
        if (!seenShort.has(row.short_id)) {
          this.db.prepare('DELETE FROM node_hooks WHERE short_id = ? AND node_id = ?').run(row.short_id, nodeId);
        }
      }
      for (const item of valid) {
        const owner = this.db.prepare('SELECT node_id FROM node_hooks WHERE short_id = ?').get(item.shortId);
        if (owner && owner.node_id !== nodeId) continue;
        this.db.prepare(`
          INSERT INTO node_hooks (short_id, node_id, webhook_id, room_id, token_hash, enabled, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(short_id) DO UPDATE SET
            webhook_id = excluded.webhook_id,
            room_id = excluded.room_id,
            token_hash = excluded.token_hash,
            enabled = excluded.enabled,
            updated_at = excluded.updated_at
          WHERE node_hooks.node_id = excluded.node_id
        `).run(item.shortId, nodeId, item.webhookId, item.roomId, item.tokenHash, item.enabled, nowIso);
      }
      const queuedRows = this.db.prepare('SELECT id, webhook_id FROM hook_queue WHERE node_id = ?').all(nodeId);
      for (const row of queuedRows) {
        if (!webhookIds.has(row.webhook_id)) {
          this.db.prepare('DELETE FROM hook_queue WHERE id = ?').run(row.id);
        }
      }
      this.db.exec('COMMIT');
      return valid.length;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  resolveHookByShortId(shortId) {
    const clean = typeof shortId === 'string' ? shortId.trim().toLowerCase() : '';
    if (!/^[a-z0-9]{6,24}$/.test(clean)) return null;
    const row = this.db.prepare(`
      SELECT h.short_id, h.node_id, h.webhook_id, h.room_id, h.token_hash, h.enabled,
             u.disabled AS user_disabled
      FROM node_hooks h
      JOIN nodes n ON n.id = h.node_id
      JOIN users u ON u.id = n.user_id
      WHERE h.short_id = ?
    `).get(clean);
    if (!row) return null;
    return {
      shortId: row.short_id,
      nodeId: row.node_id,
      webhookId: row.webhook_id,
      roomId: row.room_id,
      tokenHash: row.token_hash,
      enabled: Boolean(row.enabled),
      userDisabled: Boolean(row.user_disabled),
    };
  }

  verifyHookToken(shortId, rawToken) {
    const hook = this.resolveHookByShortId(shortId);
    if (!hook || hook.userDisabled) {
      return { ok: false, status: 404, code: 'webhook_not_found', error: 'Webhook 不存在' };
    }
    if (typeof rawToken !== 'string' || !rawToken.trim()) {
      return { ok: false, status: 401, code: 'unauthorized', error: 'Webhook Token 无效' };
    }
    const expected = Buffer.from(hook.tokenHash, 'hex');
    const actual = Buffer.from(sha256(rawToken.trim()), 'hex');
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      return { ok: false, status: 401, code: 'unauthorized', error: 'Webhook Token 无效' };
    }
    if (!hook.enabled) {
      return { ok: false, status: 403, code: 'webhook_disabled', error: '该 Webhook 已停用' };
    }
    return { ok: true, hook };
  }

  enqueueHook({ nodeId, shortId, webhookId, contentType = 'application/json', bodyBase64 = '', idempotencyKey = null, ttlMs = 7 * 86400_000 }) {
    const now = Date.now();
    this.db.prepare('DELETE FROM hook_queue WHERE expires_at <= ?').run(now);
    const id = randomUUID();
    const cleanIdem = typeof idempotencyKey === 'string' && idempotencyKey.trim()
      ? idempotencyKey.trim().slice(0, 160)
      : `hub-q-${id}`;
    const existing = this.db.prepare('SELECT id, queued_at FROM hook_queue WHERE short_id = ? AND idempotency_key = ?').get(shortId, cleanIdem);
    if (existing) {
      return { queueId: existing.id, deduplicated: true, queuedAt: existing.queued_at, idempotencyKey: cleanIdem };
    }
    const hookCount = this.db.prepare('SELECT COUNT(*) AS n FROM hook_queue WHERE short_id = ?').get(shortId)?.n || 0;
    if (hookCount >= 100) {
      throw Object.assign(new Error('该 Webhook 离线补推队列已满，请等本机上线消化后重试'), { status: 429, code: 'hook_queue_full' });
    }
    const nodeCount = this.db.prepare('SELECT COUNT(*) AS n FROM hook_queue WHERE node_id = ?').get(nodeId)?.n || 0;
    if (nodeCount >= 1000) {
      throw Object.assign(new Error('目标节点离线补推队列已满，请等本机上线消化后重试'), { status: 429, code: 'hook_queue_full' });
    }
    const queuedAt = new Date(now).toISOString();
    const expiresAt = now + ttlMs;
    this.db.prepare(`
      INSERT INTO hook_queue (id, node_id, short_id, webhook_id, content_type, body_base64, idempotency_key, queued_at, expires_at, attempts, next_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)
    `).run(id, nodeId, shortId, webhookId, String(contentType || 'application/json').slice(0, 120), bodyBase64, cleanIdem, queuedAt, expiresAt);
    return { queueId: id, deduplicated: false, queuedAt, idempotencyKey: cleanIdem };
  }

  listDueHookQueueForNode(nodeId, now = Date.now(), limit = 20) {
    this.db.prepare('DELETE FROM hook_queue WHERE node_id = ? AND expires_at <= ?').run(nodeId, now);
    return this.db.prepare(`
      SELECT * FROM hook_queue
      WHERE node_id = ? AND next_at <= ?
      ORDER BY queued_at ASC
      LIMIT ?
    `).all(nodeId, now, limit);
  }

  listNodesWithDueHooks(now = Date.now()) {
    this.db.prepare('DELETE FROM hook_queue WHERE expires_at <= ?').run(now);
    return this.db.prepare('SELECT DISTINCT node_id FROM hook_queue WHERE next_at <= ?').all(now).map(row => row.node_id);
  }

  removeHookQueueItem(id) {
    this.db.prepare('DELETE FROM hook_queue WHERE id = ?').run(id);
  }

  deferHookQueueItem(id, attempts, nextAt, lastError = null) {
    this.db.prepare('UPDATE hook_queue SET attempts = ?, next_at = ?, last_error = ? WHERE id = ?')
      .run(attempts, nextAt, lastError ? String(lastError).slice(0, 200) : null, id);
  }
}
