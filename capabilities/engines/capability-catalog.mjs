import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expandHomePath } from './service.mjs';

function resolveEngineSkillDirs(engine) {
  const home = homedir();
  const seen = new Set();
  const dirs = [];
  const add = (rawDir, source) => {
    const abs = expandHomePath(rawDir);
    if (!abs) return;
    const key = process.platform === 'win32' ? abs.toLowerCase() : abs;
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push({ dir: abs, source });
  };
  const declared = Array.isArray(engine?.skill_dirs) ? engine.skill_dirs : [];
  for (const rawDir of declared) {
    const lower = String(rawDir).toLowerCase();
    const source = lower.includes('.agents') ? 'agents' : (engine?.id || 'engine');
    add(rawDir, source);
  }
  add(join(home, '.agents', 'skills'), 'agents');
  return dirs;
}

function parseSkillFrontmatter(raw, fallbackName) {
  const text = String(raw || '').replace(/\r\n/g, '\n');
  let name = fallbackName;
  let summary = '';
  const fm = text.match(/^---\n([\s\S]*?)\n---/);
  if (fm) {
    const block = fm[1];
    const nameMatch = block.match(/^\s*name:\s*["']?([^"'\n]+)["']?\s*$/m);
    if (nameMatch?.[1]?.trim()) name = nameMatch[1].trim().slice(0, 64);
    const descMatch = block.match(/^\s*description:\s*["']?([^\n]+?)["']?\s*$/m);
    if (descMatch?.[1]?.trim() && !/^[>|]-?$/.test(descMatch[1].trim())) {
      summary = descMatch[1].trim().replace(/^["']|["']$/g, '').slice(0, 120);
    } else {
      const multiline = block.match(/^\s*description:\s*[>|]-?\n((?:[ \t]+.+\n?)+)/m);
      if (multiline?.[1]) {
        summary = multiline[1].replace(/\s+/g, ' ').trim().slice(0, 120);
      }
    }
  }
  if (!summary) {
    const body = fm ? text.slice(fm[0].length) : text;
    const firstLine = body.split('\n').map(l => l.trim()).find(l => l && !l.startsWith('#') && !l.startsWith('```'));
    if (firstLine) summary = firstLine.slice(0, 120);
  }
  return { name, summary };
}

export function scanSkillsDirectory(dirPath, source, maxSkills = 24) {
  const results = [];
  if (!dirPath || !existsSync(dirPath)) return results;
  try {
    const entries = readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (results.length >= maxSkills) break;
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const skillFile = join(dirPath, entry.name, 'SKILL.md');
      if (!existsSync(skillFile)) continue;
      try {
        const raw = readFileSync(skillFile, 'utf8').slice(0, 4096);
        const { name, summary } = parseSkillFrontmatter(raw, entry.name);
        results.push({ name, summary, source });
      } catch {}
    }
  } catch {}
  return results;
}

function scanMcpServersForEngine(engine) {
  const servers = new Set();
  const configs = Array.isArray(engine?.mcp_configs) ? engine.mcp_configs : [];
  for (const cfgEntry of configs) {
    const cfgPath = expandHomePath(cfgEntry?.path || '');
    if (!cfgPath || !existsSync(cfgPath)) continue;
    try {
      const format = String(cfgEntry?.format || '').toLowerCase();
      if (format === 'toml_mcp_servers' || cfgPath.toLowerCase().endsWith('.toml')) {
        const raw = readFileSync(cfgPath, 'utf8');
        for (const m of raw.matchAll(/^\s*\[mcp_servers\.([^\]]+)\]/gm)) {
          if (m[1]) servers.add(m[1].trim().replace(/["']/g, ''));
        }
      } else if (format === 'json_mcpservers' || cfgPath.toLowerCase().endsWith('.json')) {
        const parsed = JSON.parse(readFileSync(cfgPath, 'utf8'));
        const map = parsed?.mcpServers || parsed?.mcp_servers || {};
        for (const k of Object.keys(map)) servers.add(k);
      }
    } catch {}
  }
  return [...servers].sort((a, b) => a.localeCompare(b)).slice(0, 16);
}

export function scanEngineResources(engine) {
  const skillMap = new Map();
  for (const { dir, source } of resolveEngineSkillDirs(engine)) {
    for (const skill of scanSkillsDirectory(dir, source)) {
      if (!skillMap.has(skill.name)) skillMap.set(skill.name, skill);
    }
  }
  const skills = [...skillMap.values()].slice(0, 24);
  // Replace objective probed state directly (never dead-union stale MCPs or fake baseline tags).
  const mcpServers = engine.installed ? scanMcpServersForEngine(engine) : [];
  return { skills, mcpServers };
}

export function codexInputModalities(discovered, activeModel) {
  const matched = (activeModel && discovered.models.find(m => m.id === activeModel))
    || discovered.models.find(m => m.isDefault)
    || discovered.models[0];
  if (!Array.isArray(matched?.inputModalities) || !matched.inputModalities.length) return null;
  return [...new Set(['text', ...matched.inputModalities])];
}

export function normalizeDiscoveredTools(tools) {
  return Array.isArray(tools)
    ? tools
        .filter(item => item && typeof item === 'object' && item.id)
        .slice(0, 32)
        .map(item => ({
          id: String(item.id).slice(0, 64),
          name: String(item.name || item.id).slice(0, 80),
          runtime_shape: 'discovered',
          ...(item.path ? { path: String(item.path).slice(0, 320) } : {}),
          ...(item.category ? { category: String(item.category).slice(0, 32) } : {}),
          ...(item.note ? { note: String(item.note).slice(0, 160) } : {}),
          ...(Array.isArray(item.watch_paths) && item.watch_paths.length ? { watch_paths: item.watch_paths } : {}),
        }))
    : [];
}
