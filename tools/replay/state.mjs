import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import { ReplayError, requireThat } from './scenarios.mjs';

export class Run {
  constructor(spec, opt) {
    this.spec = spec;
    this.opt = opt;
    this.started = performance.now();
    this.deadline = this.started + opt.timeout * 1000;
    this.clock = new EventEmitter();
    this.generation = 0;
    this.rooms = {};
    this.bots = {};
    this.jobs = Object.entries(spec.jobs || {}).map(([alias, script]) => ({ alias, ...script, hits: new Map(), starts: [] }));
    this.trace = [];
    this.restart = spec.steps?.find(step => step.restart_at_receipt)?.restart_at_receipt;
    this.usage = [];
    this.clockOffsetMs = 0;
    this.businessNowMs = typeof spec.start_at_ms === 'number' && Number.isFinite(spec.start_at_ms) ? spec.start_at_ms : Date.now();
    this.evidenceRevisions = new Map();
  }
  now() { return this.businessNowMs + this.clockOffsetMs; }
  advanceClock(ms) {
    const delta = Number(ms);
    if (!Number.isFinite(delta) || delta < 0) return this.now();
    this.clockOffsetMs += Math.floor(delta);
    this.note('clock.advance', { delta_ms: Math.floor(delta), business_now_ms: this.now() });
    return this.now();
  }
  bumpEvidenceRevision(key) {
    const next = (this.evidenceRevisions.get(key) || 0) + 1;
    this.evidenceRevisions.set(key, next);
    this.note('evidence.revision', { key, revision: next });
    return next;
  }
  changed() { this.generation++; this.clock.emit('change'); }
  note(stage, facts = {}) {
    this.trace.push({ ms: Math.round(performance.now() - this.started), stage, ...facts });
    this.changed();
  }
  fail(error) { this.error ??= error; this.changed(); }
  live(bot, purpose) { return this.opt.mode === 'live-bot' && this.opt.bot === bot && this.opt.purposes.includes(purpose); }
  hit(job, stage, facts = {}) {
    const n = (job.hits.get(stage) || 0) + 1;
    job.hits.set(stage, n);
    requireThat(n === 1, 'behavior', 'Duplicate ' + stage + ' for ' + job.alias);
    this.note(stage, { alias: job.alias, ...facts });
  }
  async until(label, probe) {
    this.step = label;
    while (true) {
      if (this.error) throw this.error;
      const left = this.deadline - performance.now();
      if (left <= 0) throw new ReplayError(this.opt.mode === 'live-bot' ? 'incomplete' : 'behavior', 'Timed out waiting for ' + label);
      const gen = this.generation;
      const result = await probe();
      if (this.error) throw this.error;
      if (result) return result;
      if (gen !== this.generation) continue;
      // Some ledger writes have no stream notification. Poll their actual state as a backstop.
      await new Promise(resolve => {
        const done = () => { clearTimeout(timer); this.clock.off('change', done); resolve(); };
        const timer = setTimeout(done, Math.min(left, 400));
        this.clock.once('change', done);
      });
    }
  }
}
