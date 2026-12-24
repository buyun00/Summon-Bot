import { TaskManager } from '../../capabilities/platform/tasks.mjs';
import { Executions, sessionRecords } from '../../capabilities/platform/executions.mjs';
import { RecordStore } from '../../capabilities/shared/store.mjs';

export const at = '2026-01-03T12:00:00.000Z';
export const user = { kind: 'user', id: 'user' };
export const lead = { kind: 'bot', id: 'lead' };
export const worker = { kind: 'bot', id: 'worker' };
export const lock = { locked: true, stage_id: 's1', reason: '请验收', total: 4, current: 1 };
const room = { id: 'r', mode: 'group', members: ['user', 'lead', 'worker'], lead_bot_id: 'lead' };

// Use production SQLite queries and indexes. All outgoing effects stay in this test process.
export function fixture(t) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(at) });
  const store = new RecordStore(':memory:');
  t.after(() => store.close());
  const log = [];
  const record = name => (...args) => { log.push([name, ...args]); };
  const platform = {
    store, actorLabel: id => ({ worker: 'Worker Bee', lead: 'Captain' })[id],
    emit: record('emit'),
    isActiveSession: s => s.status === 'running',
    executions: { stopStaleSession: record('stale'), forceStopStaleRoomSessions: record('force'), stop: record('stop') },
    calls: { begin: () => ({ record: { id: 'stop-call' } }), fail: record('failed') },
    room: { getMessage: id => store.get('messages', id), closeTaskPrompts: record('close') },
    deliveries: { enqueue: record('enqueue'), purgeTaskDeliveries: record('purge'), pauseRoomTimeWakeups: record('pause'), roomChainState: () => null },
    cognitionStore: { syncTaskOutcomeToWorkCase: record('sync_outcome'), recordWorkCaseFeedback: record('feedback'),
      getWorkCase: () => null, listWorkCases: () => [] },
    cognitionResolver: { revokeTokensForGoal: record('revoke') },
    nerves: { noteTaskDelivered: record('delivered') },
    runtime: {
      wake: record('wake'), dismissSuspendedRuns: async (...args) => record('dismiss')(...args),
      stopRoomBots: async (...args) => record('bots')(...args),
      taskObserver: { destroyRoomTrack: record('destroy'), onHandoff: record('handoff'), onStagedProposal: record('staged') },
    },
  };
  const index = new Executions({ store, platform });
  platform.activeSessionRecords = () => index.liveSessions();
  const tasks = new TaskManager(platform);
  store.save('rooms', room);
  for (const bot of [lead, worker]) store.save('platform-bots', { id: bot.id, name: bot.id });
  const update = (args, actor = user) => store.transaction(() => tasks.update({ room: room.id, ...args }, { actor }));
  const create = (options = {}) => update({ title: '目标', ...options });
  const session = (id, options = {}) => store.save(sessionRecords, {
    id, status: 'running', owner: worker, origin_room: { id: 'r' }, control: { state: 'active' },
    engine: 'exec', access: 'write', created_at: at, updated_at: at, ...options,
  });
  const message = (options = {}) => store.save('messages', { id: 'msg', roomId: 'r', senderId: 'user', content: '同意', ...options });
  const effects = () => log.map(([name, topic]) => name === 'emit' ? topic : name);
  return { platform, tasks, store, log, effects, update, create, session, message };
}
