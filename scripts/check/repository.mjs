import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { posix, resolve } from 'node:path';

export const root = resolve(import.meta.dirname, '../..');

export function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

export function lineAt(text, offset) {
  return text.slice(0, offset).split('\n').length;
}

function jsonErrorLine(text, message) {
  const line = /line (\d+)/i.exec(message)?.[1];
  if (line) return Number(line);
  const position = /position (\d+)/i.exec(message)?.[1];
  if (position) return lineAt(text, Number(position));
  // V8 omits the position for some invalid tokens. Locate the first unrecognised JSON token.
  const token = /\s+|"(?:\\(?:["\\/bfnrt]|u[\da-fA-F]{4})|[^"\\\u0000-\u001f])*"|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|true|false|null|[{}[\],:]/iy;
  let offset = 0;
  while (offset < text.length && token.exec(text)) offset = token.lastIndex;
  return lineAt(text, offset);
}

export class Repository {
  files = new Set(git('ls-files', '-z').split('\0').filter(Boolean));
  directories = new Set(['.']);
  #spellings = new Map();
  #texts = new Map();
  #configs = new Map();
  errors = new Set();

  constructor() {
    for (const file of this.files) {
      let dir = posix.dirname(file);
      while (!this.directories.has(dir)) {
        this.directories.add(dir);
        dir = posix.dirname(dir);
      }
    }
    for (const path of [...this.files, ...this.directories]) this.#spellings.set(path.toLowerCase(), path);
  }

  error(file, line, target, reason) {
    this.errors.add(`${file}:${line}: ${JSON.stringify(target)} — ${reason}`);
  }

  pathProblem(path, fileOnly = false) {
    if (!this.files.has(path) && !this.directories.has(path)) {
      const spelling = this.#spellings.get(path.toLowerCase());
      return spelling ? `case mismatch, Git spells this ${spelling}` : `no tracked target at ${path}`;
    }
    if (fileOnly && !this.files.has(path)) return `expected a file, found directory ${path}`;
    if (!statSync(resolve(root, path), { throwIfNoEntry: false })) return `missing from working tree: ${path}`;
    return null;
  }

  read(file) {
    if (!this.#texts.has(file)) {
      try {
        this.#texts.set(file, readFileSync(resolve(root, file), 'utf8').replace(/\r\n?/g, '\n'));
      } catch (error) {
        this.error(file, 1, file, error.message);
        this.#texts.set(file, null);
      }
    }
    return this.#texts.get(file);
  }

  json(file) {
    if (!this.#configs.has(file)) {
      const text = this.read(file);
      let config;
      if (text !== null) {
        try {
          config = JSON.parse(text);
        } catch (error) {
          this.error(file, jsonErrorLine(text, error.message), file, 'invalid JSON: ' + error.message);
        }
      }
      this.#configs.set(file, config);
    }
    return this.#configs.get(file);
  }
}

export async function forEachLimit(items, limit, visit) {
  const pending = items.values();
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (const item of pending) await visit(item);
  }));
}
