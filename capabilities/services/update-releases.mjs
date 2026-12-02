import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { readGithubRelease, validateRelease } from '../../web/backend/release-meta.mjs';

const DEFAULT_GITHUB_REPO = 'buyun00/Summon-Bot';

function hostTarget() {
  if (process.platform === 'win32' && process.arch === 'x64') {
    return { supported: true, platform: 'windows', arch: 'x64-tauri', ext: '.exe' };
  }
  if (process.platform === 'darwin' && process.arch === 'arm64') {
    return { supported: true, platform: 'macos', arch: 'arm64-tauri', ext: '.dmg' };
  }
  return {
    supported: false,
    platform: process.platform,
    arch: process.arch,
    ext: '',
    reason: `当前平台（${process.platform}/${process.arch}）暂不支持自动安装包自更新`,
  };
}

export function findMacAppBundle(fromPath) {
  let cursor = resolve(fromPath);
  while (cursor && cursor !== dirname(cursor)) {
    if (cursor.toLowerCase().endsWith('.app') && existsSync(cursor)) return cursor;
    cursor = dirname(cursor);
  }
  for (const fallback of ['/Applications/Summon Bot.app', join(process.env.HOME || '', 'Applications', 'Summon Bot.app')]) {
    if (fallback && existsSync(fallback)) return fallback;
  }
  return null;
}

export async function readJsonOptional(filePath) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

export async function currentRelease(releaseRoot) {
  const release = await readJsonOptional(join(releaseRoot, 'release.json')).catch(() => null);
  const manifest = await readJsonOptional(join(releaseRoot, 'release-manifest.json')).catch(() => null);
  const target = hostTarget();
  const installDir = process.platform === 'win32'
    ? dirname(releaseRoot)
    : findMacAppBundle(releaseRoot);
  return {
    version: manifest?.version || release?.version || null,
    buildNumber: Number(manifest?.buildNumber ?? release?.buildNumber ?? 0) || 0,
    sourceCommit: manifest?.sourceCommit || null,
    buildId: manifest?.buildId || null,
    builtAt: manifest?.builtAt || null,
    githubRepository: release?.githubRepository || DEFAULT_GITHUB_REPO,
    target,
    installDir,
  };
}

export async function readLocalCandidate(dataRoot, target) {
  const root = join(dataRoot, 'client-releases');
  const currentFile = join(root, target.platform, target.arch, 'current.json');
  const record = await readJsonOptional(currentFile).catch(() => null);
  if (!record) return null;
  if (record.platform !== target.platform || record.arch !== target.arch
    || typeof record.directory !== 'string'
    || !/^release-[A-Za-z0-9._-]+$/.test(record.directory)
    || record.directory.endsWith('.')) {
    return null;
  }
  const metadata = validateRelease(record);
  const filePath = resolve(root, target.platform, target.arch, record.directory, metadata.mainFile);
  if (!existsSync(filePath)) return null;
  const expectedFile = metadata.files.find(file => file.name === metadata.mainFile);
  return {
    ...metadata,
    source: 'local',
    publishedAt: record.publishedAt || null,
    localFilePath: filePath,
    expectedSize: expectedFile?.size || null,
  };
}

export async function readGithubCandidate(repository, target) {
  const record = await readGithubRelease(repository, target.platform, target.arch);
  if (!record) return null;
  return { ...record, expectedSize: record.files.find(file => file.name === record.mainFile).size };
}
