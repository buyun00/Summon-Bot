import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function parseEnvText(text) {
  const values = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

export function loadLocalEnv(candidates = []) {
  const paths = [...candidates, join(packageRoot, '.env')];
  const seen = new Set();
  for (const candidate of paths) {
    if (!candidate) continue;
    const full = resolve(candidate);
    if (seen.has(full) || !existsSync(full)) continue;
    seen.add(full);
    try {
      const parsed = parseEnvText(readFileSync(full, 'utf8'));
      for (const [key, value] of Object.entries(parsed)) {
        if ((process.env[key] === undefined || process.env[key] === '') && value !== '') {
          process.env[key] = value;
        }
      }
    } catch {}
  }
}

export function normalizeEnvUrl(raw) {
  return String(raw || '').trim().replace(/\/+$/, '');
}
