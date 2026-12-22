import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';

const directory = new URL('./cases/', import.meta.url);
const slug = /^[a-z][a-z0-9-]*$/;
export const procedureUrl = slug => new URL('./procedures/' + slug + '.mjs', import.meta.url);
const read = name => parse(readFileSync(new URL(name + '.yaml', directory), 'utf8'));
export const names = readdirSync(directory).filter(name => name.endsWith('.yaml') && name !== 'suites.yaml').map(name => name.slice(0, -5));
export const suites = {
  ...read('suites'),
  get all() {
    return names.filter(id => {
      const { modes } = scenario(id);
      return !modes || modes.includes('scripted');
    });
  },
};
const mapping = new URL('./coverage.json', import.meta.url);
export const readCoverage = () => existsSync(mapping) ? JSON.parse(readFileSync(mapping, 'utf8').replace(/^\uFEFF/, '')) : {};

export function supportsComponent(spec, platform) {
  if (!platform) return Boolean(spec.components?.length);
  const needed = { web: 'web', relay: 'hub' }[String(platform).toLowerCase()];
  return Boolean(needed && spec.components?.includes(needed));
}

// Planning also runs on working trees with newly added, renamed or deleted fixtures.
export function caseSources(name) {
  const paths = [], visited = new Set();
  let procedure;
  for (let id = name; typeof id === 'string' && slug.test(id) && !visited.has(id);) {
    visited.add(id);
    paths.push('tools/replay/cases/' + id + '.yaml');
    if (!names.includes(id)) break;
    const raw = read(id);
    procedure ??= raw?.procedure;
    id = raw?.extends;
  }
  if (typeof procedure === 'string' && slug.test(procedure)) {
    const prefix = 'tools/replay/procedures/';
    paths.push(prefix + procedure + '.mjs');
    const file = procedureUrl(procedure);
    if (existsSync(file)) {
      const source = readFileSync(file, 'utf8');
      const localImports = source.matchAll(/^[ \t]*import\s+[^;'"]*['"]\.\/([\w-]+\.mjs)['"]/gm);
      for (const [, helper] of localImports) paths.push(prefix + helper);
    }
  }
  return paths;
}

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
  schema(spec.rooms && typeof spec.rooms === 'object' && !Array.isArray(spec.rooms), 'Missing rooms: ' + name);
  if (spec.modes) schema(Array.isArray(spec.modes) && spec.modes.length && spec.modes.every(mode => ['scripted','live-bot'].includes(mode)), 'Invalid modes: ' + name);
  const botAliases = ['lead', ...Object.keys(spec.bots || {})];
  for (const [alias, bot] of Object.entries(spec.bots || {})) {
    schema(!['lead', 'global', 'constructor', 'prototype'].includes(alias) && slug.test(alias) &&
      [bot?.name, bot?.public_duty, bot?.instructions].every(v => typeof v === 'string' && v.trim()), 'Invalid specialist: ' + alias);
  }
  for (const [alias, room] of Object.entries(spec.rooms)) {
    schema(slug.test(alias) && slug.test(room.workspace) && room.title && typeof room.write === 'boolean', 'Invalid room: ' + alias);
    for (const file of Object.keys(room.files || {})) schema(file.split('/').every(part => /^[\w.-]+$/.test(part) && !['.', '..'].includes(part)), 'Invalid fixture filename');
    if (room.members) schema(Array.isArray(room.members) && room.members.includes('lead') && room.members.every(alias => botAliases.includes(alias)) &&
      new Set(room.members).size === room.members.length, 'Invalid room members: ' + alias);
  }
  if (spec.kind === 'procedure') {
    if (spec.drive_idle !== undefined)
      schema(spec.drive_idle === true && spec.modes?.length === 1 && spec.modes[0] === 'scripted',
        'Idle checkpoints require an explicitly scripted procedure: ' + name);
    if (spec.components) schema(Array.isArray(spec.components) && spec.components.length && spec.components.every(c => ['web','hub'].includes(c)), 'Invalid procedure components');
    schema(slug.test(spec.procedure) && existsSync(procedureUrl(spec.procedure)), 'Missing procedure for ' + name + ': ' + spec.procedure);
    schema(!spec.jobs && !spec.steps, 'Procedure declares job steps: ' + name);
    return spec;
  }
  schema(!spec.kind || spec.kind === 'jobs', 'Unknown case kind: ' + spec.kind);
  const jobs = Object.entries(spec.jobs || {});
  schema(jobs.length && Object.keys(spec.rooms).length && spec.steps?.length, 'Empty case: ' + name);
  const ids = new Set();
  for (const [key, job] of jobs) {
    schema(slug.test(key) && Object.hasOwn(spec.rooms, job.room) && job.send?.text && job.send.client_id && !ids.has(job.send.client_id), 'Invalid request: ' + key);
    ids.add(job.send.client_id);
    const members = spec.rooms[job.room].members || ['lead'];
    schema(members.length === Object.keys(job.fast_read || {}).length &&
      members.every(alias => job.fast_read[alias] === (alias === 'lead' ? 'main' : 'quiet')),
      'Lookup needs one lead and a quiet rule for each specialist in ' + name + '/' + key);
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
function executionScope(spec, args, entries) {
  const rows = Object.values(entries).flat().filter(r => r.case === spec.id &&
    (!r.mode || r.mode === args.mode || (r.mode === 'component' && args.mode === 'scripted')) &&
    (!r.subject || r.subject === args.bot) &&
    (args.mode !== 'live-bot' || !r.purposes || (r.purposes.length === args.purposes?.length && r.purposes.every(p => args.purposes.includes(p)))));
  const platform = args.platform?.trim().toLowerCase();
  const filterPlatform = row => !platform || String(row.platform || '').toLowerCase() === platform;
  if (platform) schema(supportsComponent(spec, platform) && (!rows.length || rows.some(filterPlatform)),
    spec.id + ' does not support --platform ' + platform);
  const candidates = rows.filter(filterPlatform);
  let variant = args.variant;
  if (variant) schema(candidates.some(r => r.variant === variant && (r.fault || null) === (args.fault || null)),
    'Unregistered variant or missing/mismatched --fault for ' + spec.id + ': ' + variant);
  else if (args.fault) variant = candidates.find(r => r.fault === args.fault)?.variant || args.fault;
  else if (candidates.length && candidates.every(r => r.variant)) {
    const variants = [...new Set(candidates.filter(r => !r.fault).map(r => r.variant))];
    schema(variants.length === 1, 'Select an explicit --variant for ' + spec.id);
    variant = variants[0];
  }
  const platforms = [...new Set(candidates.filter(r => !variant || r.variant === variant).map(r => r.platform?.toLowerCase()).filter(Boolean))];
  if (!platform && platforms.length > 1) schema(false, 'Select an explicit --platform for ' + spec.id);
  const inferred = spec.components?.includes('hub') ? 'relay' : spec.components?.includes('web') ? 'web' : undefined;
  const resolved = platform || platforms[0] || inferred;
  if (resolved) schema(supportsComponent(spec, resolved), 'Case lacks an actual component for platform ' + resolved);
  return { variant: variant || null, platform: resolved || null, fault: args.fault || null };
}
export function selected(args) {
  schema(Boolean(args.case) !== Boolean(args.suite), 'Select exactly one --case or --suite');
  schema(args.case || !(args.platform || args.variant || args.fault), 'Select one case when requesting a platform, variant or fault');
  const ids = args.case ? [args.case] : suites[args.suite];
  schema(Array.isArray(ids) && ids.length, 'Unknown or empty selection');
  const entries = args.mode ? readCoverage() : {};
  return ids.map(id => {
    const spec = scenario(id);
    if (args.mode) requireThat(!spec.modes || spec.modes.includes(args.mode), 'incomplete', id + ' cannot be scored in ' + args.mode);
    if (spec.components?.length && args.mode === 'live-bot') throw new ReplayError('incomplete', 'Component procedures use scripted model connections');
    if (args.mode === 'live-bot')
      schema(['global', 'lead', ...Object.keys(spec.bots || {})].includes(args.bot), 'Unknown live subject for ' + id + ': ' + args.bot);
    return args.mode ? { ...spec, selection: executionScope(spec, args, entries) } : spec;
  });
}
