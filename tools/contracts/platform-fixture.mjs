import { RecordStore } from '../../capabilities/shared/store.mjs';

export const at = '2026-01-03T12:00:00.000Z';
export const user = { kind: 'user', id: 'user' };
export const lead = { kind: 'bot', id: 'lead' };
export const worker = { kind: 'bot', id: 'worker' };
export const room = { kind: 'room', id: 'r' };

export function memory(t) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(at) });
  const store = new RecordStore(':memory:');
  t.after(() => store.close());
  const events = [];
  const emit = (...args) => { events.push(args); };
  const record = name => (...args) => emit(name, ...args);
  const topics = () => events.map(([topic]) => topic);
  return { store, events, emit, record, topics };
}
