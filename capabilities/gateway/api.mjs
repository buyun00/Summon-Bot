import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { defaultPaperAvatar } from '../shared/avatar-style.mjs';
import { avatarOf } from '../shared/validation.mjs';
import { botRecords } from '../bot-management/service.mjs';
import { listBotFolderFiles, listBotMemoryItems, readBotFolderFile, writeBotFolderFile } from '../bot-management/folders.mjs';
import { readHostExperience, readHostProfile, readRoomMemory, writeHostExperience, writeHostProfile, writeRoomMemory } from '../memory/store.mjs';
import { roleCatalog, botMaintenanceRoomId, summonHubRoomId } from '../bot-management/roles.mjs';
import { assertRevision, protocolVersion, reject, user } from '../platform/contract.mjs';
import { readUserProfile, writeUserProfile } from '../platform/user-profile.mjs';
import { userExecutionPage } from '../platform/execution-pages.mjs';

const routeRef = (kind, id) => ({ kind, id: decodeURIComponent(id) });
const preservedModelSettings = '/api/model-settings';

function idempotency(header, bodyId) {
  if (header !== undefined && bodyId !== undefined && header !== bodyId) reject('client_id_conflict', 'Client request IDs do not match', 409);
  const id = header ?? bodyId;
  if (id !== undefined && (typeof id !== 'string' || !id.trim() || id.length > 160 || /[\p{Cc}]/u.test(id))) {
    reject('invalid_client_id', 'Invalid client request ID');
  }
  return id;
}

function scopeOf(params) {
  if (params.has('room')) return { kind: 'room', id: params.get('room') };
  if (params.has('bot')) return { kind: 'bot', id: params.get('bot') };
  if (params.has('space_kind') && params.has('space_id')) return { kind: params.get('space_kind'), id: params.get('space_id') };
  return undefined;
}

function callResponse(result, callId) {
  return callId ? { ...result, call_id: callId } : result;
}

export function createApi({ platform, room, attachments, models, exec, secrets, push, sync, historyEpoch, emit, getUsage }) {
  return async function route(method, path, params, body, clientHeader) {
    const userContext = { actor: user };
    const list = (kind, params) => platform.find({ kind, scope: scopeOf(params), query: params.get('query') || undefined,
      cursor: params.get('cursor') || undefined }, userContext);
    const read = (ref, params) => {
      const limit = params.has('limit') ? Number(params.get('limit')) : undefined;
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)) reject('invalid_page', 'Invalid page size');
      const revision = params.has('revision') ? Number(params.get('revision')) : undefined;
      if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)) reject('invalid_revision', 'Invalid revision number');
      return platform.read({ ref, cursor: params.get('cursor') || undefined, limit,
        ...(revision !== undefined && { revision }),
        ...(ref.kind === 'workspace' && params.has('path') && { path: params.get('path') }),
        ...(ref.kind === 'workspace' && params.has('directory') && { directory: params.get('directory') }) }, userContext);
    };
    const mutation = async (name, body, clientId) => {
      const { result, call_id } = await platform.executeTool(name, body, { ...userContext, clientId });
      return callResponse(result, call_id);
    };
    const snapshot = (key, value, params) => params.get('sync') === '1'
      ? { ...sync.respond(key, value, params.get('since'), { taskDeltas: params.get('taskDeltas') === '1' }), historyEpoch } : value;

    function saveAvatar(id, avatar, revision) {
      return platform.store.transaction(() => {
        const current = platform.getBot(id);
        if (!platform.visibleBot(current, userContext)) reject('bot_not_found', 'Bot not found', 404);
        if (revision !== undefined) assertRevision(current.revision, revision);
        const bot = platform.store.save(botRecords, { id, avatar: avatarOf(avatar, current.avatar || defaultPaperAvatar(id)), revision: current.revision + 1 });
        emit('bot');
        return platform.manager.view(bot, user);
      });
    }

    let match;
    const { clientId: bodyClientId, ...args } = body;
    const clientId = idempotency(clientHeader, bodyClientId);
    if (method === 'GET' && path === '/api/health') return { ok: true, service: 'summon-platform' };
    if (method === 'GET' && path === '/api/internal/webhooks-sync') return platform.webhooks.exportSyncList();
    if (method === 'POST' && (match = path.match(/^\/api\/platform\/([a-z_]+)$/))) {
      if (Object.keys(args).some(key => key !== 'arguments')) reject('invalid_arguments', 'The platform request contains unsupported fields');
      return platform.executeTool(match[1], args.arguments ?? {}, { ...userContext, clientId });
    }
    if (method === 'GET' && path === '/api/state') {
      const catalog = models.catalog();
      const visible = platform.listBots().filter(bot => platform.visibleBot(bot, userContext));
      const activeSessions = platform.activeSessionRecords();
      const liveConvIds = platform.executions?.liveConversationIds?.() || new Set();
      const enrichBot = bot => {
        const view = platform.manager.view(bot, user, { catalog, includeFolderFiles: false });
        const activity = platform.runtime?.botActivityState?.(bot, activeSessions) || (bot.enabled === false ? 'paused' : 'idle');
        return { ...view, activity };
      };
      const emptyWorkState = () => ({ stop_epoch: 0, open_prompts: [], live_executions: [], active_wakeups: [], summary: { visible: false, tone: 'idle', live: false, title: '', progress: '', detail: '', started_at: null, silent_ms: 0, rail_pct: null } });
      const slimTaskSummary = task => ({
        id: task.id,
        room_id: task.room_id,
        title: task.title,
        status: task.status,
        goal_revision: task.goal_revision || 1,
        revision: task.revision ?? 0,
        steps: [],
        ...(task.waiting_reason ? { waiting_reason: task.waiting_reason } : {}),
        ...(task.runtime_status ? { runtime_status: task.runtime_status } : {}),
        ...(task.gate ? { gate: task.gate } : {}),
        ...(task.progress ? { progress: task.progress } : {}),
        updated_at: task.updated_at,
      });
      const enrichRoom = roomItem => {
        if (roomItem.archived_at) {
          return { ...roomItem, activities: [], tasks: [], work_state: emptyWorkState() };
        }
        const activities = platform.runtime?.roomActivities?.(roomItem.id, activeSessions) || [];
        const { tasks: fullTasks, ...work_state } = platform.tasks.buildWorkState(roomItem.id, userContext, { activeSessions, liveConvIds, activities });
        const tasks = Array.isArray(fullTasks)
          ? fullTasks.filter(t => t && ['active', 'waiting'].includes(t.status)).map(slimTaskSummary)
          : [];
        return { ...roomItem, activities, tasks, work_state };
      };
      const allRooms = room.rooms(user.id).map(enrichRoom);
      const engines = platform.engines.list();
      const modelSettings = models.summary(catalog, engines.filter(item => item.available));
      const rawOpenIdeas = platform.field?.listIdeas() || [];
      const roomNameById = new Map(allRooms.map(item => [item.id, item.name]));
      const botNameById = new Map(visible.map(bot => [bot.id, bot.name]));
      const openIdeas = rawOpenIdeas.map(idea => ({
        ...idea,
        ...(idea.room_id && roomNameById.has(idea.room_id) ? { source_room_name: roomNameById.get(idea.room_id) } : {}),
        ...(idea.source_bot_id && botNameById.has(idea.source_bot_id) ? { source_bot_name: botNameById.get(idea.source_bot_id) } : {}),
      }));
      const state = {
        bots: visible.filter(bot => !bot.archivedAt).map(enrichBot),
        archivedBots: visible.filter(bot => Boolean(bot.archivedAt)).map(enrichBot),
        engines: engines.map(item => ({
          ...item,
          stamina: models.engineStaminaSummary?.(item, catalog, modelSettings?.tanks) || null,
        })),
        roles: roleCatalog,
        rooms: allRooms.filter(item => !item.archived_at),
        archivedRooms: allRooms.filter(item => Boolean(item.archived_at)),
        modelSettings,
        onboarding: platform.onboardingState(catalog),
        userProfile: readUserProfile(platform.dataRoot),
        hostExperience: readHostExperience(platform.dataRoot),
        uiPreferences: platform.readUiPreferences(),
        proactiveSettings: platform.nerves?.readProactiveSettings?.() || null,
        openIdeas,
        mandates: platform.cognitionStore?.listMandates?.() || [],
        fieldSummary: {
          active_tensions: platform.field?.listTensions({ actor: user, platform }).length || 0,
          open_ideas: openIdeas.length,
          active_mandates: (platform.cognitionStore?.listMandates?.({ status: 'active' }) || []).length,
        },
        historyEpoch, protocolVersion,
      };
      return snapshot('state', state, params);
    }
    if (path === '/api/ui-preferences') {
      if (method === 'GET') return platform.readUiPreferences();
      if (method === 'PUT' || method === 'PATCH') return platform.writeUiPreferences(args);
    }
    if (path === '/api/proactive-settings') {
      if (method === 'GET') return platform.nerves.readProactiveSettings();
      if (method === 'PUT' || method === 'PATCH') return platform.nerves.writeProactiveSettings(args);
    }
    if (path === '/api/presence/transition' && method === 'POST') {
      return platform.nerves.recordPresenceTransition(args);
    }
    if (path === '/api/delivery/visibility' && method === 'POST') {
      return platform.cognitionStore.recordClientVisibilitySnapshot({
        user_id: user.id,
        device_id: args.device_id || 'web-default',
        room_id: args.room_id || null,
        last_read_seq: args.last_read_seq != null ? Number(args.last_read_seq) : null,
        visible_results: Array.isArray(args.visible_results) ? args.visible_results : [],
      });
    }
    if (path === '/api/mandates') {
      if (method === 'GET') return { items: platform.cognitionStore.listMandates({ status: params.get('status') || null, room_id: params.get('room') || null }) };
      if (method === 'POST') return platform.cognitionStore.createMandateDraft(args, user);
    }
    if ((match = path.match(/^\/api\/mandates\/([^/]+)\/(confirm|pause|resume|revoke)$/)) && method === 'POST') {
      const mandateId = decodeURIComponent(match[1]);
      const action = match[2];
      if (action === 'confirm') return platform.cognitionStore.confirmMandate(mandateId, { version: args.version, actor: user, source_message_id: args.source_message_id || null });
      if (action === 'pause') return platform.attentionScheduler.revokeMandateAndStopExperiments(mandateId, { actor: user, reason: args.reason || 'paused_by_user', pauseOnly: true });
      if (action === 'resume') return platform.cognitionStore.resumeMandate(mandateId, { version: args.version, actor: user });
      if (action === 'revoke') return platform.attentionScheduler.revokeMandateAndStopExperiments(mandateId, { actor: user, reason: args.reason || 'revoked_by_user', pauseOnly: false });
    }
    if (path === '/api/cognition/overview' && method === 'GET') {
      const roomFilter = params.get('room') || null;
      return {
        claims: platform.cognitionStore.listClaims({ room_id: roomFilter }).slice(0, 80),
        work_cases: platform.cognitionStore.listWorkCases({ room_id: roomFilter, limit: 40 }),
        open_questions: platform.cognitionStore.listOpenQuestions({ room_id: roomFilter }).slice(0, 40),
        decisions: platform.cognitionStore.listDecisions({ room_id: roomFilter, limit: 40 }),
        mandates: platform.cognitionStore.listMandates({ room_id: roomFilter }),
        undisplayed_results: platform.cognitionStore.listUndisplayedResults({ user_id: user.id, room_id: roomFilter }),
      };
    }
    if ((match = path.match(/^\/api\/cognition\/decisions\/([^/]+)\/outcome$/)) && method === 'POST') {
      return platform.cognitionStore.recordDecisionOutcome(decodeURIComponent(match[1]), args);
    }
    if (path === '/api/field/overview' && method === 'GET') {
      const roomFilter = params.get('room') || null;
      const includeClosed = params.get('include_closed') === '1';
      const mandates = platform.cognitionStore.listMandates({ room_id: roomFilter });
      const decisions = platform.cognitionStore.listDecisions({ room_id: roomFilter, limit: 100 });
      return {
        tensions: platform.field.listTensions({ actor: user, platform, room_id: roomFilter, includeClosed }),
        ideas: platform.field.listIdeas({ room_id: roomFilter, includeClosed }),
        mandates,
        cognition_summary: {
          work_cases: platform.cognitionStore.listWorkCases({ room_id: roomFilter, limit: 200 }).length,
          open_questions: platform.cognitionStore.listOpenQuestions({ room_id: roomFilter }).length,
          shadow_decisions: decisions.filter(d => d.shadow === true).length,
          active_mandates: mandates.filter(m => m.status === 'active').length,
        },
        recent_pulse: platform.field.readRecentPulse(),
        wake_stats: platform.deliveries.autonomousWakeStats(),
        proactive_settings: platform.nerves.readProactiveSettings(),
        active_devices: platform.nerves.activeDeviceSummary(),
      };
    }
    if ((match = path.match(/^\/api\/field\/tensions\/([^/]+)\/dismiss$/)) && method === 'POST') {
      const id = decodeURIComponent(match[1]);
      return platform.field.dismissTension(id, args.revision, user, args.reason || '用户已取消关注');
    }
    const runIdeaAction = async (ideaId, rawAction, { dispatch = true, snoozeHours = undefined } = {}) => {
      const cleanAction = String(rawAction || '').trim().toLowerCase();
      if (cleanAction === 'adopt' || cleanAction === 'adopted') {
        const current = platform.field.getIdea(ideaId);
        if (!current) reject('idea_not_found', `Idea not found: ${ideaId}`, 404);
        if (current.status === 'adopted') {
          platform.syncIdeaCard?.(current);
          return { ...current, kind: 'idea', dispatched_room_id: current.dispatched_room_id || null, already_adopted: true };
        }
        let dispatchedRoomId = null;
        let dispatchedRoomName = null;
        let dispatchedMessageId = null;
        if (dispatch !== false) {
          const allRooms = room.rooms(user.id);
          const preferred = current.room_id ? allRooms.find(r => r.id === current.room_id && !r.archived_at) : null;
          const fallback = allRooms.find(r => r.id === summonHubRoomId && !r.archived_at)
            || allRooms.find(r => r.id === botMaintenanceRoomId && !r.archived_at)
            || allRooms.find(r => !r.archived_at);
          const target = preferred || fallback;
          if (!target) reject('room_unavailable', '未找到可用的活跃群聊来下发此建议', 409);
          const members = Array.isArray(target.members) ? target.members : [];
          const mentions = current.source_bot_id && members.includes(current.source_bot_id)
            ? [{ kind: 'bot', id: current.source_bot_id }]
            : [];
          const actionText = current.suggested_action
            ? `采纳后台建议「${current.title}」：${current.suggested_action}`
            : `采纳后台建议「${current.title}」：${current.summary}`;
          const sent = await mutation('send', {
            to: { kind: 'room', id: target.id },
            text: actionText,
            ...(mentions.length ? { mentions } : {}),
          }, clientId);
          dispatchedRoomId = target.id;
          dispatchedRoomName = target.name || null;
          dispatchedMessageId = sent?.message?.id || sent?.id || null;
        }
        const saved = platform.field.actOnIdea(ideaId, 'adopt', { dispatchedRoomId, dispatchedMessageId });
        // Close the learning loop using exact decision_id / tension_id & CognitionStore.recordDecisionOutcome schema!
        try {
          const targetDecisionId = saved?.decision_id || (() => {
            if (!saved?.tension_id) return null;
            const list = platform.cognitionStore?.listDecisions?.({ room_id: saved?.room_id || null, limit: 40 }) || [];
            return list.find(d => d.tension_id === saved.tension_id && d.prediction)?.id || null;
          })();
          if (targetDecisionId) {
            platform.cognitionStore.recordDecisionOutcome(targetDecisionId, {
              verdict: 'hit',
              aspect: 'topic',
              source_kind: dispatchedMessageId ? 'user_message' : 'user_action',
              source_id: dispatchedMessageId || `idea_adopt:${ideaId}`,
              summary: `用户采纳了建议「${saved?.title || ideaId}」`,
            });
          }
        } catch {}
        return { ...saved, dispatched_room_id: dispatchedRoomId, dispatched_room_name: dispatchedRoomName };
      }
      const saved = platform.field.actOnIdea(ideaId, rawAction, { snoozeHours });
      if (cleanAction === 'dismiss' || cleanAction === 'dismissed' || cleanAction === 'snooze') {
        try {
          const targetDecisionId = saved?.decision_id || (() => {
            if (!saved?.tension_id) return null;
            const list = platform.cognitionStore?.listDecisions?.({ room_id: saved?.room_id || null, limit: 40 }) || [];
            return list.find(d => d.tension_id === saved.tension_id && d.prediction)?.id || null;
          })();
          if (targetDecisionId) {
            const isSnooze = cleanAction === 'snooze';
            platform.cognitionStore.recordDecisionOutcome(targetDecisionId, {
              verdict: isSnooze ? 'partial' : 'miss',
              aspect: isSnooze ? 'timing' : 'topic',
              source_kind: 'user_action',
              source_id: `idea_${cleanAction}:${ideaId}`,
              summary: isSnooze
                ? `用户延后了建议「${saved?.title || ideaId}」（时机欠佳）`
                : `用户忽略/拒绝了建议「${saved?.title || ideaId}」`,
            });
          }
        } catch {}
      }
      return { ...saved, dispatched_room_id: null, dispatched_room_name: null };
    };
    if ((match = path.match(/^\/api\/field\/ideas\/([^/]+)\/action$/)) && method === 'POST') {
      const id = decodeURIComponent(match[1]);
      return await runIdeaAction(id, args.action, { dispatch: args.dispatch !== false, snoozeHours: args.snooze_hours });
    }
    if ((match = path.match(/^\/api\/messages\/([^/]+)\/card-action$/)) && method === 'POST') {
      const messageId = decodeURIComponent(match[1]);
      const msg = room.getMessage(messageId);
      if (!msg || !msg.card) reject('card_not_found', '未找到对应卡片消息', 404);
      const card = msg.card;
      const cleanAction = String(args.action || '').trim().toLowerCase();
      const nowIso = new Date().toISOString();
      if (cleanAction === 'ack') {
        const updated = room.updateMessageCard(messageId, {
          status: 'acked',
          status_label: '知道了',
          acted_at: nowIso,
        });
        if (card.delivery_meta?.result_id) {
          platform.cognitionStore?.markResultConfirmed?.({
            user_id: user.id,
            result_id: card.delivery_meta.result_id,
            result_revision: card.delivery_meta.result_revision || 1,
          });
        }
        return { ok: true, message: updated };
      }
      if (card.kind === 'mandate' && card.mandate_id && ['confirm_mandate', 'pause_mandate', 'revoke_mandate'].includes(cleanAction)) {
        if (cleanAction === 'confirm_mandate') {
          const mandate = platform.cognitionStore.confirmMandate(card.mandate_id, {
            version: args.version ?? card.mandate_version ?? null,
            actor: user,
            source_message_id: messageId,
          });
          const updated = room.updateMessageCard(messageId, {
            status: 'confirmed',
            status_label: '已授权生效',
            mandate_version: mandate.version,
            acted_at: nowIso,
          });
          return { ok: true, mandate, message: updated };
        }
        const pauseOnly = cleanAction === 'pause_mandate';
        const res = await platform.attentionScheduler.revokeMandateAndStopExperiments(card.mandate_id, {
          actor: user,
          reason: pauseOnly ? 'paused_from_card' : 'revoked_from_card',
          pauseOnly,
        });
        const updated = room.updateMessageCard(messageId, {
          status: pauseOnly ? 'paused' : 'revoked',
          status_label: pauseOnly ? '已暂停' : '已撤销',
          mandate_version: res.mandate.version,
          acted_at: nowIso,
        });
        return { ok: true, ...res, message: updated };
      }
      if (cleanAction === 'snooze_reminder') {
        const minutes = Math.max(5, Math.min(24 * 60, Number(args.minutes) || 60));
        const dueIso = new Date(Date.now() + minutes * 60_000).toISOString();
        const hubRoom = platform.store.get('rooms', summonHubRoomId) || room.ensureSummonHubRoom();
        const leadBotId = hubRoom?.lead_bot_id || platform.manager.ensureSummonLead().id;
        const noteText = String(card.summary || msg.content || '提醒事项').trim().slice(0, 360);
        const wakeup = await mutation('set_wakeup', {
          subscription: 'new',
          bot: { kind: 'bot', id: leadBotId },
          event_or_time: {
            kind: 'time',
            at: dueIso,
            scope: { kind: 'room', id: summonHubRoomId },
            note: `顺延提醒：${noteText}`,
          },
        }, clientId);
        const label = minutes === 60 ? '已顺延 1 小时' : `已顺延 ${minutes} 分钟`;
        const updated = room.updateMessageCard(messageId, {
          status: 'snoozed',
          status_label: label,
          acted_at: nowIso,
        });
        return { ok: true, message: updated, wakeup };
      }
      if (cleanAction === 'less_like_this') {
        const sourceLabel = card.source_room_name || card.title || card.source_bot_name || '该来源';
        const customRule = typeof args.rule === 'string' && args.rule.trim()
          ? args.rule.trim().slice(0, 160)
          : `尽量减少「${sourceLabel}」常规动态上浮到 Summon 主群，仅保留真正需要处理或异常告警的消息`;
        const prefRes = platform.addSurfacePreference(customRule);
        const updated = room.updateMessageCard(messageId, {
          status: 'dismissed',
          status_label: '已记住少推这类',
          acted_at: nowIso,
        });
        emit('host_profile');
        return { ok: true, message: updated, preferences: prefRes.items, rule: customRule };
      }
      if (['adopt', 'adopted', 'snooze', 'snoozed', 'dismiss', 'dismissed'].includes(cleanAction)) {
        if (card.idea_id) {
          const ideaRes = await runIdeaAction(card.idea_id, cleanAction, {
            dispatch: args.dispatch !== false,
            snoozeHours: args.snooze_hours,
          });
          return { ok: true, idea: ideaRes, message: room.getMessage(messageId), dispatched_room_id: ideaRes.dispatched_room_id || null };
        }
        const statusMap = { adopt: 'adopted', adopted: 'adopted', snooze: 'snoozed', snoozed: 'snoozed', dismiss: 'dismissed', dismissed: 'dismissed' };
        const labelMap = { adopted: '已采纳', snoozed: '已延后 24 小时', dismissed: '已忽略' };
        const nextStatus = statusMap[cleanAction];
        const updated = room.updateMessageCard(messageId, {
          status: nextStatus,
          status_label: labelMap[nextStatus],
          acted_at: nowIso,
        });
        return { ok: true, message: updated };
      }
      reject('invalid_card_action', `不支持的卡片动作: ${cleanAction}`);
    }
    if (method === 'GET' && path === '/api/summon/detail') {
      const nowMs = Date.now();
      const allRooms = new Map(platform.store.list('rooms').map(r => [r.id, r]));
      const allBots = new Map(platform.store.list(botRecords).map(b => [b.id, b]));
      const upcomingReminders = platform.store.list('platform-wakeups')
        .filter(w => w && w.enabled && !w.archived && w.rule?.kind === 'time')
        .map(w => {
          const dueIso = w.next_due || w.rule?.at || null;
          const dueMs = dueIso ? Date.parse(dueIso) : NaN;
          const scopeRoomId = w.rule?.scope?.kind === 'room' ? w.rule.scope.id : null;
          return {
            id: w.id,
            revision: w.revision,
            bot_id: w.bot_id,
            bot_name: allBots.get(w.bot_id)?.name || w.bot_id,
            at: dueIso,
            due_ms: Number.isFinite(dueMs) ? dueMs : Number.MAX_SAFE_INTEGER,
            interval_ms: w.rule?.interval_ms || null,
            note: w.rule?.note || '',
            room_id: scopeRoomId,
            room_name: scopeRoomId ? (allRooms.get(scopeRoomId)?.name || scopeRoomId) : null,
            overdue: Number.isFinite(dueMs) && dueMs < nowMs,
          };
        })
        .sort((a, b) => a.due_ms - b.due_ms)
        .map(({ due_ms, ...rest }) => rest);
      return {
        room_id: summonHubRoomId,
        upcoming_reminders: upcomingReminders,
        surface_preferences: platform.readSurfacePreferences(),
        proactive_settings: platform.nerves.readProactiveSettings(),
      };
    }
    if ((method === 'DELETE' && path === '/api/summon/preferences')
        || (method === 'POST' && path === '/api/summon/preferences/remove')) {
      const rule = typeof args.rule === 'string' ? args.rule : params.get('rule');
      const res = platform.removeSurfacePreference(rule);
      if (res.removed) emit('host_profile');
      return { ok: true, ...res };
    }
    if (method === 'GET' && path === '/api/user-profile') {
      return readUserProfile(platform.dataRoot);
    }
    if (method === 'PUT' && path === '/api/user-profile') {
      if (typeof args.displayName !== 'string') {
        reject('invalid_display_name', '名字需要 1–24 个字', 400);
      }
      const displayName = args.displayName.trim();
      if (displayName.length < 1 || displayName.length > 24) {
        reject('invalid_display_name', '名字需要 1–24 个字', 400);
      }
      const saved = writeUserProfile(platform.dataRoot, { displayName });
      emit('user_profile');
      return saved;
    }
    if (method === 'PUT' && path === '/api/user-profile/avatar') {
      const m = typeof args.dataUrl === 'string'
        ? args.dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/i)
        : null;
      if (!m) {
        reject('invalid_avatar', '头像格式无效，请上传 JPG、PNG 或 WebP 图片', 400);
      }
      const mime = m[1].toLowerCase();
      const buf = Buffer.from(m[2], 'base64');
      if (!buf.length || buf.length > 1024 * 1024) {
        reject('avatar_too_large', '头像不能超过 1 MB，请换一张图片', 413);
      }
      const validMagic =
        (mime === 'image/jpeg' && buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) ||
        (mime === 'image/png' && buf.length >= 4 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) ||
        (mime === 'image/webp' && buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP');
      if (!validMagic) {
        reject('invalid_avatar', '头像图片内容无效，请换一张图片', 400);
      }
      const avatarFile = join(resolve(platform.dataRoot), 'config', 'user-avatar.jpg');
      mkdirSync(dirname(avatarFile), { recursive: true });
      const tmp = `${avatarFile}.${process.pid}.tmp`;
      writeFileSync(tmp, buf);
      try {
        renameSync(tmp, avatarFile);
      } catch {
        try {
          rmSync(avatarFile, { force: true });
          renameSync(tmp, avatarFile);
        } catch (error) {
          try { rmSync(tmp, { force: true }); } catch {}
          throw error;
        }
      }
      const current = readUserProfile(platform.dataRoot);
      const saved = writeUserProfile(platform.dataRoot, { avatarVersion: current.avatarVersion + 1, avatarMime: mime });
      emit('user_profile');
      return saved;
    }
    if (method === 'DELETE' && path === '/api/user-profile/avatar') {
      const avatarFile = join(resolve(platform.dataRoot), 'config', 'user-avatar.jpg');
      try {
        rmSync(avatarFile, { force: true });
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
      const current = readUserProfile(platform.dataRoot);
      const saved = writeUserProfile(platform.dataRoot, { avatarVersion: current.avatarVersion + 1, avatarMime: null });
      emit('user_profile');
      return saved;
    }
    if (['GET', 'HEAD'].includes(method) && path === '/api/user-profile/avatar') {
      const avatarFile = join(resolve(platform.dataRoot), 'config', 'user-avatar.jpg');
      let buf;
      try {
        buf = readFileSync(avatarFile);
      } catch (error) {
        if (error?.code === 'ENOENT') reject('avatar_not_found', '尚未设置头像', 404);
        throw error;
      }
      const current = readUserProfile(platform.dataRoot);
      const mime = current.avatarMime || (buf[0] === 0x89 && buf[1] === 0x50 ? 'image/png' : buf.subarray(0, 4).toString('ascii') === 'RIFF' ? 'image/webp' : 'image/jpeg');
      return {
        bytes: buf,
        headers: {
          'Content-Type': mime,
          'Cache-Control': 'private, max-age=31536000, immutable',
          'Content-Length': String(buf.length),
        },
      };
    }
    if (method === 'GET' && path === '/api/usage') return getUsage(params, userContext);
    if (path === '/api/push/status' && method === 'GET') return push.status();
    if (path === '/api/push/devices') {
      if (method === 'POST') return push.register(args);
      if (method === 'DELETE') return push.remove(args);
    }
    if (path === '/api/bots') {
      if (method === 'GET') return list('bot', params);
      if (method === 'POST') {
        const { avatar, ...bot } = args;
        const style = avatar ? avatarOf(avatar) : undefined;
        const result = await mutation('create_bot', bot, clientId);
        if (!style || result.reused) return result;
        const stored = platform.getBot(result.id);
        return stored.revision === result.revision ? { ...saveAvatar(result.id, style, result.revision), call_id: result.call_id } :
          { ...platform.manager.view(stored, user), call_id: result.call_id };
      }
    }
    if (path === '/api/rooms') {
      if (method === 'GET') return list('room', params);
      if (method === 'POST') return mutation('create_room', args, clientId);
    }
    if (path === '/api/engines') {
      if (method === 'GET') {
        const catalog = models.catalog();
        return {
          items: platform.engines.list({ fresh: true }).map(item => ({
            ...item,
            stamina: models.engineStaminaSummary?.(item, catalog) || null,
          })),
          discovered: platform.capabilityProfile?.discoveredTools?.() || [],
          known_tools: platform.capabilityProfile?.knownHostTools?.() || {},
        };
      }
      if (method === 'POST') {
        const saved = platform.engines.saveAcpEngine(args);
        emit('engine');
        emit('models.changed');
        platform.nerves?.onEngineChanged?.(saved.id, { reason: 'acp_saved', enabled: Boolean(saved.enabled) });
        if (saved?.available) models.ensureEngineRouting(saved.id);
        return { ...saved, stamina: models.engineStaminaSummary?.(saved) || null };
      }
    }
    if (path === '/api/capabilities' && method === 'GET') {
      return {
        dir: platform.capabilities.dir(),
        items: platform.capabilities.list({ lookupBot: id => platform.store.get(botRecords, id) }),
      };
    }
    if ((match = path.match(/^\/api\/capabilities\/([^/]+)$/)) && method === 'GET') {
      const id = decodeURIComponent(match[1]);
      return platform.capabilities.get(id, { lookupBot: id => platform.store.get(botRecords, id) });
    }
    if (path === '/api/knowledge' && method === 'GET') {
      return { dir: platform.knowledge.dir(), items: platform.knowledge.list() };
    }
    if (path === '/api/knowledge/file' && method === 'GET') {
      return platform.knowledge.read(params.get('path') || '');
    }
    if ((match = path.match(/^\/api\/engines\/([^/]+)\/file$/))) {
      const id = decodeURIComponent(match[1]);
      if (method === 'GET') {
        return { engine_id: id, ...platform.engines.readFile(id, params.get('path') || '') };
      }
      if (method === 'PUT' || method === 'POST') {
        const written = platform.engines.writeFile(id, args.path, args.content);
        emit('engine');
        return { engine_id: id, ...written };
      }
    }
    if ((match = path.match(/^\/api\/engines\/([^/]+)\/models$/)) && method === 'GET') {
      const id = decodeURIComponent(match[1]);
      return platform.engines.discoverModels(id, { fresh: params.get('fresh') === '1' });
    }
    if ((match = path.match(/^\/api\/engines\/([^/]+)\/check$/)) && method === 'POST') {
      const id = decodeURIComponent(match[1]);
      return platform.checkWorkEngine(id, { roomId: args.room_id || args.roomId || null, wake: args.wake !== false });
    }
    if ((match = path.match(/^\/api\/engines\/([^/]+)$/))) {
      const id = decodeURIComponent(match[1]);
      if (method === 'GET') {
        const item = platform.engines.get(id, { fresh: true });
        return { ...item, stamina: models.engineStaminaSummary?.(item) || null };
      }
      if (method === 'PATCH') {
        let updated = platform.engines.get(id, { fresh: true });
        const wasEnabled = Boolean(updated.enabled);
        if (Object.hasOwn(args, 'enabled')) {
          updated = platform.engines.setEnabled(id, args.enabled === undefined ? null : args.enabled);
        }
        emit('engine');
        emit('models.changed');
        if (Object.hasOwn(args, 'enabled') && Boolean(updated.enabled) !== wasEnabled) {
          platform.nerves?.onEngineChanged?.(id, { reason: updated.enabled ? 'enabled' : 'disabled', enabled: Boolean(updated.enabled) });
        }
        if (updated?.available) models.ensureEngineRouting(id);
        return { ...updated, stamina: models.engineStaminaSummary?.(updated) || null };
      }
      if (method === 'DELETE') {
        const result = platform.engines.removeEngine(id);
        emit('engine');
        emit('models.changed');
        return result;
      }
    }
    if ((match = path.match(/^\/api\/bots\/([^/]+)\/files$/)) && method === 'GET') {
      const id = decodeURIComponent(match[1]);
      if (!platform.visibleBot(platform.getBot(id), userContext)) reject('bot_not_found', 'Bot not found', 404);
      return { bot_id: id, items: listBotFolderFiles(platform.dataRoot, id) };
    }
    if ((match = path.match(/^\/api\/bots\/([^/]+)\/file$/))) {
      const id = decodeURIComponent(match[1]);
      const bot = platform.getBot(id);
      if (!platform.visibleBot(bot, userContext)) reject('bot_not_found', 'Bot not found', 404);
      if (method === 'GET') {
        return { bot_id: id, ...readBotFolderFile(platform.dataRoot, id, params.get('path') || '') };
      }
      if (method === 'PUT' || method === 'POST') {
        const written = writeBotFolderFile(platform.dataRoot, id, args.path, args.content);
        if (written.path === 'instructions.md') {
          platform.store.save(botRecords, { id, instructions: args.content, revision: bot.revision + 1 });
        } else if (written.path === 'bot.json') {
          try {
            const parsed = JSON.parse(args.content);
            const patch = { id, revision: bot.revision + 1 };
            if (typeof parsed.name === 'string' && parsed.name.trim()) {
              patch.name = parsed.name.trim().slice(0, 100);
            }
            if (typeof parsed.public_duty === 'string') patch.public_duty = parsed.public_duty.trim().slice(0, 600);
            if (Array.isArray(parsed.env_slots)) patch.env_slots = parsed.env_slots;
            platform.store.save(botRecords, patch);
          } catch {}
        }
        if (written.path.startsWith('skills/') || written.path === 'instructions.md') {
          platform.rebuildKnowledgeIndex();
        }
        emit('bot');
        return { bot_id: id, ...written };
      }
    }
    if ((match = path.match(/^\/api\/bots\/([^/]+)\/(archive|restore)$/))) {
      const id = decodeURIComponent(match[1]);
      if (method === 'POST') {
        return match[2] === 'archive'
          ? platform.archiveBot(id, args.revision, user)
          : platform.restoreBot(id, args.revision, user);
      }
    }
    if ((match = path.match(/^\/api\/bots\/([^/]+)$/))) {
      const bot = routeRef('bot', match[1]);
      if (method === 'GET') {
        const detail = await read(bot, params);
        const folderFiles = Array.isArray(detail?.folder_files) ? detail.folder_files : listBotFolderFiles(platform.dataRoot, bot.id);
        const memory_items = listBotMemoryItems(platform.dataRoot, bot.id, folderFiles);
        return { ...detail, folder_files: folderFiles, memory_items };
      }
      if (method === 'PATCH') {
        const { avatar, ...changes } = args;
        if (!avatar) return mutation('configure_bot', { ...changes, bot }, clientId);
        if (Object.keys(changes).some(key => key !== 'revision')) reject('invalid_arguments', 'Avatar and Bot execution settings use separate edits');
        return saveAvatar(bot.id, avatar, changes.revision);
      }
      if (method === 'DELETE') {
        return platform.deleteBot(bot.id, args.revision, user);
      }
    }
    if ((match = path.match(/^\/api\/bots\/([^/]+)\/access$/))) {
      const id = decodeURIComponent(match[1]);
      if (!platform.visibleBot(platform.getBot(id), userContext)) reject('bot_not_found', 'Bot not found', 404);
      if (method === 'GET') {
        const current = platform.accessFor({ kind: 'bot', id });
        return { id, revision: current.revision ?? 0, model_ids: current.model_ids || [], workspace_ids: current.workspace_ids || [] };
      }
      if (method === 'PATCH') {
        const prior = platform.accessFor({ kind: 'bot', id });
        const access = platform.configureAccess(id, args, userContext);
        const model_ids = (prior.model_ids || []).filter(model => !access.model_ids?.includes(model));
        const workspace_ids = (prior.workspace_ids || []).filter(workspace => !access.workspace_ids?.includes(workspace));
        const addedModels = (access.model_ids || []).filter(model => !(prior.model_ids || []).includes(model));
        const addedWorkspaces = (access.workspace_ids || []).filter(workspace => !(prior.workspace_ids || []).includes(workspace));
        if (model_ids.length || workspace_ids.length) await platform.revokeSessions({ kind: 'bot', id, model_ids, workspace_ids });
        if (addedModels.length || addedWorkspaces.length) {
          platform.runtime.resumeRecoveredRuns({ kind: 'bot_access', bot_id: id, model_ids: addedModels, workspace_ids: addedWorkspaces });
        }
        emit('bot');
        return access;
      }
    }
    if ((match = path.match(/^\/api\/rooms\/([^/]+)\/(archive|restore)$/))) {
      const id = decodeURIComponent(match[1]);
      if (method === 'POST') {
        return match[2] === 'archive'
          ? platform.archiveRoom(id, args.revision, user)
          : platform.restoreRoom(id, args.revision, user);
      }
    }
    if ((match = path.match(/^\/api\/rooms\/([^/]+)\/memory$/))) {
      const id = decodeURIComponent(match[1]);
      const targetRoom = platform.store.get('rooms', id);
      if (!targetRoom) reject('room_not_found', '会话不存在', 404);
      if (method === 'GET') {
        const snap = readRoomMemory(platform.dataRoot, id);
        return {
          room_id: id,
          room_name: targetRoom.name || '',
          path: snap.rel_path,
          content: snap.content,
          updated_at: snap.updated_at,
          mtime_ms: snap.mtime_ms,
          size: snap.size,
          entry_count: snap.entry_count,
          entries: snap.entries,
        };
      }
      if (method === 'PUT' || method === 'POST') {
        const expectedMtimeMs = typeof args.expected_mtime_ms === 'number' && Number.isFinite(args.expected_mtime_ms)
          ? args.expected_mtime_ms : null;
        const saved = writeRoomMemory(platform.dataRoot, id, String(args.content ?? ''), { expectedMtimeMs });
        if (saved?.conflict) {
          reject('memory_conflict', '项目活规矩刚被后台或同伴更新，已阻止覆盖最新内容；请刷新查看后再保存。', 409, { mtime_ms: saved.mtime_ms });
        }
        emit('room_memory', { roomId: id });
        return {
          room_id: id,
          room_name: targetRoom.name || '',
          path: saved.rel_path,
          content: saved.content,
          updated_at: saved.updated_at,
          mtime_ms: saved.mtime_ms,
          size: saved.size,
          entry_count: saved.entry_count,
          entries: saved.entries,
        };
      }
    }
    if ((match = path.match(/^\/api\/rooms\/([^/]+)\/stop$/)) && method === 'POST') {
      return platform.stopRoom(decodeURIComponent(match[1]), user, {
        pauseWakeups: args.pause_wakeups !== false,
      });
    }
    if ((match = path.match(/^\/api\/rooms\/([^/]+)\/suspended\/dismiss$/)) && method === 'POST') {
      const id = decodeURIComponent(match[1]);
      platform.room.room(id, user.id);
      const dismissed = await platform.runtime.dismissSuspendedRuns(id, {
        runId: typeof args.run_id === 'string' && args.run_id.trim() ? args.run_id.trim() : null,
        botId: typeof args.bot_id === 'string' && args.bot_id.trim() ? args.bot_id.trim() : null,
      });
      return { room_id: id, dismissed };
    }
    if ((match = path.match(/^\/api\/rooms\/([^/]+)\/dismiss-awaiting-reply$/)) && method === 'POST') {
      return room.dismissAwaitingReply(decodeURIComponent(match[1]), user.id, {
        taskId: typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : null,
        messageId: typeof args.message_id === 'string' && args.message_id.trim() ? args.message_id.trim() : null,
      });
    }
    if ((match = path.match(/^\/api\/rooms\/([^/]+)\/tasks(?:\/([^/]+))?$/)) && method === 'POST') {
      const id = decodeURIComponent(match[1]);
      const taskId = match[2] ? decodeURIComponent(match[2]) : (typeof args.task_id === 'string' && args.task_id.trim() ? args.task_id.trim() : null);
      if (platform.draining && !['stop', 'cancel', 'clear', 'dismiss_alert', 'approve_gate'].includes(args.action)) {
        reject('updating', 'Summon Bot is being updated', 503);
      }
      if (args.action === 'stop' || args.action === 'cancel') return platform.tasks.cancel(id, taskId, user);
      if (args.action === 'approve_gate') {
        return platform.tasks.approveGate(id, taskId, user, {
          gate_id: args.gate_id || null,
          goal_revision: args.goal_revision ?? null,
          revision: args.revision ?? null,
          stage_id: args.stage_id || null,
        });
      }
      if (args.action === 'resume') {
        return platform.tasks.resume(id, taskId, user, {
          goal_revision: args.goal_revision ?? null,
          revision: args.revision ?? null,
        });
      }
      if (args.action === 'clear') {
        const targetTask = taskId ? platform.tasks.get(taskId) : null;
        const clearingWaiting = targetTask
          ? ['waiting', 'awaiting_user'].includes(targetTask.status) && !targetTask.runtime_status
          : platform.tasks.rawForRoom(id).some(t => ['waiting', 'awaiting_user'].includes(t.status) && !t.runtime_status);
        if (clearingWaiting) {
          return room.dismissAwaitingReply(id, user.id, { taskId });
        }
        return platform.tasks.cancel(id, taskId, user);
      }
      if (args.action === 'dismiss_alert' && taskId) {
        platform.tasks.resolveAlert(taskId);
        return platform.tasks.view(taskId);
      }
      return mutation('update_task', { ...args, room: { kind: 'room', id }, ...(taskId ? { task_id: taskId } : {}) }, clientId);
    }
    if ((match = path.match(/^\/api\/rooms\/([^/]+)\/webhooks(?:\/([^/]+)(?:\/(test|logs))?)?$/))) {
      const roomId = decodeURIComponent(match[1]);
      const webhookId = match[2] ? decodeURIComponent(match[2]) : null;
      const subAction = match[3] || null;
      if (!webhookId && method === 'GET') return { items: platform.webhooks.listForRoom(roomId) };
      if (!webhookId && method === 'POST') return platform.webhooks.create(roomId, args);
      if (webhookId && !subAction && method === 'PATCH') return platform.webhooks.update(roomId, webhookId, args);
      if (webhookId && !subAction && method === 'DELETE') return platform.webhooks.remove(roomId, webhookId);
      if (webhookId && subAction === 'test' && method === 'POST') return platform.webhooks.test(roomId, webhookId, args.payload);
      if (webhookId && subAction === 'logs' && method === 'GET') {
        const limit = params.has('limit') ? Number(params.get('limit')) : 20;
        return platform.webhooks.listLogs(roomId, webhookId, { limit });
      }
    }
    if ((match = path.match(/^\/api\/rooms\/([^/]+)(?:\/(messages)(\/receipt)?)?$/))) {
      const ref = routeRef('room', match[1]);
      if (method === 'GET' && match[3]) return room.receipt(ref.id, params.get('clientId'), user.id);
      if (method === 'GET') {
        const result = await read(ref, params);
        const nativeTasks = match[2] && params.get('taskSync') === '1';
        if (nativeTasks && params.has('cursor')) return { ...result, historyEpoch };
        const activities = platform.runtime?.roomActivities?.(ref.id) || [];
        const suspendedRuns = platform.runtime.suspendedRunsForRoom(ref.id);
        const fullWorkState = platform.tasks.buildWorkState(ref.id, userContext, { activities });
        const { tasks, ...work_state } = fullWorkState;
        const value = { ...result, activities, suspendedRuns, tasks, work_state, historyEpoch };
        const resultPage = match[2] ? snapshot('room:' + ref.id, value, params) : value;
        if (nativeTasks && params.get('sync') !== '1') {
          const response = sync.respond('room:' + ref.id, value, params.get('sinceTask'), { taskDeltas: true });
          resultPage.taskCursor = response.sync.cursor;
          if (response.patch && !Object.hasOwn(response.patch.values, 'tasks')) {
            delete resultPage.tasks;
            resultPage.taskPatches = response.patch.taskPatches || [];
          }
        }
        if (params.get('active') === '1' && !params.has('cursor')) resultPage.activeExecutions = work_state.live_executions;
        return resultPage;
      }
      if (method === 'POST' && match[2] && !match[3]) {
        return mutation('send', { ...args, to: ref }, clientId);
      }
      if (method === 'PATCH' && !match[2]) return mutation('configure_room', { ...args, room: ref }, clientId);
      if (method === 'DELETE' && !match[2]) {
        const result = room.deleteGroup(ref.id, args.revision, user);
        platform.tasks.remove(ref.id);
        platform.webhooks.removeForRoom(ref.id);
        platform.cognitionStore?.invalidateRoomData?.(ref.id, { reason: 'room_deleted' });
        platform.cognitionResolver?.revokeTokensForRoom?.(ref.id);
        emit('room');
        await platform.revokeSessions(ref);
        platform.runtime.wake();
        return result;
      }
    }
    if (path === '/api/wakeups') {
      if (method === 'GET') return list('wakeup', params);
      if (method === 'POST') return mutation('set_wakeup', args, clientId);
    }
    if ((match = path.match(/^\/api\/wakeups\/([^/]+)$/)) && method === 'DELETE') {
      return platform.deliveries.remove(decodeURIComponent(match[1]), args.revision, userContext);
    }
    if (path === '/api/executions' && method === 'GET') {
      const scope = scopeOf(params);
      if (scope && !platform.canReadReference(scope, userContext)) reject('scope_unavailable', 'Search scope is unavailable', 404);
      return userExecutionPage(platform.executions, scope, params.get('cursor'), params.get('order') === 'recent');
    }
    if (path === '/api/events' && method === 'GET') return list('event', params);
    if (method === 'GET' && (match = path.match(/^\/api\/events\/([^/]+)\/deliveries$/))) {
      const ref = routeRef('event', match[1]);
      if (!platform.canReadReference(ref, userContext)) reject('object_not_found', 'Event is unavailable', 404);
      return { event: ref, deliveries: platform.eventDeliveries(ref.id) };
    }
    if (method === 'GET' && (match = path.match(/^\/api\/events\/([^/]+)$/))) return read(routeRef('event', match[1]), params);
    if (method === 'POST') {
      if (path === '/api/executions') return mutation('open_session', args, clientId);
      if (path === '/api/executions/input') return mutation('send_input', args, clientId);
      if (path === '/api/executions/stop') return mutation('stop_session', args, clientId);
      if (path === '/api/executions/retry') return platform.retryExecution(args, user);
    }
    if (method === 'GET' && (match = path.match(/^\/api\/executions\/(session|conversation)\/([^/]+)$/))) return read(routeRef(match[1], match[2]), params);
    if (path === '/api/files') {
      if (method === 'GET') return list('file', params);
      if (method === 'POST') return mutation('save_file', args, clientId);
    }
    if (path === '/api/runtime/activity' && method === 'GET') {
      const activeSessions = platform.activeSessionRecords();
      const liveConvIds = platform.executions?.liveConversationIds?.() || new Set();
      const allRooms = room.rooms(user.id) || [];
      const activeRooms = [];
      let activeExecutions = 0;
      for (const roomItem of allRooms) {
        if (roomItem.archived_at) continue;
        const activities = platform.runtime?.roomActivities?.(roomItem.id, activeSessions) || [];
        const ws = platform.tasks.buildWorkState(roomItem.id, userContext, { activeSessions, liveConvIds, activities });
        const liveExecs = Array.isArray(ws?.live_executions) ? ws.live_executions : [];
        const isLive = Boolean(ws?.summary?.live || liveExecs.length || activities.length);
        if (isLive) {
          activeExecutions += Math.max(liveExecs.length, activities.length, 1);
          activeRooms.push({
            id: roomItem.id,
            name: roomItem.name || roomItem.id,
            detail: ws?.summary?.title || ws?.summary?.detail || 'Bot 正在执行任务',
          });
        }
      }
      const running = activeRooms.length > 0 || activeSessions.length > 0 || liveConvIds.size > 0;
      return {
        running,
        active_executions: Math.max(activeExecutions, activeSessions.length),
        active_conversations: liveConvIds.size,
        active_rooms: activeRooms,
      };
    }
    if (path === '/api/runtime/stop-all' && method === 'POST') {
      const allRooms = room.rooms(user.id) || [];
      const stoppedRoomIds = [];
      for (const roomItem of allRooms) {
        if (roomItem.archived_at) continue;
        try {
          await platform.stopRoom(roomItem.id, user, { pauseWakeups: false });
          stoppedRoomIds.push(roomItem.id);
        } catch {}
      }
      return { stopped: true, room_ids: stoppedRoomIds };
    }
    if ((match = path.match(/^\/api\/files\/([^/]+)(\/download)?$/))) {
      const ref = routeRef('file', match[1]);
      if (['GET', 'HEAD'].includes(method) && match[2]) {
        const revParam = params.get('revision');
        const rev = revParam != null && revParam !== '' ? Number(revParam) : undefined;
        if (rev !== undefined && (!Number.isSafeInteger(rev) || rev < 1)) {
          reject('invalid_arguments', 'File revision must be a positive integer');
        }
        return platform.files.download(ref.id, userContext, rev, {
          preview: params.get('preview') === '1',
          thumb: params.get('thumb') === '1',
        });
      }
      if (method === 'GET' && !match[2]) return read(ref, params);
    }
    if (path === '/api/attachments' && method === 'POST') {
      const { record, existing } = platform.calls.begin('upload_attachment', { ...userContext, clientId });
      if (existing && record.status !== 'prepared') return platform.calls.replay(record, userContext);
      try {
        const result = await attachments.upload(args, { ownerId: user.id, id: record.id });
        return platform.calls.finish(record.id, 'completed', result);
      } catch (error) { platform.calls.fail(record.id, error); throw error; }
    }
    if (['GET', 'HEAD'].includes(method) && (match = path.match(/^\/api\/attachments\/([^/]+)(?:\/(preview|view))?$/))) {
      const id = decodeURIComponent(match[1]);
      room.attachment(id, user.id);
      const file = await attachments.read(id, match[2] === 'view' ? 'view' : match[2] === 'preview', { thumb: params.get('thumb') === '1' });
      room.attachment(id, user.id);
      return file;
    }
    if (path === '/api/workspaces') {
      if (method === 'GET') return list('workspace', params);
      if (method === 'POST') return platform.configureWorkspace(args);
    }
    if ((match = path.match(/^\/api\/workspaces\/([^/]+)\/file$/))) {
      const ref = routeRef('workspace', match[1]);
      if (['GET', 'HEAD'].includes(method)) {
        const filePath = params.get('path') || '';
        return platform.streamWorkspaceFile(ref.id, filePath, userContext, {
          preview: params.get('preview') === '1',
          thumb: params.get('thumb') === '1',
        });
      }
    }
    if ((match = path.match(/^\/api\/workspaces\/([^/]+)$/))) {
      const ref = routeRef('workspace', match[1]);
      if (method === 'GET') return read(ref, params);
      if (method === 'PATCH') {
        const prior = platform.workspaceRecords().find(workspace => workspace.id === ref.id);
        const result = platform.configureWorkspace({ ...args, id: ref.id }, userContext);
        if (prior && (prior.path !== result.path || prior.write !== false && !result.write)) await platform.revokeSessions(ref);
        if (!prior || prior.path !== result.path || (prior.write === false && result.write !== false)) {
          platform.runtime.resumeRecoveredRuns({ kind: 'workspace', id: ref.id });
        }
        return result;
      }
    }
    if (path === '/api/onboarding' && method === 'GET') return platform.onboardingState();
    if (path === '/api/onboarding/start' && method === 'POST') {
      if (args.connectionId) {
        await models.select(args.connectionId);
        platform.initializeDefaults();
        platform.runtime.resumeRecoveredRuns({ kind: 'model', id: args.connectionId });
      }
      return platform.startOnboarding({
        checkEngine: args.checkEngine || args.check_engine || null,
        skipEngine: args.skipEngine === true || args.skip_engine === true,
        chooseEngine: args.chooseEngine === true || args.choose_engine === true,
      });
    }
    if (path === '/api/onboarding/finish' && method === 'POST') {
      return platform.finishOnboarding();
    }
    if (path === preservedModelSettings && method === 'GET') return models.snapshot();
    if (path === preservedModelSettings + '/local' && method === 'GET') return models.localLogins();
    if (path === preservedModelSettings + '/local/import' && method === 'POST') {
      const result = await models.importLocal(args.kind, { activate: args.activate === true });
      platform.initializeDefaults();
      platform.nerves?.onConnectionChanged?.(result?.importedId, { reason: 'import_local' });
      platform.runtime.resumeRecoveredRuns({ kind: 'model', id: result?.importedId || null });
      return result;
    }
    if (path === preservedModelSettings + '/connections' && method === 'POST') {
      const result = await models.save(args);
      if (args.activate === true) platform.initializeDefaults();
      platform.nerves?.onConnectionChanged?.(result?.savedId || args?.id, { reason: 'saved' });
      platform.runtime.resumeRecoveredRuns({ kind: 'model', id: result?.savedId || args?.id || null });
      return result;
    }
    if (path === preservedModelSettings + '/routing' && method === 'POST') {
      const result = await models.saveRouting(args);
      platform.runtime.resumeRecoveredRuns({ kind: 'model', id: null });
      return result;
    }
    if (path === preservedModelSettings + '/auto-recommend' && method === 'POST') {
      const result = await models.autoRecommend({ apply: args.apply !== false, reason: 'manual' });
      platform.runtime.resumeRecoveredRuns({ kind: 'model', id: null });
      return result;
    }
    if (path === preservedModelSettings + '/active' && method === 'POST') {
      const result = await models.select(args.id);
      platform.initializeDefaults();
      platform.runtime.resumeRecoveredRuns({ kind: 'model', id: args.id || null });
      return result;
    }
    if (path === preservedModelSettings + '/usage' && method === 'POST') return models.refreshUsage(args.force === true);
    if (path === preservedModelSettings + '/usage' && method === 'GET') return models.summary();
    if ((match = path.match(/^\/api\/model-settings\/connections\/([^/]+)(?:\/(login|models|test))?$/))) {
      const [, encoded, action] = match;
      const id = decodeURIComponent(encoded);
      models.requireConnection(models.catalog(), id);
      if (method === 'DELETE' && !action) {
        const result = await models.remove(id);
        await platform.revokeSessions({ kind: 'model', id });
        return result;
      }
      if (action === 'models' && method === 'GET') return models.choices(id, params.get('discover') === '1');
      if (action === 'login' && method === 'GET') return models.loginStatus(id);
      if (action === 'login' && method === 'POST') return models.startLogin(id);
      if (action === 'login' && method === 'DELETE') { models.cancelLogin(id); return models.loginStatus(id); }
      if (action === 'test' && method === 'POST') return models.testConnection(id);
    }
    if (path === '/api/host-profile') {
      if (method === 'GET') return readHostProfile(platform.dataRoot);
      if (method === 'PUT' || method === 'POST') {
        const expectedMtimeMs = typeof args.expected_mtime_ms === 'number' && Number.isFinite(args.expected_mtime_ms)
          ? args.expected_mtime_ms : null;
        const saved = writeHostProfile(platform.dataRoot, String(args.content ?? ''), { expectedMtimeMs });
        if (saved?.conflict) {
          reject('memory_conflict', '我的画像刚在后台更新，已阻止覆盖最新内容；已为你刷新，请核对后再保存。', 409, { mtime_ms: saved.mtime_ms });
        }
        platform.rebuildKnowledgeIndex();
        emit('host_profile');
        return saved;
      }
    }
    if (path === '/api/host-experience') {
      if (method === 'GET') return readHostExperience(platform.dataRoot);
      if (method === 'PUT' || method === 'POST') {
        const expectedMtimeMs = typeof args.expected_mtime_ms === 'number' && Number.isFinite(args.expected_mtime_ms)
          ? args.expected_mtime_ms : null;
        const saved = writeHostExperience(platform.dataRoot, String(args.content ?? ''), { expectedMtimeMs });
        if (saved?.conflict) {
          reject('memory_conflict', '全局活经验刚在后台更新，已阻止覆盖最新内容；请刷新核对后再保存。', 409, { mtime_ms: saved.mtime_ms });
        }
        platform.rebuildKnowledgeIndex();
        emit('host_experience');
        return saved;
      }
    }
    if (path === '/api/vault' && method === 'GET') return secrets.listVaultForUser();
    if (path === '/api/vault' && method === 'POST') return secrets.saveVaultItem(args);
    if ((match = path.match(/^\/api\/vault\/([^/]+)\/reveal$/)) && method === 'POST') {
      return secrets.revealVaultSecret(decodeURIComponent(match[1]), args?.key ?? null);
    }
    if ((match = path.match(/^\/api\/vault\/([^/]+)$/)) && method === 'DELETE') {
      return secrets.deleteVaultItem(decodeURIComponent(match[1]));
    }
    if (path === '/api/secrets/env' && method === 'GET') return secrets.listEnvKeys();
    if ((match = path.match(/^\/api\/secrets\/env\/([^/]+)$/)) && method === 'DELETE') {
      return secrets.deleteEnvSecret(decodeURIComponent(match[1]));
    }
    if (path === '/api/secrets/deliver' && method === 'POST') return secrets.deliver(args, clientId);
    if (method === 'GET' && (match = path.match(/^\/api\/calls\/([^/]+)$/))) return read(routeRef('call', match[1]), params);
    return undefined;

  };
}
