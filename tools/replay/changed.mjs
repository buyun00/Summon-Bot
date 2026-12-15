import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { requireThat } from './scenarios.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}
function revision(ref) {
  return git(['rev-parse','--verify','--end-of-options',ref + '^{commit}']).trim();
}
function paths(args) { return git(args).split('\0').filter(Boolean); }

// Paths suggest owning contracts. Only an explicit behavior selection enters the execution plan.
const hints = [
  [/^(?:capabilities\/platform\/task-(?:activity|events|gates|lifecycle|observer|plan|records|update|watchdog)|tools\/contracts\/task-(?:fixture|(?:manager|runtime)\.test))\.mjs$/, ['06.01','06.03','06.05','06.06','21.01','21.02','21.03','21.12']],
  [/^(?:capabilities\/gateway\/(?:activity|room)-routes|tools\/contracts\/gateway-(?:routes|resources|services)\.test)\.mjs$/, ['03.09','06.05','21.01','21.04','21.05','21.06']],
  [/^capabilities\/gateway\/bot-routes\.mjs$/, ['01.05','02.01','02.02','02.03']],
  [/^(?:capabilities\/gateway\/profile-routes|tools\/contracts\/gateway-storage\.test)\.mjs$/, ['01.03','01.04','21.06']],
  [/^(?:capabilities\/gateway\/file-routes|tools\/contracts\/gateway-resources\.test)\.mjs$/, ['10.01','10.04','10.05','10.06']],
  [/^(?:capabilities\/gateway\/model-routes|tools\/contracts\/(?:gateway-services\.test|model-(?:fixture|(?:access|routing|service)\.test)))\.mjs$/, ['05.01','05.02','05.03','05.08','21.09']],
  [/^capabilities\/models\/(?:vision|recommendation|routing|connection-settings|directory)\.mjs$/, ['21.06','21.07','21.08','21.09']],
  [/^capabilities\/models\/account-usage\.mjs$/, ['20.03','21.11']],
  [/^(?:web\/backend\/frontend-assets|tools\/contracts\/web-assets\.test)\.mjs$/, ['16.04','17.04','18.01']],
  [/^tools\/contracts\/web-(?:page|(?:actions|chat|composer|session|settings|work)\.test)\.mjs$/, ['18.01','18.02','18.04','18.09']],
  [/^bot\/src\/agent\/(?:engine|usage|provider)\.mjs$/, ['05.09','21.06','21.07','21.08']],
  [/^capabilities\/memory\//, ['09.01','09.02','21.06','21.08','22.06']],
  [/^tools\/replay\/(?:components|component-host)\.mjs$/, ['16.01','17.02','17.05','17.06']],
  [/^tools\/replay\/(?:Dockerfile(?:\.dockerignore)?|cases\/suites\.yaml)$|^\.github\/workflows\/replay\.yml$/, ['08.01','21.01','21.02','21.03','21.04','21.05','21.06','21.07','21.08','21.09','21.13']],
  [/^capabilities\/platform\/(?:tasks|tool-execution|execution-lifecycle)\.mjs$/, ['21.01','21.02','21.03','21.12']],
  [/^capabilities\/platform\/(?:platform|executions)\.mjs$/, ['21.01','21.03','21.04','21.05','21.11']],
  [/^capabilities\/platform\/cognition-store\.mjs$/, ['21.02','21.04','21.05','21.06','21.13','22.06']],
  [/^capabilities\/platform\/(?:cognition-resolver|session-work)\.mjs$|^capabilities\/services\/summon-cognition-query\.mjs$/, ['21.02','21.03','22.01','22.02']],
  [/^capabilities\/services\/exec-runner\.mjs$|^bundled-engines\/[^/]+\/bridge\.mjs$/, ['07.06','07.07','08.01','21.03','21.11']],
  [/^capabilities\/platform\/(?:attention-field|attention-scheduler|resources)\.mjs$/, ['21.04','21.06','21.10','21.11','22.05']],
  [/^capabilities\/platform\/activation-nerves\.mjs$/, ['21.05','21.10','23.01']],
  [/^capabilities\/(?:gateway\/(?:index|api)|platform\/contract|chatroom\/service)\.mjs$/, ['21.01','21.04','21.05','21.06']],
  [/^bot\/src\/runtime\/(?:reflection-runtime|pulse-glance|bot)\.mjs$/, ['21.06','21.10','21.12','22.05','22.06']],
  [/^bot\/src\/runtime\/task-observer\.mjs$/, ['21.07','21.06']],
  [/^bot\/src\/runtime\/room-dreamer\.mjs$/, ['21.06','21.08','22.04']],
  [/^bot\/src\/context\/(?:prompt-context|projection|living-memory)\.mjs$/, ['21.06','21.08','22.01','22.06']],
  [/^capabilities\/(?:models\/service|shared\/vision-(?:probe|cache))\.mjs$|^bot\/src\/(?:agent\/(?:connections|provider|model)|runtime\/fast-read.*)\.mjs$/, ['21.09','21.07','21.08','21.06']],
  [/^capabilities\/(?:services\/(?:secrets|secret-broker|vault-crypto)|shared\/redaction)\.mjs$/, ['21.14']],
  [/^web\/frontend\/app(?:\/[\w/-]+)?\.js$|^ios\/Summon\/(?:Views\/(?:ChatView|DetailsViews)|Store\/SummonStore|Models\/SummonModels)\.swift$|^android\/.*\/(?:Store|ChatScreen|DetailsScreens|Models)\.kt$/, ['21.01','21.04','21.05','23.01']],
  [/^tools\/replay\/(?:vision-fixture|server|world|gateway|gateway-client|protocol|scripted-model|scripted-background|procedure|engine|observe|container|state)\.mjs$/, ['08.01','21.03','21.06','21.07','21.08','21.09']],
  [/^bundled-bots\/eggbot\//, ['09.08','14.01','14.02','14.03']],
  [/^bundled-bots\/|^bundled-skills\//, ['09.08']],
  [/^capabilities\/bot-management\//, ['01.05','02.01','02.02','02.03']],
  [/^capabilities\/chatroom\//, ['02.02','03.01','03.02','03.03','03.04','03.05']],
  [/^capabilities\/chatroom\/service\.mjs$/, ['03.09']],
  [/^capabilities\/gateway\/api\.mjs$/, ['03.09','06.05']],
  [/^(?:capabilities\/gateway\/idea-actions|tools\/contracts\/gateway-ideas\.test)\.mjs$/, ['21.06']],
  [/^(?:capabilities\/gateway\/card-actions|tools\/contracts\/gateway-cards\.test)\.mjs$/, ['21.04','21.05','21.06']],
  [/^capabilities\/gateway\/index\.mjs$/, ['16.04']],
  [/^bot\/src\/runtime\/fast-read|^bot\/src\/storage\/inbox\.mjs$/, ['04.01','04.02','04.03']],
  [/^bot\/src\/runtime\/session-input\.mjs$/, ['07.06']],
  [/^bot\/src\/runtime\/task-observer/, ['06.07','06.08','15.05']],
  [/^bot\/src\/runtime\/room-dreamer/, ['09.01','09.02','09.03','15.06']],
  [/^bot\/src\/context\/|^capabilities\/(?:knowledge|skills)\//, ['09.01','09.02','09.03','09.08']],
  [/^bot\/src\/agent\/provider/, ['05.04','05.05','05.06','05.08','05.09']],
  [/^capabilities\/models\/|^bot\/src\/agent\/(?:connections|model)\./, ['05.01','05.02','05.03','05.08']],
  [/^(?:capabilities\/models\/quota-summary|tools\/contracts\/model-quota\.test)\.mjs$/, ['20.03','21.11']],
  [/^capabilities\/platform\/host-settings\.mjs$/, ['01.03','01.04']],
  [/^capabilities\/platform\/tasks/, ['06.01','06.03','06.05','06.06']],
  [/^(?:capabilities\/platform\/task-(?:work-summary|display)|tools\/contracts\/task-work-summary\.test)\.mjs$/, ['06.03','06.05','06.06','18.09','21.07']],
  [/^capabilities\/engines\/|^bundled-engines\//, ['07.01','07.03','07.04','07.05','07.09']],
  [/^capabilities\/filesystem\//, ['10.01','10.04','10.05','10.06']],
  [/^(?:capabilities\/(?:platform\/webhooks|gateway\/room-webhooks)\.mjs|web\/frontend\/webhooks\.js|tools\/contracts\/(?:gateway|web)-webhooks\.test\.mjs)$/, ['11.01','11.02','11.03','11.04']],
  [/^capabilities\/platform\/delivery\.mjs$/, ['11.05','11.06','11.07','11.08']],
  [/^capabilities\/services\/update-releases\.mjs$/, ['19.01','19.08']],
  [/^web\/backend\/relay-connector|^relay\//, ['17.04','17.05','17.06']],
  [/^web\/backend\/relay-connector\.mjs$/, ['17.01','18.05']],
  [/^web\/backend\/(?:release-meta|releases)\.mjs$/, ['19.01']],
  [/^web\/backend\//, ['16.01','16.04','16.05']],
  [/^web\/frontend\//, ['18.01','18.02','18.04']],
  [/^web\/frontend\/(?:app(?:\/[\w/-]+)?\.js|(?:cybercab|group-chat)\.css)$/, ['18.09']],
  [/^web\/frontend\/(?:hub|secret-input)\.js$/, ['17.01','18.05']],
  [/^web\/frontend\/clients\.js$/, ['19.01','19.04']],
  [/^android\//, ['18.01','18.03','18.04','18.08','18.10']],
  [/^android\/app\/src\/main\/java\/org\/lin0\/relay\/(?:Api|Models|Store)\.kt$/, ['17.01','18.05']],
  [/^android\/app\/src\/main\/java\/org\/lin0\/relay\/(?:ChatScreen|Store)\.kt$/, ['18.09']],
  [/^android\/app\/src\/main\/java\/org\/lin0\/relay\/AppUpdates\.kt$/, ['19.01']],
  [/^ios\//, ['18.01','18.03','18.04','18.07']],
  [/^ios\/Summon\/(?:Networking\/SummonAPIClient|Store\/SummonStore|Models\/SummonModels)\.swift$/, ['17.01','18.05']],
  [/^ios\/Summon\/(?:Views\/ChatView|Store\/SummonStore)\.swift$/, ['18.09']],
  [/^ios\/Summon\/Views\/ResourcesView\.swift$/, ['19.04']],
  [/^desktop-tauri\//, ['18.05','18.06','19.08']],
  [/^desktop-tauri\/bridge\.js$/, ['18.03']],
  [/^desktop-tauri\/src-tauri\/src\/lib\.rs$/, ['18.03','19.01']],
  [/^release\.json$/, ['19.01','19.02','19.04']],
  [/^scripts\/release\/github\.mjs$|^\.github\/workflows\/client-releases\.yml$/, ['19.02']],
  [/^scripts\/ios\/ci-(?:signing|testflight)\.py$/, ['19.04']],
  [/^\.github\/workflows\/(?:client-releases|ios-testflight)|^scripts\/.*(?:release|install|update)/, ['19.01','19.03','19.04','19.08']],
];
export function changedFiles(opt, caseTargets) {
  requireThat(!(opt.base && opt['from-release']) && (!opt.head || opt.base || opt['from-release']), 'scenario', 'Choose --base or --from-release with an optional --head');
  let files = [], source = 'explicit';
  if (opt.base || opt['from-release']) {
    const head = revision(opt.head || 'HEAD'), from = revision(opt.base || opt['from-release']);
    const start = opt.base ? git(['merge-base', from, head]).trim() : from;
    files = paths(['diff','--name-only','-z','--no-renames',start,head,'--']);
    source = { start, head, comparison: opt.base ? 'merge-base' : 'release' };
  } else if (opt.changed) {
    files = [...paths(['diff','--cached','--name-only','-z','--no-renames','--']),
      ...paths(['diff','--name-only','-z','--no-renames','--']), ...paths(['ls-files','--others','--exclude-standard','-z','--'])];
    source = 'worktree';
  }
  if (opt.files) files.push(...opt.files.split(',').map(s => s.trim()).filter(Boolean));
  return { source, files: [...new Set(files)].sort().map(path => {
    const norm = path.replaceAll('\\','/').replace(/^\.\//, '');
    const ids = caseTargets.get(norm);
    if (ids?.size) return { path, status: 'candidates', targets: [...ids].sort(), source: 'coverage' };
    if (/^bundled-engines\/[^/]+\/guide\.md$/.test(norm))
      return { path, status: 'candidates', targets: ['01.06'] };
    if (!/^(bundled-bots|bundled-skills)\//.test(norm) && /(?:\.md$|^(docs\/|LICENSE(?:\.|$)))/i.test(norm))
      return { path, status: 'light-check' };
    const matches = hints.filter(([pattern]) => pattern.test(norm)).flatMap(([, ids]) => ids);
    return matches.length ? { path, status: 'candidates', targets: [...new Set(matches)] } : { path, status: 'needs-classification' };
  }) };
}
