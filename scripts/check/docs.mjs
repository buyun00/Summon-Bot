import { posix } from 'node:path';
import { parseMarkdown } from './markdown.mjs';

const readmes = ['README.md', 'README.zh-CN.md'];
const markdown = /\.(?:md|markdown)$/i;
const runtimeNames = new Map([
  ['bundled-skills', 'SKILL.md'], ['bundled-engines', 'guide.md'], ['bundled-bots', 'instructions.md'],
]);

// Read the two README graphs independently of the program's fixed-name inputs.
function runtimeEntries(repo) {
  let count = 0;
  for (const dir of repo.directories) {
    const parts = dir.split('/');
    const name = runtimeNames.get(parts[0]);
    if (parts.length !== 2 || !name) continue;
    const file = posix.join(dir, name);
    if (repo.files.has(file)) {
      count++;
    } else if (parts[0] === 'bundled-skills' || repo.files.has(file.replace(/\.md$/, '.en.md'))) {
      repo.error(file, 1, file, 'missing fixed-name runtime document for ' + dir);
    }
  }
  return count;
}

function destination(raw, source, githubRepository) {
  let target = raw.trim();
  if (/^(?:https?:|\/\/)/i.test(target)) {
    const url = new URL(target.startsWith('//') ? 'https:' + target : target);
    const [, owner, repo, view, ref, ...parts] = url.pathname.split('/');
    const sameRepo = (owner + '/' + repo).toLowerCase() === githubRepository?.toLowerCase();
    if (url.hostname === 'github.com' && sameRepo && ['blob', 'tree'].includes(view) && ['main', 'HEAD'].includes(ref)) {
      target = '/' + parts.join('/') + url.hash;
    } else if (url.hostname === 'raw.githubusercontent.com' && sameRepo && ['main', 'HEAD'].includes(view)) {
      target = '/' + [ref, ...parts].join('/') + url.hash;
    } else {
      url.hash = '';
      return { external: url.href };
    }
  } else if (/^[a-z][a-z\d+.-]*:/i.test(target)) {
    return {};
  }
  const [beforeHash, fragment = ''] = target.split(/#(.*)/s);
  const path = decodeURIComponent(beforeHash.split('?')[0]);
  const anchor = decodeURIComponent(fragment);
  if (!path) return { path: source, anchor };
  const relative = path.startsWith('/') ? path.slice(1) : posix.join(posix.dirname(source), path);
  const normalized = posix.normalize(relative).replace(/\/+$/, '') || '.';
  return { path: normalized, directory: path.endsWith('/'), anchor };
}

function checkFragment(repo, documents, path, anchor, lineCounts) {
  const doc = documents.get(path);
  if (doc?.anchors.has(anchor)) return;
  if (/^L(?:\d|[-+]|$)/i.test(anchor)) {
    const range = /^L([1-9]\d*)(?:-L([1-9]\d*))?$/.exec(anchor);
    if (!range) return 'expected #L<number> or #L<start>-L<end>, starting at line 1';
    if (!lineCounts.has(path)) {
      const text = repo.read(path);
      if (text === null) return;
      if (text.includes('\0')) return 'line anchors require a text file';
      lineCounts.set(path, text ? text.replace(/\n$/, '').split('\n').length : 0);
    }
    const start = Number(range[1]);
    const end = Number(range[2] ?? range[1]);
    if (end < start) return 'line range ends before it starts';
    if (end > lineCounts.get(path)) return `line ${end} is outside ${path} (${lineCounts.get(path)} lines)`;
  } else if (doc) {
    return `no heading or custom anchor #${anchor} in ${path}`;
  } else if (/\.(?:[cm]?js|json|ts|css|ya?ml|sh|ps1|py|kt|rs|swift)$/i.test(path)) {
    return 'source links use #L<number> or #L<start>-L<end>';
  } else if (/\.(?:html?|svg)$/i.test(path)) {
    const ids = (repo.read(path) ?? '').matchAll(/\s(?:id|name)\s*=\s*["']([^"']+)["']/gi);
    if (![...ids].some(match => match[1] === anchor)) return `no anchor #${anchor} in ${path}`;
  }
}

function checkReachable(repo, documents, edges) {
  const seen = new Set();
  const queue = [];
  for (const file of readmes) {
    if (documents.has(file)) queue.push(file);
    else repo.error(file, 1, file, 'missing root README');
  }
  for (const file of queue) {
    if (seen.has(file)) continue;
    seen.add(file);
    queue.push(...edges.get(file));
  }
  const readers = [...documents.keys()].filter(file => file.startsWith('docs/'));
  for (const file of readers) {
    if (!seen.has(file)) repo.error(file, 1, file, 'unreachable from either root README; link it from a reachable document');
  }
  return { reached: readers.filter(file => seen.has(file)).length, total: readers.length };
}

// Only labelled current-product fields count. A command, dependency version or changelog is not release metadata.
const product = '(?:Summon(?:\\s*Bot)?(?:\\s+(?:product|release))?|product|release)';
const englishField = `(?:(?:the\\s+)?current\\s+(?:${product}\\s+)?|Summon(?:\\s*Bot)?[’']?s?\\s+current\\s+)(version|build(?:\\s+number)?)`;
const chineseField = '(?:当前\\s*(?:Summon(?:\\s*Bot)?\\s*(?:产品|正式)?|产品|正式)?|Summon(?:\\s*Bot)?\\s*(?:的\\s*)?当前\\s*(?:产品|正式)?)\\s*(版本(?:号)?|构建号)';
const currentField = new RegExp(`^(?:${englishField}|${chineseField})\\s*(?:[|:：=]|is\\b|为|是)?\\s*`, 'i');
const productField = /^Summon(?:\s*Bot)?\s*(?:product\s+|产品)?(version|build(?:\s+number)?|版本(?:号)?|构建号)\s*[:：=|]\s*/i;
const companionBuild = /^(build(?:\s+number)?|构建号)\s*[:：=|]\s*/i;
const versionValue = /^`?v?(\d+(?:\.\d+)*(?:[-+][\w.-]+)*)/i;
const buildValue = /^[`# ]*(\d+(?:\.\d+)*)\b/;

function checkVersionFields(repo, file, doc, release) {
  const headings = new Map(doc.headings.map(heading => [heading.line, heading]));
  const sections = [];
  let lastProductLine = -2;
  let count = 0;
  for (const [i, text] of doc.body.split('\n').entries()) {
    const heading = headings.get(i + 1);
    if (heading) {
      while (sections.length && sections.at(-1).level >= heading.level) sections.pop();
      sections.push(heading);
    }
    if (sections.some(h => /examples?|\bhistory\b|changelog|示例|历史|变更日志/i.test(h.text))) continue;
    const row = text.replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\|\s*)?/, '').replaceAll('**', '').replaceAll('__', '');
    const continuesProduct = lastProductLine === i - 1;
    const label = currentField.exec(row) ?? productField.exec(row) ?? (continuesProduct && companionBuild.exec(row));
    if (!label) continue;
    // "Current version" alone could describe a dependency. Require a product subject or section.
    if (!/Summon|product|release|产品|正式/i.test(label[0]) && !continuesProduct &&
        !/Summon(?:\s*Bot)?/i.test(sections.at(-1)?.text ?? '')) continue;
    const value = row.slice(label[0].length);
    const isVersion = /version|版本/i.test(label[1] ?? label[2]);
    const check = (field, match) => {
      if (!match) return;
      count++;
      lastProductLine = i;
      if (match[1] !== String(release[field])) {
        repo.error(file, i + 1, match[1], `current Summon ${field} must match release.json (${release[field]})`);
      }
    };
    if (isVersion) {
      const version = versionValue.exec(value);
      check('version', version);
      if (version) {
        const build = /^[`\s|,，([（/·-]*(?:current\s+)?(?:build(?:\s+number)?|(?:当前)?构建号)\s*[:：=#|]?\s*[`#]?(\d+)\b/i;
        check('buildNumber', build.exec(value.slice(version[0].length)));
      }
    } else {
      check('buildNumber', buildValue.exec(value));
    }
  }
  return count;
}

export function loadDocuments(repo) {
  return new Map([...repo.files].filter(file => markdown.test(file)).map(file => [file, parseMarkdown(repo.read(file) ?? '')]));
}

export function checkDocs(repo, documents, release) {
  const edges = new Map();
  const lineCounts = new Map();
  let local = 0, images = 0, sourceLines = 0, versions = 0;
  for (const [file, doc] of documents) {
    const outgoing = new Set();
    edges.set(file, outgoing);
    for (const problem of doc.problems) repo.error(file, problem.line, problem.target, problem.reason);
    if (release) versions += checkVersionFields(repo, file, doc, release);
    for (const { line, target, image } of doc.links) {
      let link;
      try {
        link = destination(target, file, release?.githubRepository);
      } catch (error) {
        repo.error(file, line, target, error.message);
        continue;
      }
      if (!link.path) continue;
      local++;
      if (image) images++;
      let path = link.path;
      const problem = image && !target.trim() ? 'empty image or src target' : repo.pathProblem(path, image);
      if (problem || (link.directory && !repo.directories.has(path))) {
        repo.error(file, line, target, problem ?? 'expected a directory');
        continue;
      }
      if (repo.directories.has(path)) {
        path = posix.join(path, 'README.md');
        if (!documents.has(path)) {
          if (link.anchor) repo.error(file, line, target, 'directory has no README with that anchor');
          continue;
        }
      }
      if (link.anchor) {
        if (/^L\d/.test(link.anchor)) sourceLines++;
        const issue = checkFragment(repo, documents, path, link.anchor, lineCounts);
        if (issue) {
          repo.error(file, line, target, issue);
          continue;
        }
      }
      if (!image && documents.has(path)) outgoing.add(path);
    }
  }
  const { reached, total } = checkReachable(repo, documents, edges);
  console.log(`Docs: ${documents.size} Markdown, ${local} local links (${images} images, ${sourceLines} line anchors), ${reached}/${total} docs/ reachable, ${runtimeEntries(repo)} runtime entries, ${versions} current release fields.`);
}

export function externalTargets(repo, documents, release) {
  const urls = new Map();
  for (const [file, doc] of documents) {
    for (const link of doc.links) {
      try {
        const url = destination(link.target, file, release?.githubRepository).external;
        if (!url) continue;
        if (!urls.has(url)) urls.set(url, []);
        urls.get(url).push({ file, ...link });
      } catch (error) {
        repo.error(file, link.line, link.target, error.message);
      }
    }
  }
  return urls;
}
