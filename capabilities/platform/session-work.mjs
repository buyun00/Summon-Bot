import { join, resolve } from 'node:path';
import { keyOf } from './contract.mjs';

export function workGroup(session) {
  return keyOf(session.origin_room?.id, session.origin_message_id ?? session.id);
}

export function sessionResourcesDir(dataRoot, sessionId) {
  return join(resolve(dataRoot), 'capabilities', 'session-resources', sessionId);
}

/**
 * Materialize file/attachment and workspace_file resource_refs into a read-only host staging folder
 * so external work engines (agy/codex/claude-code/opencode/grok-build/ACP) can natively receive
 * or directly read images, screenshots, reference art, videos, audio, PDFs, and other binary assets.
 */
export async function materializeSessionResources(platform, session, context, extraRefs = null) {
  const refs = Array.isArray(extraRefs) ? extraRefs : (Array.isArray(session?.resource_refs) ? session.resource_refs : []);
  if (!refs.length || !platform?.files) return [];
  const destDir = sessionResourcesDir(platform.dataRoot, session.id);
  const materialized = [];
  const seen = new Set();
  for (const ref of refs.slice(0, 12)) {
    if (!ref || typeof ref !== 'object') continue;
    try {
      let entry = null;
      if (ref.kind === 'file' && typeof ref.id === 'string' && ref.id.trim() && platform.files.materializeToHostPath) {
        const dedup = `file:${ref.id.trim()}`;
        if (seen.has(dedup)) continue;
        seen.add(dedup);
        entry = await platform.files.materializeToHostPath(ref.id.trim(), context, destDir);
      } else if (ref.kind === 'workspace_file' && typeof ref.workspace_id === 'string' && ref.workspace_id.trim() && typeof ref.path === 'string' && ref.path.trim() && platform.files.materializeWorkspaceFileToHostPath) {
        const dedup = `ws:${ref.workspace_id.trim()}:${ref.path.trim()}`;
        if (seen.has(dedup)) continue;
        seen.add(dedup);
        entry = await platform.files.materializeWorkspaceFileToHostPath(
          { kind: 'workspace', id: ref.workspace_id.trim() },
          ref.path.trim(),
          context,
          destDir,
        );
      }
      if (entry?.host_path) materialized.push(entry);
    } catch {
      // Non-fatal: skip unreadable or missing resource refs
    }
  }
  return materialized;
}
