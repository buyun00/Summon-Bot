import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { readHostExperience, readHostProfile, writeHostExperience, writeHostProfile } from '../memory/store.mjs';
import { reject } from '../platform/contract.mjs';
import { readUserProfile, writeUserProfile } from '../platform/user-profile.mjs';

function setDisplayName(platform, args, emit) {
  if (typeof args.displayName !== 'string') {
    reject('invalid_display_name', '名字需要 1–24 个字', 400);
  }
  const displayName = args.displayName.trim();
  if (displayName.length < 1 || displayName.length > 24) {
    reject('invalid_display_name', '名字需要 1–24 个字', 400);
  }
  const saved = writeUserProfile(platform.dataRoot, { displayName });
  emit('user_profile');
  return saved;
}

function decodeAvatar(args) {
  const m = typeof args.dataUrl === 'string'
    ? args.dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/i)
    : null;
  if (!m) {
    reject('invalid_avatar', '头像格式无效，请上传 JPG、PNG 或 WebP 图片', 400);
  }
  const mime = m[1].toLowerCase();
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length || buf.length > 1024 * 1024) {
    reject('avatar_too_large', '头像不能超过 1 MB，请换一张图片', 413);
  }
  const validMagic =
    (mime === 'image/jpeg' && buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ||
    (mime === 'image/png' && buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) ||
    (mime === 'image/webp' && buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP');
  if (!validMagic) {
    reject('invalid_avatar', '头像图片内容无效，请换一张图片', 400);
  }
  return { mime, buf };
}

function writeAvatar(platform, args, emit) {
  const { mime, buf } = decodeAvatar(args);
  const avatarFile = join(resolve(platform.dataRoot), 'config', 'user-avatar.jpg');
  mkdirSync(dirname(avatarFile), { recursive: true });
  const tmp = `${avatarFile}.${process.pid}.tmp`;
  writeFileSync(tmp, buf);
  try {
    renameSync(tmp, avatarFile);
  } catch {
    try {
      rmSync(avatarFile, { force: true });
      renameSync(tmp, avatarFile);
    } catch (error) {
      try { rmSync(tmp, { force: true }); } catch {}
      throw error;
    }
  }
  const current = readUserProfile(platform.dataRoot);
  const saved = writeUserProfile(platform.dataRoot, { avatarVersion: current.avatarVersion + 1, avatarMime: mime });
  emit('user_profile');
  return saved;
}

function removeAvatar(platform, emit) {
  const avatarFile = join(resolve(platform.dataRoot), 'config', 'user-avatar.jpg');
  try {
    rmSync(avatarFile, { force: true });
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const current = readUserProfile(platform.dataRoot);
  const saved = writeUserProfile(platform.dataRoot, { avatarVersion: current.avatarVersion + 1, avatarMime: null });
  emit('user_profile');
  return saved;
}

function readAvatar(platform) {
  const avatarFile = join(resolve(platform.dataRoot), 'config', 'user-avatar.jpg');
  let buf;
  try {
    buf = readFileSync(avatarFile);
  } catch (error) {
    if (error?.code === 'ENOENT') reject('avatar_not_found', '尚未设置头像', 404);
    throw error;
  }
  const current = readUserProfile(platform.dataRoot);
  const mime = current.avatarMime || (buf[0] === 0x89 && buf[1] === 0x50 ? 'image/png' : buf.subarray(0, 4).toString('ascii') === 'RIFF' ? 'image/webp' : 'image/jpeg');
  return {
    bytes: buf,
    headers: {
      'Content-Type': mime,
      'Cache-Control': 'private, max-age=31536000, immutable',
      'Content-Length': String(buf.length),
    },
  };
}

function hostMemory({ method, args }, { platform, emit }, { read, write, conflict, channel }) {
  if (method === 'GET') return read(platform.dataRoot);
  if (method !== 'PUT' && method !== 'POST') return undefined;
  const expectedMtimeMs = typeof args.expected_mtime_ms === 'number' && Number.isFinite(args.expected_mtime_ms)
    ? args.expected_mtime_ms : null;
  const saved = write(platform.dataRoot, String(args.content ?? ''), { expectedMtimeMs });
  if (saved?.conflict) reject('memory_conflict', conflict, 409, { mtime_ms: saved.mtime_ms });
  platform.rebuildKnowledgeIndex();
  emit(channel);
  return saved;
}

export function routeProfile(request, services) {
  const { path, method, args } = request;
  const { platform, emit } = services;
  if (path === '/api/user-profile') {
    if (method === 'GET') return readUserProfile(platform.dataRoot);
    if (method === 'PUT') return setDisplayName(platform, args, emit);
  }
  if (path === '/api/user-profile/avatar') {
    if (method === 'PUT') return writeAvatar(platform, args, emit);
    if (method === 'DELETE') return removeAvatar(platform, emit);
    if (method === 'GET' || method === 'HEAD') return readAvatar(platform);
  }
  if (path === '/api/host-profile') {
    return hostMemory(request, services, {
      read: readHostProfile, write: writeHostProfile, channel: 'host_profile',
      conflict: '我的画像刚在后台更新，已阻止覆盖最新内容；已为你刷新，请核对后再保存。',
    });
  }
  if (path === '/api/host-experience') {
    return hostMemory(request, services, {
      read: readHostExperience, write: writeHostExperience, channel: 'host_experience',
      conflict: '全局活经验刚在后台更新，已阻止覆盖最新内容；请刷新核对后再保存。',
    });
  }
}
