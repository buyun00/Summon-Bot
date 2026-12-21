import { chmod, chown, cp, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { requireThat } from './scenarios.mjs';

const purposes = ['fast_read','conversation','pi_session','reflection'];
const uid = 1000;
async function directory(path) {
  await mkdir(path, { recursive: true });
  await chown(path, uid, uid);
}
async function ownedFile(path, contents) {
  await writeFile(path, contents, { mode: 0o600 });
  await chown(path, uid, uid);
}
export async function prepare(run, root, server) {
  const data = join(root, 'data');
  // Root owns the runner, scenario definitions and expectations. Gateway gets a clean uid and home.
  await chmod(root, 0o711);
  for (const name of ['data','home','tmp','projects']) await directory(join(root, name));
  const config = join(data, 'config');
  await directory(config);
  const connections = [], routing = {};
  const script = (alias, purpose) => {
    const id = alias + '-' + purpose;
    connections.push({ id, kind: 'api', provider: 'openai-compatible', api: 'openai-completions', name: id, model: 'script-model',
      baseUrl: server.base + '/' + alias + '/' + purpose + '/v1', allowNoKey: true, reasoning: false, maxTokens: 4096 });
    return id;
  };
  for (const purpose of [...purposes, 'task_observer']) routing[purpose] = { connection_id: script('global', purpose), model: 'script-model', thinking_level: null };
  script('global', 'room_dream');
  script('global', 'gate');
  const live = run.opt.mode === 'live-bot';
  if (live) {
    const provider = JSON.parse(process.env.SUMMON_REPLAY_PROVIDER);
    requireThat(process.env.SUMMON_REPLAY_KEY, 'scenario', 'Live credential unavailable');
    connections.push({ id: run.opt.connection, kind: 'api', name: run.opt.connection, provider: 'openai-compatible', api: 'openai-completions',
      ...provider });
    if (run.opt.bot === 'global') {
      const role = run.live('global', 'reflection') ? 'reflection' : 'task_observer';
      routing[role] = { connection_id: run.opt.connection, model: provider.model, thinking_level: null };
    }
    await ownedFile(join(config, 'model-credentials.json'), JSON.stringify({ [run.opt.connection]: { type: 'api_key', key: process.env.SUMMON_REPLAY_KEY } }));
  }
  run.bindings = {};
  run.observerBinding = routing.task_observer.connection_id;
  run.globalBindings = Object.fromEntries([...purposes,'task_observer','room_dream','gate'].map(p => [p, run.live('global',p) ? run.opt.connection : 'global-' + p]));
  for (const alias of ['lead', ...Object.keys(run.spec.bots || {})]) {
    const entries = {};
    for (const purpose of purposes) entries[purpose] = { connection_id: run.live(alias, purpose) ? run.opt.connection : script(alias, purpose) };
    run.bindings[alias] = entries;
  }
  requireThat(new Set(connections.map(c => c.id)).size === connections.length, 'scenario', 'Live connection id collides with script connection');
  await ownedFile(join(config, 'model-connections.json'), JSON.stringify({ schemaVersion: 3, workStyle: 'balanced', activeId: 'global-conversation',
    roleRouting: routing, engineRouting: { codex: { standard: { model: 'script-engine' } } },
    autoConfig: { customized: true }, connections }));
  const engine = join(data, 'engines', 'codex');
  await cp('/opt/summon/bundled-engines/codex', engine, { recursive: true });
  const original = JSON.parse(await readFile(join(engine, 'engine.json'), 'utf8'));
  await writeFile(join(engine, 'engine.json'), JSON.stringify({ ...original, script: 'replay-engine.mjs', command: null }));
  await copyFile(new URL('./engine.mjs', import.meta.url), join(engine, 'replay-engine.mjs'));
  await ownedFile(join(config, 'replay-engine-control.json'), JSON.stringify(server.control));
  await chown(join(data, 'engines'), uid, uid);
  for (const [alias, room] of Object.entries(run.spec.rooms)) {
    const path = join(root, 'projects', room.workspace);
    await directory(path);
    for (const [name, text] of Object.entries(room.files || {})) {
      let parent = path;
      for (const part of name.split('/').slice(0, -1)) { parent = join(parent, part); await directory(parent); }
      await ownedFile(join(path, name), text);
    }
    run.rooms[alias] = { ...room, path };
  }
}
export async function setup(run) {
  const { api } = run;
  const { bots } = await api.get('/state');
  const leads = bots.filter(b => b.role_id === 'group-lead');
  requireThat(leads.length === 1, 'behavior', 'Expected one Summon lead on first boot, found ' + leads.length);
  run.bots.lead = leads[0].id;
  for (const [alias, fixture] of Object.entries(run.spec.bots || {})) {
    const bot = await api.post('/bots', { name: fixture.name, public_duty: fixture.public_duty, instructions: fixture.instructions });
    requireThat(bot.id, 'scenario', 'Could not create specialist ' + alias);
    run.bots[alias] = bot.id;
    run.note('bot.ready', { alias, bot: bot.id });
  }
  for (const [alias, id] of Object.entries(run.bots)) {
    const path = '/bots/' + encodeURIComponent(id);
    const current = await api.get(path);
    const updated = await api.request(path, 'PATCH', { revision: current.revision, model: { mode: 'custom',
      connection_id: 'global-conversation', purposes: run.bindings[alias] } });
    for (const [purpose, binding] of Object.entries(run.bindings[alias])) {
      requireThat(updated.effective_models?.[purpose]?.connection_id === binding.connection_id, 'scenario', alias + '/' + purpose + ' binding mismatch');
    }
    requireThat(updated.effective_models.task_observer?.connection_id === run.observerBinding, 'scenario', 'Observer binding mismatch');
  }
  const engine = await api.request('/engines/codex','PATCH',{ enabled: true });
  requireThat(engine.available && engine.script === 'replay-engine.mjs' && !engine.detected_path, 'scenario', 'Scripted Codex bridge is unavailable or resolves a host CLI');
  for (const room of Object.values(run.rooms)) {
    room.workspaceId = (await api.post('/workspaces', { name: room.workspace, path: room.path, write: room.write })).id;
    const members = (room.members || ['lead']).map(alias => run.bots[alias]);
    const created = await api.post('/rooms', { mode: 'group', members, lead_bot: run.bots.lead,
      title: room.title, attached_workspaces: [room.workspaceId], skip_welcome: true });
    room.id = created.id;
    const saved = (await api.get('/rooms/' + encodeURIComponent(room.id))).room;
    room.roomWorkspaceId = saved.room_workspace?.id;
    room.roomWorkspacePath = saved.room_workspace?.path;
    requireThat(room.roomWorkspaceId && room.roomWorkspaceId !== room.workspaceId && saved.room_workspace.write &&
      saved.attached_workspaces?.length === 1 && saved.attached_workspaces[0].id === room.workspaceId &&
      saved.attached_workspaces[0].write === room.write, 'behavior', 'Wrong room or attached workspace for ' + room.title);
    run.note('room.ready', { room: room.id, room_workspace: room.roomWorkspaceId, attached: room.workspaceId });
  }
  console.log('Bindings', JSON.stringify({ ...run.bindings, global: run.globalBindings }));
}
