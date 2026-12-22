import { speedSettingRecords, speedAdviceRecords } from './speed-records.mjs';
import { resolveRoomChatTarget, resolveEngineTarget, resolveTankForTarget, capabilitiesForRoom } from './speed-targets.mjs';
import { setSpeed, clearSpeed } from './speed-settings.mjs';
import { resolveChatSpeed, resolveEngineSpeed } from './speed-resolution.mjs';
import { recordChatResult, recordEngineResult, onTaskEnded, onSessionEnded } from './speed-receipts.mjs';
import { roomSpeedSummary } from './speed-panel.mjs';
import { publishAdvice, actOnAdvice, syncTensionsAfterClear } from './speed-advice.mjs';
import { noteRoomUserMessage, getActiveTankContextsForRoom, onQuotaUpdated } from './speed-activity.mjs';

export { speedSettingRecords, speedAdviceRecords, speedSettingId } from './speed-records.mjs';

export class InferenceSpeedService {
  constructor({ store, models, engines, emit = () => {}, getRoom = () => null, getTasks = () => null, getExecutions = () => null, getRuntime = () => null, getNerves = () => null, getField = () => null, canUseModel = () => true, activeSessionRecords = () => [] }) {
    Object.assign(this, {
      store, models, engines, emit, getRoom, getTasks, getExecutions, getRuntime, getNerves, getField, canUseModel, activeSessionRecords,
    });
    this.inFlightByScope = new Map(); // settingId -> Set<token>
    this.windowSamples = new Map(); // tankId -> Map<windowKey, { resetsAt, samples: [{ atMs, remainingPercent }] }>
    this.activitySinceEvalByTank = new Map(); // tankId -> { acceleratedCalls, userMessages, lastAtMs }
    this.lastEvaluatedSigByTank = new Map(); // tankId -> string
    this.lastResetCreditsSigByTank = new Map(); // tankId -> string
    this.store.db.exec(`
      CREATE INDEX IF NOT EXISTS inference_speed_room ON records(json_extract(data,'$.room_id')) WHERE kind='${speedSettingRecords}';
      CREATE INDEX IF NOT EXISTS inference_speed_advice_room ON records(json_extract(data,'$.room_id'), json_extract(data,'$.status')) WHERE kind='${speedAdviceRecords}';
    `);
  }

  listSettings({ roomId = null, activeOnly = false } = {}) {
    const all = this.store.list(speedSettingRecords);
    return all.filter(item => {
      if (!item || typeof item !== 'object') return false;
      if (roomId && item.room_id !== roomId) return false;
      if (activeOnly && item.active !== true) return false;
      return true;
    });
  }

  getSetting(id) {
    return id ? this.store.get(speedSettingRecords, id) : null;
  }

  listAdvice({ roomId = null, status = 'open', settingId = null } = {}) {
    const all = this.store.list(speedAdviceRecords);
    return all.filter(item => {
      if (!item || typeof item !== 'object') return false;
      if (roomId && item.room_id !== roomId) return false;
      if (settingId && item.setting_id !== settingId) return false;
      if (status && item.status !== status) return false;
      return true;
    }).sort((a, b) => String(b.updated_at || b.created_at || '').localeCompare(String(a.updated_at || a.created_at || '')));
  }

  getAdvice(id) {
    return id ? this.store.get(speedAdviceRecords, id) : null;
  }

  inFlightCount(settingId) {
    return this.inFlightByScope.get(settingId)?.size || 0;
  }

  markInFlight(settingId, tokenId, active) {
    if (!settingId || !tokenId) return;
    if (active) {
      let set = this.inFlightByScope.get(settingId);
      if (!set) { set = new Set(); this.inFlightByScope.set(settingId, set); }
      set.add(tokenId);
    } else {
      const set = this.inFlightByScope.get(settingId);
      if (set) {
        set.delete(tokenId);
        if (!set.size) this.inFlightByScope.delete(settingId);
      }
    }
  }

  resolveRoomChatTarget(roomId, preferredBotId) {
    return resolveRoomChatTarget(this, roomId, preferredBotId);
  }

  resolveEngineTarget(engineId, options) {
    return resolveEngineTarget(this, engineId, options);
  }

  resolveTankForTarget(options) {
    return resolveTankForTarget(this, options);
  }

  capabilitiesForRoom(roomId, options) {
    return capabilitiesForRoom(this, roomId, options);
  }

  setSpeed(args, context) {
    return setSpeed(this, args, context);
  }

  clearSpeed(args, context) {
    return clearSpeed(this, args, context);
  }

  /**
   * Re-read live speed setting right before a chat model request is dispatched.
   * Strictly applies ONLY to room main chat (`conversation` / `deep_discuss`), NEVER to
   * fast_read, task_observer, room_dream, reflection, compression, pulse_glance, or pi_session.
   */
  resolveChatSpeed(options) {
    return resolveChatSpeed(this, options);
  }

  /**
   * Re-read live speed setting right before a work engine turn (initial, resume `kind:"next"`, or retry).
   */
  resolveEngineSpeed(options) {
    return resolveEngineSpeed(this, options);
  }

  recordChatResult(options) {
    return recordChatResult(this, options);
  }

  recordEngineResult(options) {
    return recordEngineResult(this, options);
  }

  onTaskEnded(roomId, taskId, status) {
    return onTaskEnded(this, roomId, taskId, status);
  }

  onSessionEnded(session) {
    return onSessionEnded(this, session);
  }

  /**
   * Builds the unified host speed snapshot for a room.
   * Lightweight (`includePanel: false`) goes into `/api/state` rooms; full (`includePanel: true`)
   * powers `GET /api/rooms/:id/speed` and the bolt popover/bottom sheet.
   */
  roomSpeedSummary(roomId, options) {
    return roomSpeedSummary(this, roomId, options);
  }

  publishAdvice(args, context) {
    return publishAdvice(this, args, context);
  }

  actOnAdvice(adviceId, options, context) {
    return actOnAdvice(this, adviceId, options, context);
  }

  noteRoomUserMessage(roomId) {
    return noteRoomUserMessage(this, roomId);
  }

  getActiveTankContextsForRoom(roomId) {
    return getActiveTankContextsForRoom(this, roomId);
  }

  /**
   * Called whenever `models.usage` updates. Records per-window consumption samples strictly
   * within the same reset window (never extrapolates across resets), withdraws obsolete advice
   * only when ALL windows on that tank reset (or single-window reset; if short window resets
   * while weekly did not, lets tension re-evaluate), and returns active-acceleration tank contexts.
   */
  onQuotaUpdated(tanksInput) {
    return onQuotaUpdated(this, tanksInput);
  }

  markTankEvaluated(tankId, snapshotSig) {
    if (!tankId) return;
    if (snapshotSig) this.lastEvaluatedSigByTank.set(tankId, snapshotSig);
    this.activitySinceEvalByTank.set(tankId, { acceleratedCalls: 0, userMessages: 0, lastAtMs: Date.now() });
  }

  removeForRoom(roomId) {
    if (!roomId) return;
    for (const s of this.listSettings({ roomId })) {
      this.inFlightByScope.delete(s.id);
      this.store.remove(speedSettingRecords, s.id);
    }
    for (const adv of this.listAdvice({ roomId, status: null })) {
      this.store.remove(speedAdviceRecords, adv.id);
    }
    syncTensionsAfterClear(this, roomId);
  }
}
