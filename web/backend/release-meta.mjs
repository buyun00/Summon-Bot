export const releaseTargets = [
  ['windows', 'x64-tauri'],
  ['macos', 'arm64-tauri'],
  ['android', 'universal'],
];

export const validTarget = (platform, arch) => releaseTargets.some(target => target[0] === platform && target[1] === arch);

export function releaseTag(version) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid client release version');
  return `client-v${version}`;
}

export function manifestName(platform, arch) {
  if (!validTarget(platform, arch)) throw new Error('Invalid GitHub release target');
  return `latest-${platform}-${arch}.json`;
}

export function githubBase(repository, version) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw new Error('Invalid GitHub repository');
  const path = version === undefined ? 'latest/download' : `download/${releaseTag(version)}`;
  return `https://github.com/${repository}/releases/${path}/`;
}

export function validateRelease(value) {
  if (!validTarget(value.platform, value.arch) || !/^\d+\.\d+\.\d+$/.test(value.version)
    || !Number.isSafeInteger(value.buildNumber) || value.buildNumber < 1
    || !Array.isArray(value.files) || !value.files.length
    || value.files.some(file => !/^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:exe|dmg|zip|apk|yml|blockmap)$/.test(file.name)
      || !Number.isSafeInteger(file.size) || file.size < 1)
    || new Set(value.files.map(file => file.name)).size !== value.files.length
    || !value.files.some(file => file.name === value.mainFile)) throw new Error('Invalid client release');
  const extension = value.platform === 'windows' ? '.exe' : value.platform === 'macos' ? '.dmg' : '.apk';
  if (!value.mainFile.endsWith(extension)) throw new Error('Incorrect primary package for platform');
  return {
    platform: value.platform,
    arch: value.arch,
    version: value.version,
    buildNumber: value.buildNumber,
    updateMode: 'automatic',
    sourceCommit: typeof value.sourceCommit === 'string' ? value.sourceCommit.slice(0, 80) : null,
    notes: typeof value.notes === 'string' ? value.notes.slice(0, 8000) : '',
    mainFile: value.mainFile,
    files: value.files.map(file => ({ name: file.name, size: file.size })),
  };
}

export function githubRecord(repository, value) {
  const metadata = validateRelease(value);
  const base = githubBase(repository, metadata.version);
  return { ...metadata, source: 'github', publishedAt: value.publishedAt,
    downloadUrl: base + encodeURIComponent(metadata.mainFile),
    files: metadata.files.map(file => ({ ...file, url: base + encodeURIComponent(file.name) })) };
}

export function compareRelease(left, right) {
  const leftBuild = Number(left?.buildNumber) || 0;
  const rightBuild = Number(right?.buildNumber) || 0;
  if (leftBuild !== rightBuild) return leftBuild - rightBuild;
  const leftParts = String(left?.version || '').split('.').map(Number);
  const rightParts = String(right?.version || '').split('.').map(Number);
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index++) {
    const diff = (leftParts[index] || 0) - (rightParts[index] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function pickNewerRelease(local, remote) {
  if (!local) return remote || null;
  if (!remote) return local;
  return compareRelease(local, remote) >= 0 ? local : remote;
}

export function normalizeTestFlightUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' ? parsed.href : '';
  } catch {
    return '';
  }
}

export async function readGithubRelease(repository, platform, arch) {
  const url = githubBase(repository) + manifestName(platform, arch);
  const response = await fetch(url, { headers: { 'User-Agent': 'Summon-Bot', 'Cache-Control': 'no-cache' },
    cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub 版本信息暂时不可用（HTTP ${response.status}）`);
  const record = githubRecord(repository, await response.json());
  if (record.platform !== platform || record.arch !== arch) throw new Error('GitHub client release target mismatch');
  return record;
}
