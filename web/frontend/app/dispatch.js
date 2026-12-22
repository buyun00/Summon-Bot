import { attentionActions } from './actions/attention.js';
import { composerActions, mediaActions } from './actions/composer.js';
import { hubActions } from './actions/hub.js';
import { homeActions, navigationActions } from './actions/navigation.js';
import { promptActions } from './actions/prompt.js';
import { botActions, resourcesActions, roomActions } from './actions/room.js';
import { taskActions } from './actions/task.js';
import { handleAvatarAction } from './avatars.js';
import { api, loadCurrent, openModal, refresh, render, toast } from './commands.js';
import { speedActions } from './inference-speed.js';
import { canvasActions } from './room-canvas/sandbox-host.js';
import { webhookControls } from './room-details.js';
import { renderModelsView } from './settings.js';
import { ui } from './state.js';

const commands = new Map(Object.entries({
  ...navigationActions,
  ...homeActions,
  ...roomActions,
  ...mediaActions,
  ...attentionActions,
  ...hubActions,
  ...composerActions,
  ...taskActions,
  ...botActions,
  ...resourcesActions,
  ...promptActions,
  ...speedActions,
  ...canvasActions,
}));

export async function act(action, element) {
  const { id, kind, workspaceId, path: refPath } = element.dataset;
  const ref = kind === 'workspace_file' ? { kind, workspace_id: workspaceId, path: refPath } : { kind, id };
  if (action.startsWith('usage-')) return globalThis.SummonUsage.act(action,element,api,render);
  if (action.startsWith('models-')) return globalThis.SummonModels.act(action, element, { api, render: renderModelsView, toast, refresh });
  const webhookAction = webhookControls.action(action);
  if (webhookAction) return webhookAction(element.dataset, {
    roomId: ui.roomId, items: ui.roomWebhooks, api, openModal, toast, loadCurrent, render,
  });
  if (action === 'edit-avatar' || action.startsWith('avatar-')) return handleAvatarAction(action, element);
  return commands.get(action)?.({ action, element, id, kind, ref });
}
