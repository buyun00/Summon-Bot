import { join, resolve } from 'node:path';
import { keyOf } from './contract.mjs';

export function workGroup(session) {
  return keyOf(session.origin_room?.id, session.origin_message_id ?? session.id);
}

/**
 * Materialize file/attachment resource_refs into a read-only host staging folder
 * so external work engines (agy/codex/claude-code/opencode/grok-build) can read
 * videos, audio, PDFs, PPTX, and other binary attachments directly from disk.
 */
export async function materializeSessionResources(platform, session, context) {
  const refs = Array.isArray(session?.resource_refs) ? session.resource_refs : [];
  const fileRefs = refs.filter(ref => ref?.kind === 'file' && typeof ref.id === 'string' && ref.id.trim());
  if (!fileRefs.length || !platform?.files?.materializeToHostPath) return [];
  const destDir = join(resolve(platform.dataRoot), 'capabilities', 'session-resources', session.id);
  const materialized = [];
  for (const ref of fileRefs.slice(0, 12)) {
    try {
      const entry = await platform.files.materializeToHostPath(ref.id, context, destDir);
      if (entry?.host_path) materialized.push(entry);
    } catch {
      // Non-fatal: skip unreadable or missing file refs
    }
  }
  return materialized;
}
