import { githubBase, normalizeTestFlightUrl, releaseTag } from '../../web/backend/release-meta.mjs';

export { githubBase, normalizeTestFlightUrl, releaseTag };

// Only the publisher knows about all five installers. The host's updater keeps
// its own target list. A draft upload with --clobber must own exactly one name.
const installers = new Map([
  ['windows/x64-tauri', ['Summon-Bot', 'win-x64-tauri.exe']],
  ['windows/x64-lite', ['Summon-Bot-Lite', 'win-x64.exe']],
  ['macos/arm64-tauri', ['Summon-Bot', 'mac-arm64-tauri.dmg']],
  ['macos/arm64-lite', ['Summon-Bot-Lite', 'mac-arm64.dmg']],
  ['android/universal', ['Summon-Bot', 'android.apk']],
]);

export const releaseTargets = Array.from(installers.keys(), key => key.split('/'));
export const validTarget = (platform, arch) => releaseTargets.some(([os, cpu]) => platform === os && arch === cpu);

export function manifestName(platform, arch) {
  if (!validTarget(platform, arch)) throw new Error('Invalid GitHub release target');
  return `latest-${platform}-${arch}.json`;
}

export function installerName({ platform, arch, version, buildNumber }) {
  if (!validTarget(platform, arch) || typeof version !== 'string' ||
      !Number.isSafeInteger(buildNumber) || buildNumber < 1) throw new Error('Invalid client release');
  releaseTag(version);
  const [product, suffix] = installers.get(`${platform}/${arch}`);
  return `${product}-${version}-${buildNumber}-${suffix}`;
}

export function validateRelease(value) {
  const { platform, arch, version, buildNumber, sourceCommit, notes, files } = value;
  const mainFile = installerName(value);
  if (value.mainFile !== mainFile || !Array.isArray(files) || files.length !== 1 ||
      files[0]?.name !== mainFile || !Number.isSafeInteger(files[0].size) || files[0].size < 1) {
    throw new Error(`Expected only ${mainFile} for ${platform}/${arch}`);
  }
  return {
    platform, arch, version, buildNumber, updateMode: 'automatic',
    sourceCommit: typeof sourceCommit === 'string' ? sourceCommit : null,
    notes: typeof notes === 'string' ? notes : '',
    mainFile, files: [{ name: mainFile, size: files[0].size }],
  };
}

export function githubRecord(repository, value) {
  if (value.candidate) throw new Error('Candidate builds cannot publish');
  const metadata = validateRelease(value);
  const downloadUrl = githubBase(repository, metadata.version) + encodeURIComponent(metadata.mainFile);
  return { ...metadata, source: 'github', publishedAt: value.publishedAt, downloadUrl,
    files: metadata.files.map(file => ({ ...file, url: downloadUrl })) };
}
