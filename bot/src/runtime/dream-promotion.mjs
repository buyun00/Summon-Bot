import { readHostExperience, readHostProfile } from '../../../capabilities/memory/store.mjs';
import { textMessage } from '../context/projection.mjs';
import { applyKnowledgeUpdates, applyHostExperienceOps, applyHostProfileAppends } from './dream-archives.mjs';
import { PLATFORM_ACTOR, DREAM_META_STORE, RETRY_BACKOFF_MS } from './dream-settings.mjs';
import { deferTension, resolveTension, bindDreamModel, resolveBalancedThinking, parseJsonObject } from './dream-model.mjs';
import { runAuxModelWithTools } from './aux-tool-loop.mjs';
import { randomUUID } from 'node:crypto';

const PROMOTE_SYSTEM_PROMPT = [
  '你是 Summon Bot 的跨群全局晋升深梦（RoomDreamer · promote）。你在全局空闲时运行，负责对照多个群传回的晋升候选、反例/返修案例与现有全局知识库（`host-experience.md`、`knowledge/_index.md`），精准决定**晋升新知识、原地修订旧条目或淘汰过时全局经验**。',
  '',
  '## 四项核心动作',
  '1. **`host_experience_ops`（跨项目本机活经验 `host-experience.md`，按 `[topic]` 槽位原地编辑，单条 ≤300 字）**：',
  '   - 分区：`用户取向与资源原则` | `工具实操与避坑经验`；',
  '   - 只收**真正跨项目复用**的宿主机环境/CLI/工作引擎实操避坑与资源原则；单项目业务节点、单轮版本号、单群阶段结论严禁晋升；',
  '   - 同主题必须复用既有 `topic` 原地修订或合并，已失效旧经验用 `remove: true` 清理。',
  '2. **`knowledge_updates`（跨项目长青通用手册，根目录 `<topic>.md`，最多 3 篇）**：',
  '   - 仅当某个跨项目主题内容较丰富（如完整部署/引擎/调试范式）时原地合并进根目录 `<topic>.md`，并在 `host_experience_ops` 留 1 句指针；',
  '   - 严禁写 `projects/...` 或轮次流水文件名，严禁明文密钥。',
  '3. **`host_profile_append`（仅确认无疑的跨群永久用户画像/红线，默认 `[]`，最多 2 条）**。',
  '4. **`policy_ideas`（默认 `[]`，最多 1 条）**：',
  '   - **极度克制**：仅当确实存在需要用户亲自拍板的长期策略调整（如新建/停用常驻专员、改动额度/红线策略、重构工作流）时才输出；普通避坑和经验直接静默写入 `host_experience_ops` / `knowledge_updates`，绝不为常规沉淀发决策卡！',
  '',
  '## 严格输出格式（只输出单个合法 JSON 对象，不加 Markdown 代码块或任何额外说明）',
  '{"host_experience_ops":[{"topic":"tool-slug","section":"用户取向与资源原则|工具实操与避坑经验","text":"<=300字","replaces":"可选旧表述","remove":false}],"knowledge_updates":[{"path":"topic-name.md","mode":"merge","section":"可选小节标题","summary":"变更简述","content":"精简 Markdown 要点"}],"host_profile_append":[{"topic":"style-slug","section":"身份与沟通偏好|通用工程与交互红线","text":"<=220字"}],"policy_ideas":[{"title":"<=60字","summary":"<=300字","suggested_action":"<=160字"}]}',
].join('\n');

function buildPromotionPrompt(dream, tension) {
  const hostExpSnap = readHostExperience(dream.platform.dataRoot);
  const hostProfileSnap = readHostProfile(dream.platform.dataRoot);
  const allKnowledge = dream.platform.knowledge?.list?.() || [];
  const evergreenDocs = allKnowledge
    .filter(doc => doc?.path && !doc.path.startsWith('projects/') && doc.path !== '_index.md')
    .map(({ path, title, summary }) => ({ path, title, ...(summary ? { summary } : {}) }));

  const promotionCandidates = Array.isArray(tension.meta?.promotion_candidates)
    ? tension.meta.promotion_candidates
    : [];

  const recentClaims = (dream.platform.cognitionStore?.listClaims?.({ status: 'active' }) || [])
    .filter(c => (c.allowed_reuse === true || c.visibility === 'shared_signal' || c.scope?.kind === 'global')
      && (c.claim_type === 'counterexample' || c.claim_type === 'preference' || c.claim_type === 'instruction' || (c.capability_tags || []).length > 0))
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
    .map(c => ({
      id: c.id,
      claim_type: c.claim_type,
      subject: c.subject,
      proposition: c.proposition,
      scope: c.scope?.kind || 'room',
      capability_tags: c.capability_tags || [],
      pos: (c.positive_evidence || []).length,
      neg: (c.negative_evidence || []).length,
    }));

  const notableCases = (dream.platform.cognitionStore?.listWorkCases?.({ limit: 50 }) || [])
    .filter(wc => (Number(wc.repair_count) || 0) >= 2 || (wc.user_feedback || []).some(f => f?.polarity === 'correction' || f?.polarity === 'negative'))
    .map(wc => ({
      id: wc.id,
      repair_count: wc.repair_count || 0,
      capability_tags: wc.capability_tags || [],
      ...(wc.visibility === 'shared_signal' ? {
        title: wc.title,
        user_feedback: (wc.user_feedback || []).map(f => ({ polarity: f.polarity, summary: f.summary })),
      } : {
        feedback_count: (wc.user_feedback || []).filter(f => f?.polarity === 'correction' || f?.polarity === 'negative').length,
      }),
    }));

  const payload = {
    trigger: tension.meta?.trigger_reason || 'promote',
    promotion_candidates: promotionCandidates,
    recent_cognition_claims: recentClaims,
    notable_work_cases: notableCases,
    current_host_experience_file: hostExpSnap.file_path,
    current_host_experience: hostExpSnap.content || null,
    current_host_profile_file: hostProfileSnap.file_path,
    current_host_profile: hostProfileSnap.content || null,
    existing_evergreen_knowledge: evergreenDocs,
  };

  const messages = [
    { role: 'system', timestamp: Date.now(), content: PROMOTE_SYSTEM_PROMPT },
    textMessage(payload),
  ];
  return { hostExpSnap, hostProfileSnap, promotionCandidates, messages };
}

function commitPromotion({ dream, tension, hostExpSnap, hostProfileSnap, promotionCandidates, parsed }) {
  const knowledgeRes = applyKnowledgeUpdates(dream, parsed.knowledge_updates, { evergreenOnly: true });
  const updatedKnowledgePaths = knowledgeRes.updated;
  const failedArchives = knowledgeRes.failed || [];

  // Strict lossless guard: if any evergreen knowledge archive failed to persist, defer ALL host_experience
  // edits in this batch so original entries are NEVER replaced with pointers before the archive is on disk.
  const safeHostExpOps = failedArchives.length > 0
    ? []
    : (Array.isArray(parsed.host_experience_ops) ? parsed.host_experience_ops : []);

  const updatedHostExperience = applyHostExperienceOps(dream, safeHostExpOps, hostExpSnap);
  const updatedHostProfile = applyHostProfileAppends(dream, parsed.host_profile_append, hostProfileSnap);

  let recordedIdeas = 0;
  if (Array.isArray(parsed.policy_ideas) && dream.platform.field?.recordIdea) {
    for (const idea of parsed.policy_ideas) {
      if (!idea?.title || !idea?.summary) continue;
      if (dream.hasSecret(idea.title) || dream.hasSecret(idea.summary)) continue;
      try {
        dream.platform.field.recordIdea({
          domain: 'team.reflect',
          title: String(idea.title),
          summary: String(idea.summary),
          suggested_action: idea.suggested_action ? String(idea.suggested_action) : '',
          visibility: 'shared_signal',
          evidence_refs: tension.evidence_refs || [],
        }, PLATFORM_ACTOR);
        recordedIdeas++;
      } catch {}
    }
  }

  if (failedArchives.length === 0) {
    try {
      dream.platform.store.save(DREAM_META_STORE, {
        id: 'global:promote',
        last_promote_at: new Date().toISOString(),
        candidates_processed: promotionCandidates.length,
        updated_host_experience: updatedHostExperience,
        updated_knowledge_paths: updatedKnowledgePaths,
      });
    } catch {}
  }

  dream.backoffUntil.delete('promote:global');
  if (failedArchives.length > 0) {
    deferTension(dream, tension.id, RETRY_BACKOFF_MS);
  } else {
    resolveTension(dream,
      tension.id,
      `promoted(exp=${updatedHostExperience}, knowledge=${updatedKnowledgePaths.length}, ideas=${recordedIdeas})`,
      tension.revision,
    );
  }

  dream.runtime.emit('room_dream.completed', {
    mode: 'promote',
    room_id: null,
    trigger: tension.meta?.trigger_reason || 'promote',
    updated_host_experience: updatedHostExperience,
    updated_host_profile: updatedHostProfile,
    updated_knowledge_paths: updatedKnowledgePaths,
    recorded_ideas: recordedIdeas,
  });
}

export async function runPromote(dream, tension, controller) {
  if (dream.closed || dream.runtime.draining || dream.platform.draining) return;
  const bound = bindDreamModel(dream);
  if (!bound) {
    deferTension(dream, tension.id, RETRY_BACKOFF_MS);
    return;
  }
  const { model } = bound;

  const { hostExpSnap, hostProfileSnap, promotionCandidates, messages } = buildPromotionPrompt(dream, tension);

  const reasoning = resolveBalancedThinking(model);
  const auxRes = await runAuxModelWithTools({
    runtime: dream.runtime,
    model,
    messages,
    roomId: null,
    actor: PLATFORM_ACTOR,
    allowReadOnlyEngine: true,
    streamOptions: {
      signal: controller.signal,
      reasoning,
      usageContext: {
        purpose: 'room_dream',
        botId: 'platform-dreamer',
        roomId: null,
        sessionId: 'room-dream:promote:global',
        runId: randomUUID(),
        chargeAccount: 'host',
        submittedBy: PLATFORM_ACTOR,
      },
    },
  });
  const answer = auxRes.message;
  if (dream.closed || controller.signal.aborted) return;
  if (answer?.stopReason !== 'stop') {
    dream.backoffUntil.set('promote:global', Date.now() + RETRY_BACKOFF_MS);
    deferTension(dream, tension.id, RETRY_BACKOFF_MS);
    return;
  }

  const raw = auxRes.text || '';
  const parsed = parseJsonObject(raw);
  if (!parsed) {
    dream.backoffUntil.set('promote:global', Date.now() + RETRY_BACKOFF_MS);
    deferTension(dream, tension.id, RETRY_BACKOFF_MS);
    return;
  }

  return commitPromotion({ dream, tension, hostExpSnap, hostProfileSnap, promotionCandidates, parsed });
}
