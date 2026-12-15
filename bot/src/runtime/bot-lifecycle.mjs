import { mkdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { assertInstallationWritable, readInstallationState } from '../../../scripts/installation/installation-state.mjs';
import { inspectServiceLock } from '../../../scripts/installation/service-lock.mjs';
import { botStateDbPath } from '../../../capabilities/bot-management/folders.mjs';
import { tools } from '../../../capabilities/platform/contract.mjs';
import { BotStore } from '../storage/store.mjs';
import { Inbox } from '../storage/inbox.mjs';
import { runtimeFailure, runtimeRecords as R } from '../storage/runtime-records.mjs';
import { BotEngine } from '../agent/engine.mjs';
import { UsageLedger } from '../agent/usage.mjs';
import { FastReadRuntime } from './fast-read.mjs';
import { PulseGlanceRuntime } from './pulse-glance.mjs';
import { ReflectionRuntime } from './reflection-runtime.mjs';
import { TaskObserver } from './task-observer.mjs';
import { RoomDreamer } from './room-dreamer.mjs';

export async function initialize(runtime) {
  await assertInstallationWritable(runtime.dataRoot, runtime.releaseRoot);
  try { runtime.usage = new UsageLedger(join(runtime.dataRoot, 'usage.sqlite')); }
  catch { console.error('The local usage report is unavailable'); }
  runtime.engine = new BotEngine({ model: runtime.model, platform: runtime.platform, usage: runtime.usage,
    toolSpecs: tools, emit: runtime.emit, clean: runtime.clean, reportUsageError: () => {
      runtime.usageIncomplete = true;
      runtime.emit('engine.usage_unavailable');
    } });
  runtime.fastRead = new FastReadRuntime(runtime);
  runtime.pulseGlance = new PulseGlanceRuntime(runtime);
  runtime.reflection = new ReflectionRuntime(runtime);
  runtime.disambiguateGateRelease = opts => runtime.reflection.disambiguateGateRelease(opts);
  runtime.taskObserver = new TaskObserver(runtime);
  runtime.roomDreamer = new RoomDreamer(runtime);
  runtime.roomDreamer.start();
  const submissions = runtime.platform.executions.pendingPiSubmissions();
  if (submissions.length) {
    try { runtime.ownsGateway = (await inspectServiceLock(runtime.dataRoot, 'gateway'))?.pid === process.pid; }
    catch { runtime.ownsGateway = false; }
  }
  for (const item of submissions) {
    runtime.recoveringInputs.set(item.call_id, { ...item, writer_finished: runtime.inputWriterFinished(item.writer_pid) });
  }
  const recoveringBots = new Set(submissions.map(item => item.bot_id));
  for (const bot of runtime.platform.manager.list()) {
    try {
      const inbox = await runtime.inbox(bot.id, { create: false });
      if (!inbox && recoveringBots.has(bot.id)) runtime.missingRecoveryInboxes.add(bot.id);
    }
    catch (error) {
      if (error.code !== 'bot_inbox_unavailable') throw error;
      runtime.emit('engine.inbox_unavailable', { bot_id: bot.id });
    }
  }
  runtime.recoverInputs();
  runtime.reconcileOrphanPiSessions();
  runtime.interval = setInterval(() => runtime.wake(), 1000);
  runtime.interval.unref();
  runtime.wake();
  return runtime;
}

export async function inbox(runtime, botId, { create = true } = {}) {
  const existing = runtime.inboxes.get(botId);
  if (existing) return existing;
  if (runtime.closed) throw runtimeFailure('runtime_closed', 'The Bot runtime is closed', 503);
  if (runtime.opening.has(botId)) {
    const pending = await runtime.opening.get(botId);
    return pending || (create ? runtime.inbox(botId) : null);
  }
  const opening = runtime.open(boxId(botId), create);
  runtime.opening.set(botId, opening);
  try { return await opening; } finally { runtime.opening.delete(botId); }
}

export async function open(runtime, botId, create) {
  const state = await readInstallationState(runtime.dataRoot);
  if (state?.phase === 'prepared' || state?.phase === 'draining') {
    if (state.intake_closed) throw runtimeFailure('updating', 'Installation is no longer accepting events', 503);
  } else await assertInstallationWritable(runtime.dataRoot, runtime.releaseRoot);
  const file = botStateDbPath(runtime.dataRoot, botId);
  let inbox, store;
  try {
    if (!create) {
      try { await stat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    } else {
      await mkdir(dirname(file), { recursive: true });
    }
    store = new BotStore(file);
    const resolvePlatformEvent = eventId => {
      const ev = runtime.platform.store.get('platform-events', eventId);
      if (ev) return ev;
      const msg = runtime.platform.room?.getMessage?.(eventId);
      return msg ? runtime.platform.room.messageEventFor(msg) : null;
    };
    inbox = new Inbox(store, botId, { resolvePlatformEvent });
    store.transaction(() => {
      for (const run of inbox.list(R.run, 'state', 'running')) inbox.putRun({ id: run.id, state: 'interrupted' });
      for (const conversation of store.listRecords(R.conversation)) runtime.syncConversationControl(inbox, conversation);
      runtime.reconcileReturnWaits(inbox);
    });
  } catch (error) {
    try { store?.close(); } catch {}
    throw Object.assign(runtimeFailure('bot_inbox_unavailable', 'The Bot inbox could not be opened', 503), { cause: error });
  }
  runtime.inboxes.set(botId, inbox);
  try { runtime.usage?.recoverBot(botId); }
  catch {
    runtime.usageRecoveryFailed = true;
    runtime.emit('engine.usage_unavailable', { bot_id: botId });
  }
  return inbox;
}

export function stopBot(runtime, id) {
  const jobs = [...runtime.active.values()].filter(job => job.inbox.botId === id);
  for (const job of jobs) job.controller.abort(runtimeFailure('bot_paused', 'Bot was explicitly stopped'));
  return Promise.all([...jobs.map(job => job.done), runtime.fastRead?.stopBot(id), runtime.pulseGlance?.stopBot(id)]).then(() => ({ status: 'stopped' }));
}

export async function disposeBot(runtime, id) {
  await runtime.stopBot(id);
  if (runtime.pumpTask) await runtime.pumpTask.catch(() => {});
  const pendingOpen = runtime.opening.get(id);
  if (pendingOpen) await pendingOpen.catch(() => {});
  const inbox = runtime.inboxes.get(id);
  if (inbox) {
    runtime.inboxes.delete(id);
    try { inbox.store.close(); } catch {}
  }
  try {
    await rm(join(runtime.dataRoot, 'bots', boxId(id)), { recursive: true, force: true });
  } catch {}
}

export async function alignBotOnEnable(runtime, botId) {
  const inbox = await runtime.inbox(botId, { create: false }).catch(() => null);
  if (!inbox) return;
  const now = new Date().toISOString();
  const cancelledEventIds = [];
  inbox.store.transaction(() => {
    for (const item of inbox.pending()) {
      if (item.wait_id || item.event?.type === 'call.receipt') continue;
      const { event, ...route } = item;
      inbox.store.putRecord(R.route, { ...route, state: 'cancelled' });
      cancelledEventIds.push(route.event_id);
    }
    for (const room of runtime.platform.room.rooms(botId)) {
      const latest = runtime.platform.room.lastSavedMessage.get(room.id);
      if (!latest) continue;
      const prior = inbox.store.getRecord(R.fastRead, room.id);
      if ((prior?.read_through_sequence ?? 0) >= latest.sequence) continue;
      inbox.store.putRecord(R.fastRead, {
        ...prior,
        id: room.id,
        bot_id: botId,
        room_id: room.id,
        read_through_id: latest.id,
        read_through_sequence: latest.sequence,
        updated_at: now,
      });
    }
  });
  if (cancelledEventIds.length) runtime.consumeDeliveries(inbox, cancelledEventIds);
}

export async function checkInstallation(runtime) {
  const state = await readInstallationState(runtime.dataRoot);
  if (state && ['prepared', 'draining', 'converting', 'data_ready'].includes(state.phase)) runtime.beginDrain();
  if (runtime.draining) throw runtimeFailure('updating', 'New model or tool calls are paused for the update window', 503);
}

export function reclaimFreePages(runtime, maxPages = 128) {
  runtime.usage?.reclaimFreePages?.(maxPages);
  for (const inbox of runtime.inboxes.values()) inbox.store.reclaimFreePages(maxPages);
}

export async function close(runtime) {
  runtime.draining = true;
  runtime.closed = true;
  clearInterval(runtime.interval);
  clearImmediate(runtime.scheduled);
  for (const job of runtime.active.values()) job.controller.abort(runtimeFailure('runtime_closed', 'Bot runtime is closing', 503));
  const fastReadClose = runtime.fastRead?.close();
  const pulseGlanceClose = runtime.pulseGlance?.close();
  const reflectionClose = runtime.reflection?.close();
  const observerClose = runtime.taskObserver?.close();
  const dreamerClose = runtime.roomDreamer?.close();
  runtime.engine?.stop();
  await Promise.allSettled([runtime.pumpTask, fastReadClose, pulseGlanceClose, reflectionClose, observerClose, dreamerClose, ...runtime.opening.values(), ...runtime.starting.values()]);
  runtime.reclaimFreePages(256);
  for (const inbox of runtime.inboxes.values()) inbox.store.close();
  runtime.usage?.close();
}

function boxId(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(id)) throw runtimeFailure('invalid_identity', 'Invalid Bot identity', 400);
  return id;
}
