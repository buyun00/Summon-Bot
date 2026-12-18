import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { githubRecord, manifestName, normalizeTestFlightUrl, releaseTag, releaseTargets } from './targets.mjs';
import { assertNewerRelease, sameRelease } from './repository.mjs';
import { verifyMacDmg } from './macos-dmg.mjs';

async function gh(args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn('gh', args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let output = '', error = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { error += chunk; });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve(output) : reject(new Error(error.trim() || `gh exited with code ${code}`)));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}
async function api(method, path, value) {
  const output = await gh(['api', '--method', method, path, ...(value === undefined ? [] : ['--input', '-'])],
    value === undefined ? undefined : JSON.stringify(value));
  return output.trim() ? JSON.parse(output) : null;
}
async function listClientReleases(repository) {
  const endpoint = `repos/${repository}/releases?per_page=100`;
  const pages = JSON.parse(await gh(['api', '--paginate', '--slurp', endpoint]));
  return pages.flat().filter(release => /^client-v\d+\.\d+\.\d+$/.test(release.tag_name));
}

function selectedRelease(releases, expected) {
  const release = releases.find(item => item.tag_name === releaseTag(expected.version));
  if (release && release.target_commitish !== expected.sourceCommit) {
    throw new Error(`${release.tag_name} is already assigned to another commit. Increase the release version.`);
  }
  return release;
}

async function supersededDrafts(repository, releases, expected) {
  const tag = releaseTag(expected.version);
  const newestPublished = releases.filter(item => !item.draft)
    .sort((a, b) => b.tag_name.localeCompare(a.tag_name, 'en', { numeric: true }))[0];
  const drafts = [];
  for (const release of releases) {
    if (release.tag_name === tag || (!release.draft && release.id !== newestPublished?.id)) continue;
    const ref = release.draft ? release.target_commitish : release.tag_name;
    const file = await api('GET', `repos/${repository}/contents/release.json?ref=${encodeURIComponent(ref)}`);
    const previous = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
    if (release.draft && previous.buildNumber >= expected.buildNumber) continue;
    assertNewerRelease({ ...expected, platform: 'windows' }, previous);
    if (release.draft) drafts.push(release);
  }
  return drafts;
}

export async function prepareGithubRelease(repository, expected) {
  const releases = await listClientReleases(repository);
  await supersededDrafts(repository, releases, expected);
  if (selectedRelease(releases, expected)) return;
  await api('POST', `repos/${repository}/releases`, {
    tag_name: releaseTag(expected.version), target_commitish: expected.sourceCommit,
    name: `Summon Bot ${expected.version}`, draft: true,
  });
}

export async function stageGithubPackage(input, repository, artifact) {
  const record = githubRecord(repository, { ...artifact, publishedAt: new Date().toISOString() });
  // Also gate "publish --input" on the file being uploaded, never on a flag in artifact.json.
  if (record.platform === 'macos') verifyMacDmg(join(input, record.mainFile), record);
  const release = selectedRelease(await listClientReleases(repository), record);
  if (!release) throw new Error('Prepare the GitHub release draft before uploading packages');
  if (!release.draft) return;
  const name = manifestName(record.platform, record.arch);
  await writeFile(join(input, name), JSON.stringify(record, null, 2) + '\n');
  const upload = file => gh(['release', 'upload', release.tag_name, '--repo', repository, '--clobber', join(input, file)]);
  await upload(record.mainFile);
  await upload(name);
  console.log(`Staged ${record.mainFile} for ${release.name}`);
}

function releaseDescription(records, testflightUrl) {
  const platforms = {
    'windows/x64-tauri': ['Windows x64 · 完整版', '下载 EXE', '在工作机上安装 Summon Bot，包含本机运行时'],
    'windows/x64-lite': ['Windows x64 · Lite 轻端', '下载 Lite EXE', '安装 Summon Bot Lite，连接已有工作机'],
    'macos/arm64-tauri': ['macOS · Apple Silicon · 完整版', '下载 DMG', '将 Summon Bot 拖入「应用程序」，包含本机运行时'],
    'macos/arm64-lite': ['macOS · Apple Silicon · Lite 轻端', '下载 Lite DMG', '将 Summon Bot Lite 拖入「应用程序」，连接已有工作机'],
    'android/universal': ['Android', '下载 APK', '在手机上打开安装包'],
  };
  const rows = records.map(record => {
    const [platform, label, instructions] = platforms[`${record.platform}/${record.arch}`];
    return `| ${platform} | [${label}](${record.downloadUrl}) | ${instructions} |`;
  });
  const tfUrl = normalizeTestFlightUrl(testflightUrl);
  if (tfUrl) {
    const official = new URL(tfUrl).hostname === 'testflight.apple.com';
    rows.push(official
      ? `| iOS / iPadOS | [加入 TestFlight](${tfUrl}) | 在 iPhone / iPad 上打开链接，通过 TestFlight 安装 |`
      : `| iOS / iPadOS | [申请 TestFlight 测试](${tfUrl}) | 打开链接申请后通过 TestFlight 安装 |`);
  }
  const notes = [...new Set(records.map(record => record.notes.trim()).filter(Boolean))];
  return [
    '| 平台 | 安装包 | 安装方式 |', '| --- | --- | --- |', ...rows, '',
    ...(tfUrl ? [] : ['iPhone 和 iPad 通过 TestFlight 安装。', '']),
    ...(notes.length ? ['### 更新内容', '', ...notes, ''] : []),
  ].join('\n');
}

export async function finalizeGithubRelease(repository, expected, allowPartial) {
  const releases = await listClientReleases(repository);
  const release = selectedRelease(releases, expected);
  if (!release) throw new Error('GitHub release draft is missing');
  const olderDrafts = await supersededDrafts(repository, releases, expected);
  const assets = new Map(release.assets.filter(asset => asset.state === 'uploaded').map(asset => [asset.name, asset]));
  const missing = releaseTargets.map(([platform, arch]) => manifestName(platform, arch)).filter(name => !assets.has(name));
  if (missing.length) {
    const message = `Waiting for ${missing.join(', ')} in ${release.name}`;
    if (allowPartial && release.draft) { console.log(message); return; }
    throw new Error(message);
  }

  const endpoint = `repos/${repository}/releases`;
  const records = await Promise.all(releaseTargets.map(async ([platform, arch]) => {
    const manifest = assets.get(manifestName(platform, arch));
    const raw = await gh(['api', `${endpoint}/assets/${manifest.id}`, '-H', 'Accept: application/octet-stream']);
    const uploaded = JSON.parse(raw);
    const record = githubRecord(repository, uploaded);
    if (record.platform !== platform || record.arch !== arch || !sameRelease(record, expected) ||
        uploaded.downloadUrl !== record.downloadUrl ||
        record.files.some((file, index) => uploaded.files[index].url !== file.url || assets.get(file.name)?.size !== file.size)) {
      throw new Error(`Incomplete or mismatched ${platform}/${arch} package in ${release.name}`);
    }
    return record;
  }));

  if (release.draft) {
    await api('PATCH', `${endpoint}/${release.id}`, {
      name: `Summon Bot ${expected.version}`, body: releaseDescription(records, expected.testflightUrl), draft: false, make_latest: 'true',
    });
  }
  for (const draft of olderDrafts) {
    const path = `${endpoint}/${draft.id}`;
    if ((await api('GET', path)).draft) await api('DELETE', path);
  }
  console.log(`Published ${release.name} for Windows and macOS (full and Lite), and Android`);
}
