import { tools } from '../../../capabilities/platform/contract.mjs';
import { BotEngine } from '../agent/engine.mjs';
import { FastReadRuntime } from './fast-read.mjs';
import { PulseGlanceRuntime } from './pulse-glance.mjs';
import { ReflectionRuntime } from './reflection-runtime.mjs';
import { TaskObserver } from './task-observer.mjs';
import { RoomDreamer } from './room-dreamer.mjs';
import { TensionSupervisorRuntime } from './tension-supervisor.mjs';
import { QuotaAdvisor } from './quota-advisor.mjs';

export class BotWorkers {
  start({ model, platform, usage, clean, emit, gate, jobs, presence, ledger, deepTrack = null, wake }) {
    this.engine = new BotEngine({
      model, platform, usage, toolSpecs: tools, emit, clean,
      reportUsageError: () => {
        this.usageIncomplete = true;
        emit('engine.usage_unavailable');
      },
    });
    const shared = { platform, model, engine: this.engine };
    const consumeDeliveries = (inbox, ids) => ledger.consumeDeliveries(inbox, ids);
    this.fastRead = new FastReadRuntime({
      ...shared, clean, emit, wake, consumeDeliveries, deepTrack,
      get draining() { return gate.draining; },
      get closed() { return gate.closed; },
      checkInstallation: () => gate.checkInstallation(),
      activeRoomMainJob: (botId, roomId) => jobs.activeRoomMainJob(botId, roomId),
      isRoomMainBusy: (botId, roomId, inbox) => jobs.isRoomMainBusy(botId, roomId, inbox),
      applyFastReadDirective: (botId, roomId, directive) => jobs.applyFastReadDirective(botId, roomId, directive),
      roomLivePresence: roomId => presence.roomLivePresence(roomId),
      setLiveActivity: (botId, roomId, options) => presence.setLiveActivity(botId, roomId, options),
      clearLiveActivity: (botId, roomId, phases, id) => presence.clearLiveActivity(botId, roomId, phases, id),
      discard: (inbox, routes, status) => ledger.discard(inbox, routes, status),
    });
    const getReflection = () => this.reflection;
    this.pulseGlance = new PulseGlanceRuntime({
      ...shared, clean, emit, wake, consumeDeliveries,
      get draining() { return gate.draining; },
      get closed() { return gate.closed; },
      get reflection() { return getReflection(); },
    });
    this.reflection = new ReflectionRuntime({
      ...shared, emit,
      get draining() { return gate.draining; },
      get closed() { return gate.closed; },
    });
    this.disambiguateGateRelease = options => this.reflection.disambiguateGateRelease(options);
    this.taskObserver = new TaskObserver({ ...shared, get draining() { return gate.draining; } });
    this.roomDreamer = new RoomDreamer({ ...shared, emit, clean, get draining() { return gate.draining; } });
    this.tensionSupervisor = new TensionSupervisorRuntime({ ...shared, emit, clean, get draining() { return gate.draining; } });
    this.quotaAdvisor = new QuotaAdvisor({ ...shared, emit, clean, get draining() { return gate.draining; }, get closed() { return gate.closed; } });
  }

  drainSnapshot() {
    return {
      fast_read: this.fastRead ? this.fastRead.drainActive().map(item => item.id) : [],
      pulse_glance: this.pulseGlance ? this.pulseGlance.drainActive().map(item => item.id) : [],
      reflection: this.reflection ? this.reflection.activeList().map(item => item.id) : [],
      room_dreamer: this.roomDreamer ? this.roomDreamer.activeList().map(item => item.id) : [],
      tension_supervisor: this.tensionSupervisor ? this.tensionSupervisor.activeList().map(item => item.id) : [],
      quota_advisor: this.quotaAdvisor ? this.quotaAdvisor.drainActive().map(item => item.id) : [],
    };
  }

  drainActive() {
    return [
      ...(this.fastRead ? this.fastRead.drainActive() : []),
      ...(this.pulseGlance ? this.pulseGlance.drainActive() : []),
      ...(this.reflection ? this.reflection.activeList() : []),
      ...(this.roomDreamer ? this.roomDreamer.activeList() : []),
      ...(this.tensionSupervisor ? this.tensionSupervisor.activeList() : []),
      ...(this.quotaAdvisor ? this.quotaAdvisor.drainActive() : []),
    ];
  }

  close() {
    const pending = [
      this.fastRead?.close(), this.pulseGlance?.close(), this.reflection?.close(),
      this.taskObserver?.close(), this.roomDreamer?.close(), this.tensionSupervisor?.close(),
      this.quotaAdvisor?.close(),
    ];
    this.engine?.stop();
    return pending;
  }
}
