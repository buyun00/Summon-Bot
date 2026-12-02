import { existsSync, readFileSync } from 'node:fs';
import { changedFiles } from './changed.mjs';
import { caseSources, names, scenario, requireThat } from './scenarios.mjs';

const index = JSON.parse(readFileSync(new URL('./selection-index.json', import.meta.url), 'utf8').replace(/^\uFEFF/, ''));
const mapping = new URL('./coverage.json', import.meta.url);
const catalog = new Map();
for (const area of index.areas) for (const topic of area.topics) for (const id of topic.targets)
  catalog.set(id, { area: area.area, behavior: topic.behavior, mode: area.verification, neighbors: [...(area.conditionalNeighbors || [])] });
for (const example of index.examples) for (const item of example.selection) for (const id of item.targets)
  catalog.get(id).neighbors.push(...(example.conditionalNeighbors || []));
const csv = value => [...new Set((value || '').split(',').map(s => s.trim()).filter(Boolean))];
const schema = (value, msg) => requireThat(value, 'scenario', msg);

export function coverage() {
  const entries = existsSync(mapping) ? JSON.parse(readFileSync(mapping, 'utf8').replace(/^\uFEFF/, '')) : {};
  schema(entries && typeof entries === 'object' && !Array.isArray(entries), 'Expected an object in coverage.json');
  for (const [id, rows] of Object.entries(entries)) {
    schema(catalog.has(id) && Array.isArray(rows), 'Unknown or malformed coverage target: ' + id);
    for (const r of rows) {
      schema(r && typeof r === 'object' && (!r.mode || Object.hasOwn(index.verificationTypes, r.mode)), 'Invalid verification mode for ' + id);
      if (r.case) schema(typeof r.case === 'string' && typeof r.evidence === 'string' && r.evidence.trim(), 'Missing observable evidence for ' + id);
      for (const k of ['prerequisites','purposes']) if (r[k] !== undefined)
        schema(Array.isArray(r[k]) && r[k].every(x => typeof x === 'string' && x.trim()), 'Invalid ' + k + ' for ' + id);
      if (r.fault) schema(r.case === 'report-lookup' && r.fault === 'missing-receipt-body' && r.expectedExit === 1, 'Invalid negative control for ' + id);
      if (r.expectedExit !== undefined) schema(r.expectedExit === 0 || (r.expectedExit === 1 && r.fault), 'Unqualified expected failure for ' + id);
    }
  }
  return entries;
}
function classify(row, mode, opt) {
  if (row.readiness === 'infrastructure-pending') return 'requires-infrastructure';
  if (!row.case) {
    if (row.readiness === 'recipe-defined' || mode === 'scripted') return 'requires-script';
    if (mode === 'live-bot') return 'requires-evaluation-script';
    return row.instructions || row.prerequisites?.length ? 'requires-environment' : 'uncovered';
  }
  if (!names.includes(row.case)) return 'case-unavailable';
  const spec = scenario(row.case);
  if (spec.modes && !spec.modes.includes(mode === 'component' ? 'scripted' : mode)) return 'unsupported-mode';
  if (mode === 'external' || (mode === 'component' && !spec.components?.length)) return 'requires-environment';
  if (mode === 'live-bot') {
    if (!row.subject || !row.purposes?.length) return 'unbound-subject';
    if (opt.mode !== 'live-bot' || opt.bot !== row.subject || !row.purposes.every(p => csv(opt.purposes).includes(p)) ||
        !opt.connection || !['max-calls','max-tokens','timeout'].every(k => Number.isSafeInteger(Number(opt[k])) && Number(opt[k]) > 0))
      return 'requires-live-configuration';
  }
  return 'ready';
}
function command(row, mode, opt) {
  const args = ['--case',row.case,'--mode',mode === 'component' ? 'scripted' : mode];
  if (row.fault) args.push('--fault',row.fault);
  if (row.variant) args.push('--variant',row.variant);
  if (row.platform) args.push('--platform',row.platform);
  if (mode === 'live-bot') {
    args.push('--bot',row.subject,'--purposes',row.purposes.join(','),'--connection',opt.connection);
    for (const k of ['max-calls','max-tokens','timeout']) args.push('--' + k,opt[k]);
  }
  return args;
}
export function plan(opt) {
  const entries = coverage(), direct = csv(opt.targets), extra = csv(opt.neighbors);
  schema(direct.length || opt.changed || opt.files || opt.base || opt['from-release'], 'Supply --targets, --changed, --files, --base or --from-release');
  for (const id of [...direct,...extra]) schema(catalog.has(id), 'Unknown target: ' + id);
  const suggested = direct.flatMap(from => catalog.get(from).neighbors.map(rule => ({ from, ...rule })));
  const selected = new Map(direct.map(id => [id, 'direct']));
  for (const id of extra) {
    if (selected.has(id)) continue;
    schema(suggested.some(rule => rule.targets.includes(id)), 'Target is not a conditional neighbor of a direct selection: ' + id);
    selected.set(id, 'conditional-neighbor');
  }
  const byCase = new Map(), byPath = new Map();
  for (const [id, variants] of Object.entries(entries)) for (const row of variants) {
    if (!row.case) continue;
    if (!byCase.has(row.case)) byCase.set(row.case, caseSources(row.case));
    for (const path of byCase.get(row.case)) {
      if (!byPath.has(path)) byPath.set(path, new Set());
      byPath.get(path).add(id);
    }
  }
  const changes = changedFiles(opt, byPath);
  const requestedVariants = csv(opt.variant);
  const platforms = csv(opt.platform).map(p => p.toLowerCase());
  const targets = [], commands = new Map();
  let incomplete = false;
  for (const [id, reason] of selected) {
    const { area, behavior, mode } = catalog.get(id);
    const reasons = reason === 'direct' ? [] : suggested.filter(rule => rule.targets.includes(id)).map(({ from, when }) => ({ from, when }));
    const candidates = (entries[id] || []).filter(row => (!row.mode || row.mode === mode) &&
      (!requestedVariants.length || requestedVariants.includes(row.variant)) &&
      (!platforms.length || (row.platform ? platforms.includes(String(row.platform).toLowerCase()) : mode !== 'component')) &&
      (mode !== 'live-bot' || !opt.bot || !row.subject || opt.bot === row.subject));
    const variants = candidates.map(row => {
      const status = classify(row, mode, opt);
      if (status === 'ready') {
        const argv = command(row, mode, opt), key = JSON.stringify(argv);
        if (!commands.has(key)) commands.set(key, { argv, targets: [], expected_exit: row.expectedExit || 0,
          ...(row.fault ? { expected_error: 'capture_missing' } : {}) });
        const ids = commands.get(key).targets;
        if (!ids.includes(id)) ids.push(id);
      } else incomplete = true;
      return { ...row, mode, status };
    });
    if (!variants.length) incomplete = true;
    targets.push({ id, area, behavior, mode, reason, conditions: reasons, status: variants.length ? 'mapped' : 'uncovered', variants });
  }
  const needsClassification = !targets.length && changes.files.some(f => f.status !== 'light-check');
  return {
    catalog_targets: catalog.size, planning_only: true, provider_http_attempts: 0, engine_starts: 0,
    changes, targets, conditional_neighbors: suggested, commands: [...commands.values()],
    light_check_only: !targets.length && !needsClassification,
    incomplete: incomplete || needsClassification,
  };
}
