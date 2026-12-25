import { parseFactPayload } from './prompt-facts.mjs';
import { runtimeFactSignature } from './prompt-signatures.mjs';
import { projectDeltaMessage, reconstructStateMap } from './prompt-state-delta.mjs';
import { appendRouteNotices, appendPeerActivity } from './prompt-activity.mjs';
import { builtInInstructions } from '../../../capabilities/bot-management/roles.mjs';
import { collectBotContextBundle } from '../../../capabilities/bot-management/folders.mjs';
import { readRoomMemory } from '../../../capabilities/memory/store.mjs';
import { appendPrivateMemory, appendProjectMemory, appendSharedCatalogs, appendSharedResultsAndVault,
  appendProfileFacts } from './prompt-catalogs.mjs';
import { appendAttentionFacts, appendClearedFacts } from './prompt-attention.mjs';

export { runtimeFactSignature } from './prompt-signatures.mjs';

// Truly near-immutable host/room invariants safe to anchor BEFORE the shared public room history.
// Mutable catalogs/memories (project_memory, host_profile, host_experience, shared_knowledge_index,
// room_pins, room_workspace_docs) live in L1_POST_FACT_TYPES AFTER public history so a single
// record_memory/knowledge/pin write never busts the 80k-150k public history KV cache across runs.
const L1_PRE_FACT_ORDER = new Map([
  ['user_profile', 0],
  ['vault_index', 1],
  ['workbench_static', 2],
  ['room_workspaces', 3],
  ['room_origin', 4],
  ['room_members', 5],
]);

const L1_POST_FACT_TYPES = new Set([
  'host_profile',
  'host_experience',
  'shared_knowledge_index',
  'project_memory',
  'room_pins',
  'room_workspace_docs',
  'bot_memory',
]);

function orderAndTagLayeredFacts(newFacts, sameRun) {
  const prefixAnchored = sameRun.some(msg => msg?.static_prefix_fact === true || msg?.role === 'assistant');
  if (prefixAnchored) return newFacts;
  const l1Pre = [];
  const l1Post = [];
  const l3 = [];
  for (const msg of newFacts) {
    const type = parseFactPayload(msg)?.type || null;
    if (type && L1_PRE_FACT_ORDER.has(type)) {
      l1Pre.push({ order: L1_PRE_FACT_ORDER.get(type), msg: { ...msg, static_prefix_fact: true } });
    } else if (type && L1_POST_FACT_TYPES.has(type)) {
      l1Post.push(msg);
    } else {
      l3.push(msg);
    }
  }
  l1Pre.sort((a, b) => a.order - b.order);
  return [...l1Pre.map(item => item.msg), ...l1Post, ...l3];
}

function newPromptFacts(facts, sameRun) {
  const previousExactFacts = new Set();
  const latestGroupedFacts = new Map();
  const deltaStates = reconstructStateMap(sameRun);
  for (const message of sameRun) {
    if (!message.runtime_fact) continue;
    const sig = runtimeFactSignature(message.content[0]?.text);
    if (sig.group) latestGroupedFacts.set(sig.group, sig.key);
    else previousExactFacts.add(sig.key);
  }
  const newFacts = [];
  for (const message of facts) {
    const projected = projectDeltaMessage(message, deltaStates);
    if (projected.action === 'skip') continue;
    if (projected.action === 'delta' || projected.action === 'baseline') {
      newFacts.push({ ...projected.message, runtime_fact: true });
      continue;
    }
    const sig = runtimeFactSignature(message.content[0]?.text);
    if (sig.group) {
      if (latestGroupedFacts.get(sig.group) === sig.key) continue;
      latestGroupedFacts.set(sig.group, sig.key);
    } else {
      if (previousExactFacts.has(sig.key)) continue;
      previousExactFacts.add(sig.key);
    }
    newFacts.push({ ...message, runtime_fact: true });
  }
  return newFacts;
}

export function collectPromptContext(platform, job, { boundaryFacts, authorizedView, sameRun, currentUserName, isRoomConversation, isPiSession, isEggBot }) {
  const { conversation, binding } = job;
  const facts = boundaryFacts.map(message => ({ ...message, view_revision: authorizedView }));
  appendRouteNotices({ job, authorizedView, isRoomConversation, conversation, facts });
  appendPeerActivity({ platform, job, authorizedView, sameRun, isRoomConversation, conversation, facts });
  const roomId = conversation.space?.kind === 'room' ? conversation.space.id : null;
  const effectiveRoomId = roomId
    || conversation.origin_room?.id
    || (isPiSession && conversation.session_id
      ? platform.executions?.record?.({ kind: 'session', id: conversation.session_id })?.origin_room?.id
      : null);
  const duty = builtInInstructions(binding.built_in_role, conversation.bot_id, roomId);
  const currentFolderBundle = collectBotContextBundle(platform.dataRoot, conversation.bot_id);
  const effectiveRoomRec = effectiveRoomId ? platform.store.get('rooms', effectiveRoomId) : null;
  const effectiveRoomWs = effectiveRoomRec ? platform.roomWorkspaces?.(effectiveRoomRec.id) : null;
  const attachedWsList = effectiveRoomWs?.attachedWorkspaces || [];
  const primaryAttachedWs = attachedWsList[0] || null;
  const currentProjectMemory = effectiveRoomId ? readRoomMemory(platform.dataRoot, effectiveRoomId).content.trim() : '';

  appendPrivateMemory({ platform, authorizedView, sameRun, conversation, facts });

  appendProjectMemory({ platform, authorizedView, sameRun, isRoomConversation, isPiSession, facts, effectiveRoomId, effectiveRoomRec });

  appendSharedCatalogs({ platform, authorizedView, sameRun, isRoomConversation, isPiSession, facts, effectiveRoomRec, effectiveRoomWs,
    attachedWsList, primaryAttachedWs, currentProjectMemory });
  appendSharedResultsAndVault({ platform, job, authorizedView, sameRun, isRoomConversation, isPiSession, isEggBot, conversation, facts,
    roomId });
  appendProfileFacts({ platform, authorizedView, sameRun, currentUserName, isRoomConversation, isPiSession, facts });
  const { activeTensionsRead, activeTensionsEmpty } = appendAttentionFacts({ platform, job, authorizedView, sameRun, isRoomConversation, isEggBot, conversation, binding, facts, roomId });
  appendClearedFacts({ authorizedView, sameRun, isRoomConversation, isEggBot, conversation, facts, roomId, activeTensionsRead,
    activeTensionsEmpty });

  const dedupedFacts = newPromptFacts(facts, sameRun);
  return { newFacts: orderAndTagLayeredFacts(dedupedFacts, sameRun), currentFolderBundle, duty };
}
