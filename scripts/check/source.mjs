import { execFile } from 'node:child_process';
import { posix } from 'node:path';
import { promisify } from 'node:util';
import { forEachLimit, lineAt, root } from './repository.mjs';

const run = promisify(execFile);

// Inspect literal command words only. Never ask a shell to expand or execute a package script.
function* commands(script) {
  const tokens = /(?:"(?:\\.|[^"\\])*"|'[^']*'|\\[ \t"';&|]|[^\s"';&|])+|&&|\|\||[;&|\n]/g;
  let words = [];
  for (const [token] of script.matchAll(tokens)) {
    if (/^(?:&&|\|\||[;&|\n])$/.test(token)) {
      if (words.length) yield words;
      words = [];
    } else {
      words.push(token.replace(/'([^']*)'|"((?:\\.|[^"\\])*)"|\\([ \t"';&|])/g,
        (_, single, double, escaped) => single ?? double?.replace(/\\(["\\])/g, '$1') ?? escaped));
    }
  }
  if (words.length) yield words;
}

function* entryFiles([command, ...args]) {
  while (command === 'env' || command === 'cross-env' || /^\w+=/.test(command)) command = args.shift() ?? '';
  const program = command.replace(/\.exe$/i, '').toLowerCase();
  const interpreter = /^(?:node(?:js)?|tsx|ts-node|bash|sh|python(?:3)?|pwsh|powershell)$/;
  if (!interpreter.test(program)) {
    // Bare commands (tauri, npm, etc.) are resolved on PATH.
    if (/[\\/]/.test(command)) yield command;
    return;
  }
  const node = /^(?:node(?:js)?|tsx|ts-node)$/.test(program);
  const preload = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader']);
  for (let i = 0; i < args.length; i++) {
    const [flag, inlineValue] = args[i].split(/=(.*)/s);
    if (node && ['-e', '--eval', '-p', '--print', '--run'].includes(flag)) return;
    if (!node && /^(?:-c|-m|-command|-encodedcommand)$/i.test(flag)) return;
    if (node && preload.has(flag)) {
      const module = inlineValue ?? args[++i] ?? '';
      if (module.startsWith('.')) yield module;
    } else if (node && ['--conditions', '-C', '--input-type', '--title', '--env-file', '--env-file-if-exists'].includes(flag)) {
      if (inlineValue === undefined) i++;
    } else if (!flag.startsWith('-')) {
      yield args[i];
      return;
    }
  }
}

function checkScripts(repo, manifest, scripts) {
  let count = 0;
  const text = repo.read(manifest);
  const start = /"scripts"\s*:\s*\{/.exec(text)?.index ?? 0;
  for (const [name, script] of Object.entries(scripts)) {
    const line = lineAt(text, text.indexOf(JSON.stringify(name), start));
    if (typeof script !== 'string') {
      repo.error(manifest, line, name, 'npm script must be a string');
      continue;
    }
    let dir = posix.dirname(manifest);
    for (const words of commands(script)) {
      if (words[0] === 'cd' && words[1]) {
        dir = posix.join(dir, words[1].replaceAll('\\', '/'));
        continue;
      }
      for (const entry of entryFiles(words)) {
        // Environment expansions, globs and absolute host paths do not identify a repository entry.
        if (!entry || /[$%*?`]|^[~\\/]|^[A-Za-z]:|^\w+:\/\//.test(entry)) continue;
        const target = posix.join(dir, entry.replaceAll('\\', '/'));
        count++;
        const problem = repo.pathProblem(target, true);
        if (problem) repo.error(manifest, line, entry, `script ${name}: ${problem}`);
      }
    }
  }
  return count;
}

export async function checkSource(repo) {
  const files = [...repo.files];
  const scripts = files.filter(file => /\.(?:[cm]?js)$/i.test(file));
  const configs = files.filter(file => /\.json$/i.test(file));
  const manifests = configs.filter(file => posix.basename(file) === 'package.json');

  await forEachLimit(scripts, 6, async file => {
    try {
      await run(process.execPath, ['--check', '--', file], { cwd: root, windowsHide: true });
    } catch (error) {
      const stderr = error.stderr?.trim() || error.message;
      const line = /:(\d+)(?:\r?\n|$)/.exec(stderr)?.[1] ?? 1;
      const detail = stderr.split(/\r?\n/).find(row => /^(?:SyntaxError|Error):/.test(row)) ?? stderr;
      repo.error(file, line, file, detail);
    }
  });
  for (const file of configs) repo.json(file);
  let entries = 0;
  for (const file of manifests) entries += checkScripts(repo, file, repo.json(file)?.scripts ?? {});
  console.log(`Source: ${scripts.length} JS/MJS/CJS, ${configs.length} JSON, ${entries} local script entries across ${manifests.length} packages.`);
}
