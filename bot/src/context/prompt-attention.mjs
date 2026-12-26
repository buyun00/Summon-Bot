import { runtimeRecords as R } from '../storage/runtime-records.mjs';
import { textMessage } from './projection.mjs';
import { hadNonEmptyFactInRun, parseFactPayload } from './prompt-facts.mjs';
import { buildRoomStateSummary } from '../../../capabilities/platform/room-state-summary.mjs';
import { isBuiltinSystemRoom, groupLeadRole, eggbotRole, defaultPublicDuty } from '../../../capabilities/bot-management/roles.mjs';
import { listMemberTemporaryFocus } from '../../../capabilities/bot-management/service.mjs';
import { isSurfaceLifecycleTension } from '../../../capabilities/platform/attention-surface.mjs';
import { isDreamTension } from '../../../capabilities/platform/attention-signals.mjs';

function appendGlanceBriefs({ platform, job, authorizedView, conversation, facts, briefMandateIds, briefRoomIds }) {
  const runRecord = job.inbox?.run?.(job.runId);
  const activeRoutes = (runRecord?.route_ids || [])
    .map(id => job.inbox.store.getRecord(R.route, id))
    .filter(r => r && r.pulse_glance_brief);
  if (activeRoutes.length) {
    const shortenUuid = value => String(value || '').replace(/\b([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '$1');
    const briefs = activeRoutes.map(r => {
      const ev = job.inbox.event(r.event_id);
      const tension = ev?.tension_id ? platform.field.getTension(ev.tension_id) : null;
      if (ev?.trigger_type === 'horizon_resurface') {
        const hMeta = tension?.meta || {};
        if (!tension || ['resolved', 'dismissed', 'expired'].includes(tension.status)) return null;
        if (hMeta.resurface_cancelled_at || !hMeta.resurface_at) return null;
        if (ev.horizon_version != null && hMeta.resurface_version != null && Number(ev.horizon_version) !== Number(hMeta.resurface_version)) {
          return null;
        }
        if (ev.horizon_at && hMeta.resurface_at !== ev.horizon_at) return null;
      }
      if (ev?.mandate_id) briefMandateIds.add(ev.mandate_id);
      if (tension?.meta?.mandate_id) briefMandateIds.add(tension.meta.mandate_id);
      if (ev?.roomId) briefRoomIds?.add(ev.roomId);
      if (ev?.space?.kind === 'room' && ev.space.id) briefRoomIds?.add(ev.space.id);
      if (tension?.room_id) briefRoomIds?.add(tension.room_id);
      const tensionRoomName = tension?.room_id ? (platform.store.get('rooms', tension.room_id)?.name || '') : '';
      const cleanMeta = tension?.meta && typeof tension.meta === 'object'
        ? (() => {
            const { room_id: _droppedRoomId, ...rest } = tension.meta;
            return Object.keys(rest).length ? rest : null;
          })()
        : null;
      return {
        mode: r.pulse_glance_mode || ev?.handoff_mode || 'private',
        brief: shortenUuid(r.pulse_glance_brief),
        ...(ev?.trigger_type ? { trigger_type: ev.trigger_type } : {}),
        ...(ev?.action_id ? { action_id: ev.action_id } : {}),
        ...(ev?.decision_id ? { decision_id: ev.decision_id } : {}),
        ...(ev?.mandate_id ? { mandate_id: ev.mandate_id } : {}),
        ...(ev?.mandate_version != null ? { mandate_version: ev.mandate_version } : {}),
        ...(tension ? {
          tension: {
            id: tension.id,
            revision: tension.revision,
            domain: tension.domain,
            subject: shortenUuid(tension.subject),
            summary: tension.summary,
            ...(tensionRoomName ? { room_name: tensionRoomName } : {}),
            ...(tension.room_id ? { room_short_id: String(tension.room_id).slice(0, 8) } : {}),
            deliverable: tension.deliverable,
            delivery_owner: tension.delivery_owner,
            contributions: tension.contributions || [],
            ...(cleanMeta ? { meta: cleanMeta } : {}),
          },
        } : {}),
      };
    }).filter(Boolean);
    const isPrivateSpace = conversation.space?.kind === 'bot';
    if (briefs.length) {
      facts.push({
        ...textMessage({
          type: 'activation_brief',
          mode: isPrivateSpace ? 'private' : 'room',
          guidance: isPrivateSpace
            ? '当前处于 Bot 私有后台空间（不会污染任何群聊上下文）。请专注执行 brief 指定的查证、体检、子步贡献、受托实验或经验沉淀（单项目规矩/避坑用 summon_record_memory({ scope:"room", room:"<群名>", topic, section, text }) 写入项目活规矩板，跨项目本机经验用 summon_record_memory({ scope:"host_experience", topic, section, text })，长手册合并进 knowledge/，不要烂在 platform-ideas；仅确需用户拍板新建专员/重大调整时才 record_idea）；默认无需向群聊发言，仅当完成核实且确有高价值结果需要通知原群（并确认原群未自行解决）时，才显式传 to 发一条极简人话并结案张力。'
            : '本次唤醒来自平台活体激活（PulseGlance / 自主决策移交）。请结合原群最新上下文复核新鲜度：若用户或同伴已解决则静默结案张力不打扰；若携带 mandate_id 请严格在常驻授权范围内执行；若确需发言，自然简洁地开口并在完成后更新或结案对应张力。',
          items: briefs,
        }),
        view_revision: authorizedView,
      });
    }
  }
}

function appendMandates({ platform, job, authorizedView, sameRun, facts, roomId, briefMandateIds, briefRoomIds }) {
  if (platform.cognitionStore?.listMandates) {
    try {
      const rawMandates = platform.cognitionStore.listMandates({ status: 'active' }).filter(m => {
        const allowedRooms = Array.isArray(m.scope?.rooms) && m.scope.rooms.length
          ? m.scope.rooms
          : (m.room_id ? [m.room_id] : []);
        if (!roomId) {
          // In private bot space, inject cross-room mandates, explicitly referenced mandates,
          // and mandates scoped to the triggering tension's origin room(s).
          return allowedRooms.length === 0
            || briefMandateIds.has(m.id)
            || (briefRoomIds?.size > 0 && allowedRooms.some(rid => briefRoomIds.has(rid)));
        }
        return !allowedRooms.length || allowedRooms.includes(roomId);
      });
      const mandateItems = rawMandates.map(m => ({
        mandate_id: m.mandate_id || m.id,
        version: m.version || 1,
        status: m.status,
        title: m.title,
        summary: m.summary,
        scope: m.scope,
        allowed_actions: m.allowed_actions || [],
        forbidden_actions: m.forbidden_actions || [],
        resources: m.resources || {},
        frequency_limit: m.frequency_limit || null,
        duration_limit_minutes: m.duration_limit_minutes || null,
        delivery_target: m.delivery_target || 'summon_hub',
        valid_until: m.valid_until || null,
        runs_used: m.usage_ledger?.total_runs || 0,
        minutes_used: m.usage_ledger?.total_minutes || 0,
        cost_usd_used: m.usage_ledger?.total_cost_usd || 0,
      }));
      const mandateSig = JSON.stringify(mandateItems.map(m => [m.mandate_id, m.version, m.runs_used, m.minutes_used, m.cost_usd_used]));
      if (mandateItems.length === 0) {
        if (job.lastActiveMandatesSig || hadNonEmptyFactInRun(sameRun, 'active_mandates', 'items')) {
          job.lastActiveMandatesSig = null;
          facts.push({
            ...textMessage({
              type: 'active_mandates',
              room_id: roomId || null,
              items: [],
              note: '当前已无生效中的常驻委托（可能已暂停、撤销或到期）。',
            }),
            view_revision: authorizedView,
          });
        }
      } else if (mandateSig !== (job.lastActiveMandatesSig ?? null)) {
        job.lastActiveMandatesSig = mandateSig;
        facts.push({
          ...textMessage({
            type: 'active_mandates',
            room_id: roomId || null,
            usage: '当前生效的用户常驻委托（Mandate）。在授权范围、允许动作、禁用条款、预算与时长内可直接执行；无人值守隔离实验须先调 summon_manage_field({action:"prepare_experiment", mandate_id, mandate_version, ...}) 再 open_session，完成后调 summon_manage_field({action:"complete_experiment", ...}) 独立评价并结算；需扩大范围时用 summon_manage_field({action:"draft_mandate", ...}) 起草交用户确认，绝不越权。',
            items: mandateItems,
          }),
          view_revision: authorizedView,
        });
      }
    } catch {}
  }
}

function appendRoomSummary({ platform, job, authorizedView, conversation, facts, roomId }) {
  // Recoverable Room State Summary derived from authoritative records (P2 / Section 5).
  // Omit static `members` / `workspaces` (anchored in L1_PRE), volatile `governance_snapshot_at`,
  // `open_prompts` (already emitted in `room_open_prompts`), and bulky session fields already in `room_tasks`.
  if (roomId && platform.store) {
    try {
      const roomState = buildRoomStateSummary(platform, roomId, { actor: { kind: 'bot', id: conversation.bot_id } });
      if (roomState) {
        const {
          state_version: _sig,
          workspaces: _ws,
          members: rawMembers,
          governance_snapshot_at: _govAt,
          open_prompts: _dupPrompts,
          matters: rawMatters,
          standalone_sessions: rawStandalone,
          ...restSummary
        } = roomState;
        const memberFocus = Array.isArray(rawMembers)
          ? rawMembers
              .filter(m => m && (m.temporary_focus_count > 0 || (Array.isArray(m.focus_versions) && m.focus_versions.length)))
              .map(m => ({ id: m.id, name: m.name, temporary_focus_count: m.temporary_focus_count, focus_versions: m.focus_versions }))
          : [];
        const matters = Array.isArray(rawMatters)
          ? rawMatters.map(m => ({
              goal_id: m.goal_id,
              goal_revision: m.goal_revision,
              revision: m.revision,
              title: m.title,
              status: m.status,
              owner_bot_id: m.owner_bot_id,
              ...(m.goal_origin_message_id ? { goal_origin_message_id: m.goal_origin_message_id } : {}),
              ...(m.trigger_message_id ? { trigger_message_id: m.trigger_message_id } : {}),
              ...(m.gate_locked ? { gate_locked: true } : {}),
              ...(m.waiting_on ? { waiting_on: m.waiting_on } : {}),
              ...(Array.isArray(m.active_sessions) && m.active_sessions.length ? {
                active_sessions: m.active_sessions.map(s => ({
                  session_id: s.session_id,
                  status: s.status,
                  owner_bot_id: s.owner_bot_id,
                  goal_revision: s.goal_revision,
                  ...(s.delivered_goal_revision != null ? { delivered_goal_revision: s.delivered_goal_revision } : {}),
                })),
              } : {}),
              ...(Array.isArray(m.recent_deliverables) && m.recent_deliverables.length ? { recent_deliverables: m.recent_deliverables } : {}),
            }))
          : [];
        const standaloneSessions = Array.isArray(rawStandalone)
          ? rawStandalone.map(s => ({
              session_id: s.session_id,
              engine: s.engine,
              status: s.status,
              owner_bot_id: s.owner_bot_id,
              goal_revision: s.goal_revision,
              ...(s.delivered_goal_revision != null ? { delivered_goal_revision: s.delivered_goal_revision } : {}),
            }))
          : [];
        facts.push({
          ...textMessage({
            ...restSummary,
            ...(matters.length ? { matters } : {}),
            ...(standaloneSessions.length ? { standalone_sessions: standaloneSessions } : {}),
            ...(memberFocus.length ? { member_focus: memberFocus } : {}),
            note: '由平台权威记录实时生成的可恢复群治理摘要（任务步骤与会话明细见 room_tasks）；派工、扩围、纠偏或结案前请核对 goal_revision、stop_epoch 与待决决定。',
          }),
          view_revision: authorizedView,
        });
      }
    } catch {}
  }
}

function appendSpecialists({ platform, job, authorizedView, sameRun, isEggBot, binding, facts, roomId, roomRec }) {
  // Reusable platform specialist directory for formal Project groups (always available at any stage, no message-count cap or truncation)
  if (
    roomId && platform.store && roomRec
    && roomRec.mode === 'group'
    && (roomRec.room_lifecycle || 'project') !== 'focus'
    && !isBuiltinSystemRoom(roomId)
    && (binding?.built_in_role?.id === groupLeadRole || isEggBot)
  ) {
    try {
      const roomMemberIdSet = new Set(roomRec.members || []);
      const teamCatalog = (platform.store.list('platform-bots') || [])
        .filter(b => b && !b.archivedAt && b.enabled !== false && !roomMemberIdSet.has(b.id)
          && (b.built_in_role?.id || 'default') !== groupLeadRole && b.built_in_role?.id !== eggbotRole)
        .map(b => ({
          id: b.id,
          name: b.name || b.id,
          duty: b.public_duty || defaultPublicDuty(b) || '',
        }));
      const teamCatalogSig = JSON.stringify([roomRec.promoted_at || '', ...teamCatalog.map(b => [b.id, b.name, b.duty])]);
      if (teamCatalogSig !== (job.lastTeamCatalogSig ?? null)) {
        job.lastTeamCatalogSig = teamCatalogSig;
        if (teamCatalog.length) {
          facts.push({
            ...textMessage({
              type: 'available_team_bots',
              room_id: roomId,
              note: '平台当前可随时跨群复用的常驻专员完整目录（未在当前群内；正式项目群任意阶段——含开场、从 Focus 升格后或中途扩展新专业域时——均可直接 configure_room(add_members) 复用或 create_bot 补建长期专员）。',
              items: teamCatalog,
            }),
            view_revision: authorizedView,
          });
        } else if (hadNonEmptyFactInRun(sameRun, 'available_team_bots', 'items')) {
          facts.push({
            ...textMessage({
              type: 'available_team_bots',
              room_id: roomId,
              items: [],
              note: '平台当前暂无群外可复用常驻专员，确有长期新职能缺口时可按需 create_bot 补建。',
            }),
            view_revision: authorizedView,
          });
        }
      }
    } catch {}
  }
}

function appendTemporaryFocus({ platform, job, authorizedView, sameRun, conversation, facts, roomId }) {
  // Per-room, per-matter temporary focus directives (isolated from long-term Bot instructions; P1.5 & P3)
  if (roomId && platform.store) {
    try {
      const focusItems = listMemberTemporaryFocus(platform.store, { roomId, botId: conversation.bot_id });
      const focusSig = JSON.stringify(focusItems.map(f => `${f.id}:v${f.version}`));
      if (focusSig !== (job.lastTemporaryFocusSig ?? null)) {
        job.lastTemporaryFocusSig = focusSig;
        if (focusItems.length) {
          facts.push({
            ...textMessage({
              type: 'member_temporary_focus',
              room_id: roomId,
              note: '以下为当前群/事项的临时关注指令（随事项结束自动清除，不影响长期身份与跨群复用；你始终保留独立专业判断与异议权）。',
              items: focusItems.map(f => ({
                matter_key: f.matter_key,
                version: f.version,
                ...(f.goal ? { goal: f.goal } : {}),
                ...(f.watch_changes ? { watch_changes: f.watch_changes } : {}),
                ...(f.allowed_actions ? { allowed_actions: f.allowed_actions } : {}),
                ...(f.stop_conditions ? { stop_conditions: f.stop_conditions } : {}),
              })),
            }),
            view_revision: authorizedView,
          });
        } else if (hadNonEmptyFactInRun(sameRun, 'member_temporary_focus', 'items')) {
          facts.push({
            ...textMessage({ type: 'member_temporary_focus', room_id: roomId, items: [], note: '此前临时关注指令已清除。' }),
            view_revision: authorizedView,
          });
        }
      }
    } catch {}
  }
}

function appendCognition({ platform, job, authorizedView, sameRun, conversation, facts, roomId, roomRec }) {
  // Scoped cognition context (active instructions, counterexamples, related work cases & rejected versions) via CognitionResolver
  if (platform.cognitionResolver && roomId) {
    try {
      const activeRoomTasks = platform.tasks?.rawForRoom?.(roomId)?.filter(t => ['active', 'waiting'].includes(t.status)) || [];
      const primaryTask = activeRoomTasks[0] || null;
      const recentUserTexts = (platform.room?.recentMessages?.(roomId, conversation.bot_id, 6) || [])
        .filter(m => m?.senderId === 'user' && typeof m.content === 'string' && m.content.trim())
        .slice(-3)
        .map(m => m.content.trim());
      const taskTerms = activeRoomTasks.flatMap(t => [
        t.title,
        t.done_criteria,
        t.original_request_snapshot?.text,
      ]);
      const qText = [
        ...taskTerms,
        ...recentUserTexts,
        roomRec?.name,
      ].filter(Boolean).join(' ');
      const cog = platform.cognitionResolver.resolveForQuery({
        actor: { kind: 'bot', id: conversation.bot_id },
        roomId,
        goalId: primaryTask?.id || null,
        query: qText,
        limit: 24,
        budgetChars: 16000,
      });
      const allPrefs = (platform.cognitionResolver.resolvePreferences({
        actor: { kind: 'bot', id: conversation.bot_id },
        roomId,
        goalId: primaryTask?.id || null,
      }) || []).filter(p => !p.unknown && !p.auto_apply_paused);
      // Keep foreground attention focused: only inject preferences that apply to current room/global scope;
      // other rooms' preferences remain discoverable on demand via summon_find without bloating current context.
      const effectivePrefs = allPrefs.filter(p => p.applies_to_current !== false);
      const hasCog = cog.instructions.length || effectivePrefs.length || cog.counterexamples.length || cog.related_cases.length;
      if (hasCog) {
        const hasCogInRun = sameRun.some(m => m?.runtime_fact && (m.content?.[0]?.text?.startsWith('{"type":"cognition_context"') || m.content?.[0]?.text?.startsWith('{"type":"cognition_context_delta"')));
        const cogSig = JSON.stringify([
          cog.instructions.map(i => `${i.id}:${i.revision}`),
          effectivePrefs.map(p => `${p.id}:${p.estimate}`),
          cog.counterexamples.map(c => c.id),
          cog.related_cases.map(rc => `${rc.id}:${rc.rejected_versions?.length || 0}`),
        ]);
        if (!hasCogInRun || cogSig !== (job.lastCognitionSig ?? null)) {
          job.lastCognitionSig = cogSig;
          facts.push({
            ...textMessage({
              type: 'cognition_context',
              room_id: roomId,
              note: '已分开列出：instructions 与 preferences（use:"effective"）为明确适用于当前工作范围的约束/偏好；counterexamples 与 related_cases（use:"reference"）为跨案例或跨群参考经验目录（仅列主题/标题与状态），需要详情时按需调用 summon_read(read_args) 读取原文，须结合本群环境独立判断，不得直接当作当前禁令或执行授权。',
              ...(cog.instructions.length ? {
                instructions: cog.instructions.map(i => ({
                  id: i.id,
                  scope: i.scope,
                  ...(i.origin ? { origin: i.origin } : {}),
                  revision: i.revision || 1,
                  use: 'effective',
                  subject: i.subject,
                  proposition: i.proposition,
                })),
              } : {}),
              ...(effectivePrefs.length ? {
                preferences: effectivePrefs.map(p => ({
                  id: p.id,
                  scope: p.scope,
                  ...(p.origin ? { origin: p.origin } : {}),
                  use: 'effective',
                  subject: p.subject,
                  proposition: p.proposition,
                  estimate: p.estimate,
                  sample_bias: p.sample_bias,
                })),
              } : {}),
              ...(cog.counterexamples.length ? {
                counterexamples: cog.counterexamples.map(c => ({
                  id: c.id,
                  subject: c.subject,
                  ...(c.origin ? { origin: c.origin } : {}),
                  revision: c.revision || 1,
                  use: 'reference',
                  read_args: c.read_args || { ref: { kind: 'claim', id: c.id } },
                })),
              } : {}),
              ...(cog.related_cases.length ? {
                related_cases: cog.related_cases.map(rc => ({
                  id: rc.id,
                  title: rc.title,
                  status: rc.terminal_status,
                  usability: rc.usability_status,
                  repair_count: rc.repair_count,
                  ...(rc.rejected_versions?.length ? { rejected_version_count: rc.rejected_versions.length } : {}),
                  ...(rc.origin ? { origin: rc.origin } : {}),
                  revision: rc.revision || rc.goal_revision || 1,
                  use: 'reference',
                  read_args: rc.read_args || { ref: { kind: 'work_case', id: rc.id } },
                })),
              } : {}),
            }),
            view_revision: authorizedView,
          });
        }
      }
    } catch {}
  }
}

export function appendClearedFacts({ authorizedView, sameRun, isRoomConversation, isEggBot, conversation, facts, roomId, activeTensionsRead,
  activeTensionsEmpty }) {
  // Explicit empty-state tombstones when previously non-empty snapshots clear to empty mid-run.
  const presentFactTypes = new Map();
  for (const msg of facts) {
    const parsed = parseFactPayload(msg);
    if (parsed?.type) presentFactTypes.set(parsed.type, { msg, parsed });
  }
  if (isRoomConversation && roomId) {
    if (!presentFactTypes.has('room_pins') && hadNonEmptyFactInRun(sameRun, 'room_pins', 'pins')) {
      facts.push({
        ...textMessage({ type: 'room_pins', room: conversation.space, pins: [], note: '本群当前已无钉选参考资产。' }),
        view_revision: authorizedView,
      });
    }
    if (!presentFactTypes.has('room_open_prompts') && hadNonEmptyFactInRun(sameRun, 'room_open_prompts', 'prompts')) {
      facts.push({
        ...textMessage({ type: 'room_open_prompts', room: { kind: 'room', id: roomId }, prompts: [], note: '本群当前已无未答提问/选择框。' }),
        view_revision: authorizedView,
      });
    }
    if (!presentFactTypes.has('room_tasks') && hadNonEmptyFactInRun(sameRun, 'room_tasks', 'tasks')) {
      facts.push({
        ...textMessage({ type: 'room_tasks', room: { kind: 'room', id: roomId }, tasks: [] }),
        view_revision: authorizedView,
      });
    }
    if (activeTensionsRead && activeTensionsEmpty && !presentFactTypes.has('active_tensions') && hadNonEmptyFactInRun(sameRun, 'active_tensions', 'items')) {
      facts.push({
        ...textMessage({ type: 'active_tensions', items: [], note: '当前已无活跃共享张力。' }),
        view_revision: authorizedView,
      });
    }
  }
  if (!isEggBot && hadNonEmptyFactInRun(sameRun, 'workbench_live', 'warm_sessions')) {
    const existingLive = presentFactTypes.get('workbench_live');
    if (!existingLive) {
      facts.push({
        ...textMessage({ type: 'workbench_live', warm_sessions: [] }),
        view_revision: authorizedView,
      });
    } else if (!Array.isArray(existingLive.parsed.warm_sessions)) {
      const idx = facts.indexOf(existingLive.msg);
      if (idx >= 0) {
        facts[idx] = {
          ...textMessage({ ...existingLive.parsed, warm_sessions: [] }),
          view_revision: authorizedView,
        };
      }
    }
  }
}

export function appendAttentionFacts({ platform, job, authorizedView, sameRun, isRoomConversation, isEggBot, conversation, binding, facts, roomId }) {
  let activeTensionsRead = false;
  let activeTensionsEmpty = false;
  const briefMandateIds = new Set();
  const briefRoomIds = new Set();
  if (isRoomConversation && platform.field) {
    appendGlanceBriefs({ platform, job, authorizedView, conversation, facts, briefMandateIds, briefRoomIds });
    const visibleTensions = platform.field.listTensions({
      actor: { kind: 'bot', id: conversation.bot_id },
      platform,
      ...(roomId ? { room_id: roomId } : {}),
    }).filter(t => !isSurfaceLifecycleTension(t) && !isDreamTension(t)).map(t => ({
      id: t.id,
      revision: t.revision,
      domain: t.domain,
      subject: t.subject,
      summary: t.summary,
      status: t.status,
      delivery_owner: t.delivery_owner,
      ...(t.deliverable ? { deliverable: t.deliverable } : {}),
      ...(t.contributions?.length ? { contributions: t.contributions.map(c => ({ step_key: c.step_key, owner_bot_id: c.owner_bot_id, status: c.status })) } : {}),
      energy: t.effective_energy,
    }));
    const tensionSig = JSON.stringify(visibleTensions.map(t => [t.id, t.revision, t.status]));
    activeTensionsRead = true;
    activeTensionsEmpty = visibleTensions.length === 0;
    if (visibleTensions.length === 0) {
      job.lastActiveTensionsSig = null;
    } else {
      const hasTensionsInRun = sameRun.some(m => m?.runtime_fact && (m.content?.[0]?.text?.startsWith('{"type":"active_tensions"') || m.content?.[0]?.text?.startsWith('{"type":"active_tensions_delta"')));
      if (!hasTensionsInRun || tensionSig !== (job.lastActiveTensionsSig ?? null)) {
        job.lastActiveTensionsSig = tensionSig;
        facts.push({
          ...textMessage({
            type: 'active_tensions',
            usage: '共享张力场活跃事项：若你要对最终交付物负责到底请用 summon_manage_field(action:"claim_delivery")；若只承担其中子步骤（如搜集资料/原帖）请用 claim_step + contribute_step，绝不抢占 delivery_owner，也不可越权 resolve。',
            items: visibleTensions,
          }),
          view_revision: authorizedView,
        });
      }
    }
    appendMandates({ platform, job, authorizedView, sameRun, facts, roomId, briefMandateIds, briefRoomIds });
    const roomRec = roomId ? platform.store.get('rooms', roomId) : null;
    const roomPresentation = roomRec?.room_presentation || (roomRec?.id === 'summon-hub' ? 'companion' : 'work');
    const recentPulse = platform.field.readRecentPulse();
    if (recentPulse.length && (!roomRec || roomPresentation === 'companion' || conversation.space?.kind === 'bot')) {
      const pulseSig = JSON.stringify(recentPulse.map(p => [p.tag, p.at]));
      if (pulseSig !== (job.lastRecentPulseSig ?? null)) {
        job.lastRecentPulseSig = pulseSig;
        facts.push({
          ...textMessage({
            type: 'recent_pulse',
            note: '近 24 小时已脱敏跨群状态信号，仅用于把握沟通分寸与打扰节奏。',
            items: recentPulse.map(({ tag, summary, at }) => ({ tag, summary, at })),
          }),
          view_revision: authorizedView,
        });
      }
    }
    appendRoomSummary({ platform, job, authorizedView, conversation, facts, roomId });
    appendSpecialists({ platform, job, authorizedView, sameRun, isEggBot, binding, facts, roomId, roomRec });
    appendTemporaryFocus({ platform, job, authorizedView, sameRun, conversation, facts, roomId });
    appendCognition({ platform, job, authorizedView, sameRun, conversation, facts, roomId, roomRec });
  }
  return { activeTensionsRead, activeTensionsEmpty };
}
