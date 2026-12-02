import { readdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';

const directory = new URL('./cases/', import.meta.url);
const slug = /^[a-z][a-z0-9-]*$/;
const read = name => parse(readFileSync(new URL(name + '.yaml', directory), 'utf8'));
export const names = readdirSync(directory).filter(name => name.endsWith('.yaml') && name !== 'suites.yaml').map(name => name.slice(0, -5));
export const suites = read('suites');

export class ReplayError extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}
export function requireThat(value, kind, message) {
  if (!value) throw new ReplayError(kind, message);
}
const schema = (value, message) => requireThat(value, 'scenario', message);

function merge(parent, child) {
  if (!parent || !child || typeof parent !== 'object' || typeof child !== 'object' ||
      Array.isArray(parent) || Array.isArray(child)) return child;
  return Object.fromEntries([...new Set([...Object.keys(parent), ...Object.keys(child)])]
    .map(key => [key, Object.hasOwn(child, key) ? merge(parent[key], child[key]) : parent[key]]));
}

export function scenario(name, ancestors = []) {
  schema(names.includes(name) && !ancestors.includes(name), 'Unknown or cyclic case: ' + name);
  const raw = read(name);
  schema(raw.id === name, 'Case id must equal its filename: ' + name);
  const spec = raw.extends ? merge(scenario(raw.extends, [...ancestors, name]), raw) : raw;
  const jobs = Object.entries(spec.jobs || {});
  schema(jobs.length && Object.keys(spec.rooms || {}).length && spec.steps?.length, 'Empty case: ' + name);
  const ids = new Set();
  for (const [alias, room] of Object.entries(spec.rooms)) {
    schema(slug.test(alias) && slug.test(room.workspace) && room.title && typeof room.write === 'boolean', 'Invalid room: ' + alias);
    for (const file of Object.keys(room.files || {})) schema(/^[\w.-]+$/.test(file) && !['.', '..'].includes(file), 'Invalid fixture filename');
  }
  for (const [key, job] of jobs) {
    schema(slug.test(key) && Object.hasOwn(spec.rooms, job.room) && job.send?.text && job.send.client_id && !ids.has(job.send.client_id), 'Invalid request: ' + key);
    ids.add(job.send.client_id);
    schema(['main','quiet'].includes(job.fast_read?.lead) && ['main','quiet'].includes(job.fast_read?.egg), 'Missing fast-read rules: ' + key);
    schema(job.expect?.contains && Number.isInteger(job.expect.engine_starts) && job.expect.engine_starts >= 0, 'Missing business expectations: ' + key);
    if (job.dispatch) {
      schema(job.on_receipt?.reply.includes('{{capture}}') && job.expect.session_status && job.dispatch.access, 'Invalid receipt rule: ' + key);
      new RegExp(job.on_receipt.capture, 'u');
      if (job.dispatch.engine === 'pi') schema(job.pi_read?.path && job.pi_read.capture && job.expect.engine_starts === 0, 'Missing Pi script: ' + key);
      else {
        const last = job.emit?.at(-1);
        const validInput = job.on_input?.request_id && last?.type === 'request' && last.id === job.on_input.request_id &&
          job.on_input.text && job.on_input.emit?.at(-1)?.type === 'outcome';
        schema(job.dispatch.engine === 'codex' && job.on_start?.input_contains && (job.on_input ? validInput : last?.type === 'outcome'), 'Invalid engine script: ' + key);
      }
    } else schema(job.tool?.name && job.on_tool_error?.code && job.expect.file, 'Invalid tool error rule: ' + key);
  }
  const actions = ['send','waiting','release','reply','delivered','retry','reconnect','restart_at_receipt'];
  for (const step of spec.steps) {
    const [[action, alias] = []] = Object.entries(step);
    schema(Object.keys(step).length === 1 && actions.includes(action) && (action === 'reconnect' ? alias === true : Object.hasOwn(spec.jobs, alias)), 'Invalid step: ' + JSON.stringify(step));
  }
  return spec;
}
export function selected(args) {
  schema(Boolean(args.case) !== Boolean(args.suite), 'Select exactly one --case or --suite');
  const ids = args.case ? [args.case] : suites[args.suite];
  schema(Array.isArray(ids) && ids.length, 'Unknown or empty selection');
  return ids.map(id => scenario(id));
}
