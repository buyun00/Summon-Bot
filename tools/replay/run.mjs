import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { names, suites, scenario, selected, requireThat } from './scenarios.mjs';
import { options } from './options.mjs';
import { coverage, plan } from './selection.mjs';
import { runDockerCases } from './launch-result.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const args = process.argv.slice(2);
const help = 'npm run summon:replay -- --list | --check | --plan (--scenarios R01,R08|all | --targets ID,... [--neighbors ID,...] | --changed | --base REF | --from-release REF) [--variant NAME] [--platform NAME] | (--case ID | --suite release|proactive|background|all) --mode scripted | --case ID --mode live-bot --bot SUBJECT --purposes PURPOSES --connection ID --max-calls N --max-tokens N --timeout SECONDS';
function docker(args, extraEnv = {}) {
  const run = spawnSync('docker', args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...extraEnv } });
  if (run.error) throw new Error('Docker on a disposable Linux runner is required: ' + run.error.message);
  return run.status ?? 2;
}
function must(args) {
  if (docker(args) !== 0) throw new Error('Docker ' + args[0] + ' failed');
}
async function launch(opt, expected) {
  const run = 'summon-replay-' + randomUUID();
  const image = run + ':case';
  const volume = run + '-egress';
  const sidecar = run + '-tls';
  const limits = ['--read-only','--security-opt','no-new-privileges','--pids-limit','256','--cap-drop','ALL'];
  const runner = ['--rm','--init','--network','none',...limits,'--tmpfs','/tmp:rw,nosuid,nodev,mode=1777,size=512m',
    ...['SETUID','SETGID','KILL','CHOWN','DAC_OVERRIDE'].flatMap(cap => ['--cap-add',cap])];
  const live = opt.mode === 'live-bot';
  let extra = {}, hasImage = false, hasVolume = false, hasSidecar = false;
  try {
    let provider;
    if (live) {
      const file = process.env.SUMMON_REPLAY_CONNECTIONS;
      requireThat(file, 'scenario', 'SUMMON_REPLAY_CONNECTIONS must name a connection manifest');
      const conf = JSON.parse(readFileSync(file, 'utf8'))[opt.connection];
      requireThat(conf?.model && conf.baseUrl && conf.apiKeyEnv && process.env[conf.apiKeyEnv], 'scenario', 'Selected connection or its explicit key is missing');
      provider = new URL(conf.baseUrl);
      requireThat(provider.protocol === 'https:' && !provider.username && !provider.password && !provider.search && !provider.hash && /^[a-z0-9.-]+$/i.test(provider.hostname), 'scenario', 'Use an HTTPS provider URL with a DNS hostname');
      extra = { SUMMON_REPLAY_KEY: process.env[conf.apiKeyEnv], SUMMON_REPLAY_PROVIDER: JSON.stringify({ baseUrl: provider.href, model: conf.model }) };
      runner.push('--env','SUMMON_REPLAY_KEY','--env','SUMMON_REPLAY_PROVIDER','--cap-add','NET_BIND_SERVICE',
        '--add-host',provider.hostname + ':127.0.0.1','--mount','type=volume,src=' + volume + ',dst=/egress,readonly');
    }
    must(['build','-q','-t',image,'-f','tools/replay/Dockerfile','.']);
    hasImage = true;
    if (live) {
      must(['volume','create',volume]); hasVolume = true;
      must(['run','-d','--name',sidecar,...limits,'--mount','type=volume,src=' + volume + ',dst=/egress',
        '--entrypoint','node',image,'tools/replay/egress.mjs',provider.hostname,provider.port || '443']);
      hasSidecar = true;
    }
    return await runDockerCases(['run',...runner,image,...args], { cwd: root, env: { ...process.env, ...extra } }, expected, opt.mode);
  } finally {
    if (hasSidecar) docker(['rm','-f',sidecar]);
    if (hasVolume) docker(['volume','rm',volume]);
    if (hasImage) docker(['image','rm',image]);
  }
}
try {
  const opt = options(args);
  if (opt.help) console.log(help);
  else if (opt.list) console.log(JSON.stringify({ cases: names, suites }, null, 2));
  else if (opt.plan) {
    const report = plan(opt);
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = report.incomplete ? 2 : 0;
  }
  else if (opt.check) {
    coverage();
    for (const name of names) scenario(name);
    for (const suite of Object.keys(suites)) selected({ suite, mode: 'scripted' });
    console.log('Validated ' + names.length + ' YAML cases and ' + Object.keys(suites).length + ' suite(s).');
  } else {
    const cases = selected(opt);
    process.exitCode = await launch(opt, cases.map(spec => spec.id));
  }
} catch (error) { console.error(error.message); process.exitCode = 2; }
