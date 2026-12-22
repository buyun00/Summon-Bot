import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { safeReadText, redactText, normalizeCwdKey, CREDENTIAL_FILE_RE, cleanHostPath, detectTechStack, readGitMeta } from './history-files.mjs';
import { readCodexSessionsPreview, findCodexRolloutFile } from './history-codex.mjs';
import { agyHomesList, readAgyConversationsPreview, readAgyFtsTurnsDetailed } from './history-agy.mjs';
import { extractTurnsFromJsonlDetailed } from './history-turns.mjs';

/**
 * Stage 2: Targeted deep read ONLY on user-selected projects/directories/rules.
 */
export function readProjectDeep(projectSelections = [], { sources = null, includeGlobalRules = true, maxSessionsPerProject = 4 } = {}) {
  const home = homedir();
  const codexHome = process.env.CODEX_HOME || join(home, '.codex');
  const claudeHome = process.env.CLAUDE_CONFIG_DIR || join(home, '.claude');
  const agyHome = join(home, '.gemini', 'antigravity');

  const selections = Array.isArray(projectSelections) ? projectSelections.slice(0, 8) : [];
  const explicitSources = Array.isArray(sources) && sources.length
    ? new Set(sources.map(s => String(s).toLowerCase()))
    : null;
  const inferredSources = new Set();
  for (const sel of selections) {
    if (sel && typeof sel === 'object') {
      if (Array.isArray(sel.sources)) {
        for (const s of sel.sources) inferredSources.add(String(s).toLowerCase());
      }
      if (Array.isArray(sel.session_refs)) {
        for (const ref of sel.session_refs) {
          const head = String(ref || '').split(':')[0].toLowerCase();
          if (head) inferredSources.add(head);
        }
      }
    }
  }
  const allowedSources = explicitSources || (inferredSources.size ? inferredSources : null);
  const allowSource = id => !allowedSources || allowedSources.has(id);

  const globalRules = [];
  if (includeGlobalRules) {
    for (const [source, filePath] of [
      ['codex', join(codexHome, 'AGENTS.md')],
      ['claude-code', join(claudeHome, 'CLAUDE.md')],
    ]) {
      if (!allowSource(source)) continue;
      const content = safeReadText(filePath);
      if (content) {
        globalRules.push({ source, path: filePath, size: content.length, content: redactText(content) });
      }
    }
  }

  const codexPreview = allowSource('codex') && existsSync(codexHome) ? readCodexSessionsPreview(codexHome, 600) : { sessions: [] };
  const codexIndex = codexPreview.sessions;
  const agyPreview = allowSource('agy') && agyHomesList(agyHome).length ? readAgyConversationsPreview(agyHome, 400) : { sessions: [] };
  const agyIndex = agyPreview.sessions;
  const results = [];

  for (const sel of selections) {
    readSelectedProject({ sel, codexIndex, maxSessionsPerProject, allowSource, results, codexHome, agyHome, agyIndex, claudeHome });
  }

  return {
    scanned_at: new Date().toISOString(),
    global_rules: globalRules,
    projects: results,
  };
}

function appendCodexExcerpts({ codexIndex, maxSessionsPerProject, cwdKey, nameLower, codexHome, entry }) {
  const matchedCodex = codexIndex.filter(s =>
    (cwdKey && normalizeCwdKey(s.cwd) === cwdKey)
    || (!cwdKey && nameLower && s.title.toLowerCase().includes(nameLower))
  ).slice(0, maxSessionsPerProject);

  const seenCodexIds = new Set();
  for (const s of matchedCodex) {
    seenCodexIds.add(s.id);
    const rollout = findCodexRolloutFile(codexHome, s.id, s.rollout_path);
    if (!rollout) {
      entry.missing_sources.push({ source: `codex:${s.id}`, reason: 'rollout_file_not_found' });
      continue;
    }
    const { turns, coverage } = extractTurnsFromJsonlDetailed(rollout);
    entry.session_excerpts.push({
      source: `codex:${s.id}`,
      title: s.title,
      file_path: rollout,
      updated_at: s.updated_at,
      turns,
      coverage,
    });
  }
  return seenCodexIds;
}

function agyExcerptReader(agyHome, entry) {
  const seenAgyIds = new Set();
  const appendAgyExcerpt = (cid, fallbackTitle = '', updatedAt = null) => {
    if (!cid || seenAgyIds.has(cid)) return;
    seenAgyIds.add(cid);
    const { turns: ftsTurns, file_path: ftsFilePath, coverage } = readAgyFtsTurnsDetailed(agyHome, cid);
    if (ftsTurns.length) {
      entry.session_excerpts.push({
        source: `agy:${cid}`,
        title: fallbackTitle || `AGY ${cid.slice(0, 8)}`,
        file_path: ftsFilePath,
        updated_at: updatedAt,
        turns: ftsTurns,
        coverage,
      });
      return;
    }
    for (const root of agyHomesList(agyHome)) {
      const dir = join(root.dir, 'brain', cid);
      if (!existsSync(dir)) continue;
      try {
        const md = readdirSync(dir).find(f => f.endsWith('.md') && !CREDENTIAL_FILE_RE.test(f));
        if (md) {
          const mdPath = join(dir, md);
          entry.session_excerpts.push({
            source: `agy:${cid}/${md}`,
            title: fallbackTitle || md,
            file_path: mdPath,
            updated_at: updatedAt,
            turns: [{ role: 'assistant', provenance: 'agy_brain_artifact', at: updatedAt, text: redactText(safeReadText(mdPath)) }],
            coverage: { bidirectional: false, file_path: mdPath, read_range: 'full', truncated: false },
          });
          return;
        }
      } catch {}
    }
    entry.missing_sources.push({ source: `agy:${cid}`, reason: 'agy_fts_and_brain_unavailable' });
  };
  return { seenAgyIds, appendAgyExcerpt };
}

function readReferencedSessions({ sel, maxSessionsPerProject, allowSource, seenCodexIds, codexIndex, codexHome, entry, agyIndex, appendAgyExcerpt, claudeHome }) {
  const refs = typeof sel === 'object' && Array.isArray(sel.session_refs) ? sel.session_refs : [];
  for (const ref of refs.slice(0, maxSessionsPerProject)) {
    const str = String(ref || '');
    if (str.startsWith('codex:') && allowSource('codex')) {
      const sid = str.replace(/^(?:codex:)+/, '');
      if (!sid || seenCodexIds.has(sid)) continue;
      seenCodexIds.add(sid);
      const meta = codexIndex.find(item => item.id === sid);
      const rollout = findCodexRolloutFile(codexHome, sid, meta?.rollout_path);
      const detailed = rollout ? extractTurnsFromJsonlDetailed(rollout) : null;
      if (detailed?.turns?.length || meta) {
        entry.session_excerpts.push({
          source: `codex:${sid}`,
          title: meta?.title || sid,
          ...(rollout ? { file_path: rollout } : {}),
          updated_at: meta?.updated_at || null,
          turns: detailed?.turns || [],
          coverage: detailed?.coverage || { bidirectional: false, read_range: 'missing', truncated: false },
        });
      } else {
        entry.missing_sources.push({ source: `codex:${sid}`, reason: 'rollout_file_not_found' });
      }
    } else if (str.startsWith('agy:') && allowSource('agy')) {
      const cid = str.replace(/^(?:agy:)+/, '');
      const meta = agyIndex.find(item => item.id === cid);
      appendAgyExcerpt(cid, meta?.title || '', meta?.updated_at || null);
    } else if (str.startsWith('claude-code:') && allowSource('claude-code')) {
      const dirName = str.replace(/^claude-code:(?:claude:)?/, '');
      const projDir = join(claudeHome, 'projects', dirName);
      if (existsSync(projDir)) {
        try {
          const jsonlFiles = readdirSync(projDir, { withFileTypes: true })
            .filter(f => f.isFile() && f.name.endsWith('.jsonl'))
            .map(f => ({ name: f.name, path: join(projDir, f.name), mtimeMs: statSync(join(projDir, f.name)).mtimeMs }))
            .sort((a, b) => b.mtimeMs - a.mtimeMs)
            .slice(0, 2);
          for (const f of jsonlFiles) {
            const { turns, coverage } = extractTurnsFromJsonlDetailed(f.path);
            if (turns.length) {
              entry.session_excerpts.push({
                source: `claude-code:${dirName}/${f.name}`,
                title: f.name,
                file_path: f.path,
                updated_at: new Date(f.mtimeMs).toISOString(),
                turns,
                coverage,
              });
            }
          }
        } catch {}
      } else {
        entry.missing_sources.push({ source: `claude-code:${dirName}`, reason: 'project_dir_not_found' });
      }
    }
  }
}

function readSelectedProject({ sel, codexIndex, maxSessionsPerProject, allowSource, results, codexHome, agyHome, agyIndex, claudeHome }) {
  const name = typeof sel === 'string' ? sel : String(sel?.name || sel?.cwd || sel?.id || '').trim();
  const cwd = cleanHostPath(typeof sel === 'object' && typeof sel.cwd === 'string' && sel.cwd.trim() ? sel.cwd.trim() : (typeof sel === 'string' && existsSync(sel) ? sel : ''));
  const entry = {
    name: name || (cwd ? basename(cwd) : 'project'),
    ...(cwd ? { cwd } : {}),
    tech_stack: cwd ? detectTechStack(cwd) : [],
    docs: [],
    git: cwd ? readGitMeta(cwd) : null,
    session_excerpts: [],
    missing_sources: [],
  };

  if (cwd && existsSync(cwd)) {
    for (const docName of ['AGENTS.md', 'AGENTS.zh-CN.md', 'CLAUDE.md', 'README.md', 'README.zh-CN.md']) {
      const docPath = join(cwd, docName);
      if (existsSync(docPath) && !CREDENTIAL_FILE_RE.test(docPath)) {
        try {
          const info = statSync(docPath);
          if (info.isFile() && info.size > 0) {
            entry.docs.push({ file: docName, path: docPath, size: info.size });
          }
        } catch {}
      }
    }
  }

  // Match relevant Codex sessions by cwd or name (newest first from state_db / session_index)
  const cwdKey = normalizeCwdKey(cwd);
  const nameLower = name.toLowerCase();
  const seenCodexIds = appendCodexExcerpts({ codexIndex, maxSessionsPerProject, cwdKey, nameLower, codexHome, entry });

  // Match AGY conversations by cwd or name as well as explicit session_refs
  const { seenAgyIds, appendAgyExcerpt } = agyExcerptReader(agyHome, entry);

  // Match explicit session_refs (e.g. codex:<id>, agy:<id>, or claude-code:<dir>)
  readReferencedSessions({ sel, maxSessionsPerProject, allowSource, seenCodexIds, codexIndex, codexHome, entry, agyIndex, appendAgyExcerpt, claudeHome });

  if (allowSource('agy') && seenAgyIds.size < maxSessionsPerProject) {
    const matchedAgy = agyIndex.filter(s =>
      !seenAgyIds.has(s.id)
      && ((cwdKey && normalizeCwdKey(s.cwd) === cwdKey) || (!cwdKey && nameLower && s.title.toLowerCase().includes(nameLower)))
    );
    for (const s of matchedAgy) {
      if (seenAgyIds.size >= maxSessionsPerProject) break;
      appendAgyExcerpt(s.id, s.title, s.updated_at);
    }
  }

  results.push(entry);
}
