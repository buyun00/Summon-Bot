import { parseArgs } from 'node:util';
import { requireThat } from './scenarios.mjs';

export function options(argv) {
  const planOnly = ['targets','neighbors','files','base','head','from-release'];
  const strings = ['case','suite','mode','bot','purposes','connection','max-calls','max-tokens','timeout','fault','variant','platform',...planOnly];
  const { values } = parseArgs({ args: argv, options: {
    ...Object.fromEntries(strings.map(key => [key, { type: 'string' }])),
    list: { type: 'boolean' }, check: { type: 'boolean' }, help: { type: 'boolean' }, plan: { type: 'boolean' }, changed: { type: 'boolean' },
  } });
  const mode = values.mode || 'scripted';
  const positive = (value, key) => {
    const n = Number(value);
    requireThat(Number.isSafeInteger(n) && n > 0, 'scenario', 'Supply a positive --' + key);
    return n;
  };
  requireThat(['scripted','live-bot'].includes(mode), 'scenario', 'Unknown mode: ' + mode);
  if (values.plan) {
    requireThat(!values.case && !values.suite && !values.fault && !values.list && !values.check, 'scenario', 'Plan target IDs separately from case execution');
    return { ...values, mode };
  }
  requireThat(!values.changed && !planOnly.some(key => values[key] !== undefined), 'scenario', 'Use --plan with selection inputs');
  const live = mode === 'live-bot';
  if (live) {
    requireThat(values.case && /^[a-z][a-z0-9-]*$/.test(values.bot || '') && /^[a-zA-Z0-9_-]+$/.test(values.connection || ''), 'scenario', 'Live mode needs --case, --bot and --connection');
    requireThat(!values.fault, 'scenario', 'Fault injection requires scripted mode');
  } else {
    for (const key of ['bot','purposes','connection','max-calls','max-tokens'])
      requireThat(!values[key], 'scenario', '--' + key + ' requires live-bot mode');
  }
  const purposes = live ? (values.purposes || 'fast_read,conversation').split(',') : [];
  requireThat(new Set(purposes).size === purposes.length && purposes.every(p => ['conversation','fast_read','pi_session'].includes(p)), 'scenario', 'Invalid --purposes');
  if (values.fault) requireThat(values.fault === 'missing-receipt-body' && values.case === 'report-lookup', 'scenario', 'Use --fault missing-receipt-body with --case report-lookup');
  return { ...values, mode, purposes, timeout: positive(values.timeout ?? (live ? undefined : 90), 'timeout'),
    maxCalls: live ? positive(values['max-calls'], 'max-calls') : 0,
    maxTokens: live ? positive(values['max-tokens'], 'max-tokens') : 0 };
}
