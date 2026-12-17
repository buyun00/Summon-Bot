import { facts, tool } from '../protocol.mjs';
import { requireThat } from '../scenarios.mjs';
import { roomHistory, routeInputs, say, toolResult } from './room-inputs.mjs';

const path = 'docs/checklist.md';
const ref = id => ({ kind: 'workspace', id });
const question = '从群文档里的校样清单读取校样编号。';

export async function scriptModel(run, { bot, purpose, request }) {
  if (bot !== 'lead') return;
  if (purpose === 'fast_read') return routeInputs(run, request, m => m.senderId === 'user' && m.content === question);
  if (purpose !== 'conversation') return;
  const { desk } = run.rooms;
  if (!run.readId) {
    const input = facts(request.messages);
    const index = input.findLast(item => item.type === 'room_workspace_docs');
    const mounts = input.findLast(item => item.type === 'room_workspaces');
    requireThat(mounts?.room?.id === desk.id && mounts.room_workspace?.id === desk.roomWorkspaceId &&
      mounts.attached_workspaces.length === 0, 'behavior', 'Detached projects remained in the room context');
    requireThat(index?.workspace_id === desk.roomWorkspaceId && index.docs?.length === 1 &&
      index.docs[0].title === '校样清单' && index.docs[0].path === path && !JSON.stringify(index).includes('DOC-927'),
      'behavior', 'Expected a scoped room document index without the body');
    const read = tool('read', { ref: ref(index.workspace_id), path: index.docs[0].path }, request);
    run.readId = read.callId;
    return read;
  }
  const body = toolResult(request, run.readId, 'read');
  const code = body.match(/校样编号 (DOC-\d+)/u)?.[1];
  requireThat(code, 'behavior', 'The indexed file did not yield a proof number');
  return say(request, '校样编号 ' + code);
}

export async function execute(run, { expect, http, until }) {
  const { api, rooms: { desk, other } } = run;
  const url = '/rooms/' + desk.id;
  const current = async () => (await api.get(url)).room;
  async function attach(ids) {
    const { revision } = await current();
    await api.request(url, 'PATCH', { revision, attached_workspaces: ids });
    return current();
  }
  const attached = await attach([desk.workspaceId, other.workspaceId, desk.workspaceId]);
  expect('24.01 the room keeps its own workspace and deduplicates ordered projects without broadening access',
    attached.room_workspace.id === desk.roomWorkspaceId && desk.roomWorkspaceId !== other.roomWorkspaceId &&
    attached.attached_workspaces.length === 2 && attached.attached_workspaces[0].id === desk.workspaceId &&
    !attached.attached_workspaces[0].write && attached.attached_workspaces[1].id === other.workspaceId &&
    attached.attached_workspaces[1].write);
  const copy = (from, sourcePath, to, destPath) => http('POST', '/platform/save_file', { arguments: {
    space: ref(to), path: destPath, content_or_source: { source: ref(from), path: sourcePath },
  } });
  const read = (id, name) => api.get('/workspaces/' + encodeURIComponent(id) + '?path=' + encodeURIComponent(name));
  const copied = await copy(desk.workspaceId, 'draft.md', desk.roomWorkspaceId, path);
  expect('24.01 a direct copy from the read-only project lands in the writable room',
    copied.status === 200 && copied.body.result?.ref?.id === desk.roomWorkspaceId &&
    (await read(desk.roomWorkspaceId, path)).content === desk.files['draft.md'], { status: copied.status, code: copied.body.code });
  const rejected = await copy(desk.roomWorkspaceId, path, desk.workspaceId, 'draft.md');
  expect('24.01 copying back cannot overwrite the read-only original',
    rejected.status === 403 && rejected.body.code === 'workspace_forbidden' &&
    (await read(desk.workspaceId, 'draft.md')).content === desk.files['draft.md']);
  const detached = await attach([]);
  expect('24.01 detaching all projects keeps the same room and document',
    detached.attached_workspaces.length === 0 && detached.room_workspace.id === desk.roomWorkspaceId &&
    (await read(desk.roomWorkspaceId, path)).content === desk.files['draft.md']);
  const source = await api.post(url + '/messages', { clientId: 'lookup-index', text: question });
  const reply = await until('lead reads the indexed document and sends its code', async () =>
    (await roomHistory(api, desk.id)).find(m => m.senderId === run.bots.lead && m.content === '校样编号 DOC-927'));
  const call = await api.get('/calls/' + encodeURIComponent(reply.callId));
  expect('24.01 the read and reply belong to the source room and the adjacent room has no delivery',
    run.readId && call.source_event_ids?.includes(source.message.id) &&
    !(await roomHistory(api, other.id)).some(m => m.content?.includes('DOC-927')));
}
