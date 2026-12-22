import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { BLACKLIST_DIRS, redactText, cleanHostPath } from './history-files.mjs';

export function readClaudeProjectsPreview(claudeHome, maxProjects = 40) {
  const all = [];
  const projectsDir = join(claudeHome, 'projects');
  if (!existsSync(projectsDir)) {
    return { sessions: [], total_count: 0, returned_count: 0, truncated: false };
  }
  try {
    const entries = readdirSync(projectsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || BLACKLIST_DIRS.has(entry.name)) continue;
      const dir = join(projectsDir, entry.name);
      let latestMs = 0;
      let count = 0;
      try {
        for (const f of readdirSync(dir, { withFileTypes: true })) {
          if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
          count++;
          const m = statSync(join(dir, f.name)).mtimeMs;
          if (m > latestMs) latestMs = m;
        }
      } catch {}
      if (!count) continue;
      const decodedName = entry.name.replace(/--+/g, '/').replace(/^-/, '');
      all.push({
        tool: 'claude-code',
        id: entry.name,
        title: redactText(decodedName.split('/').at(-1) || entry.name, 100),
        cwd: existsSync(decodedName) ? cleanHostPath(decodedName) : '',
        updated_at: latestMs ? new Date(latestMs).toISOString() : null,
        session_count: count,
        raw_dir: dir,
      });
    }
  } catch {}
  all.sort((a, b) => (Date.parse(b.updated_at || 0) || 0) - (Date.parse(a.updated_at || 0) || 0));
  const sessions = all.slice(0, maxProjects);
  return {
    sessions,
    total_count: all.length,
    returned_count: sessions.length,
    truncated: all.length > sessions.length,
  };
}
