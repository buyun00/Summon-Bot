// Both the desktop host and Relay serve the same browser module graph.
const scripts = [
  'secret-input/fields', 'secret-input/vault', 'secret-input/forms',
  'canvas-overview/state', 'canvas-overview/camera', 'canvas-overview/inspector',
  'canvas-overview/layout', 'canvas-overview/nodes', 'canvas-overview/tree',
  'models/state', 'models/quota', 'models/routing',
  'models/connections', 'models/engines', 'models/settings',
  'avatars/appearance', 'avatars/expressions', 'avatars/shapes', 'avatars/poses',
  'avatars/face-offset', 'avatars/rig', 'avatars/paint', 'avatars/bitmap',
  'avatars/motion',
  'app', 'hub', 'onboarding', 'secret-input', 'cache', 'avatars', 'motion', 'clients', 'usage', 'models',
  'model-icons', 'summon-brand', 'canvas-overview', 'webhooks',
  'app/actions/attention', 'app/actions/composer', 'app/actions/hub', 'app/actions/navigation',
  'app/actions/prompt', 'app/actions/room', 'app/actions/task', 'app/appearance', 'app/attachments',
  'app/attention', 'app/avatars', 'app/bot-editor', 'app/chat', 'app/client', 'app/commands',
  'app/composer', 'app/conversation-list', 'app/dispatch', 'app/dom', 'app/editor-events',
  'app/execution-drawer', 'app/execution-prompts', 'app/forms', 'app/hub-feed', 'app/identity',
  'app/inference-speed', 'app/input-size', 'app/markdown', 'app/media', 'app/menus', 'app/message-parts', 'app/messages', 'app/modals',
  'app/navigation', 'app/outbox', 'app/presence', 'app/profile', 'app/prompt-card', 'app/prompts',
  'app/reconcile', 'app/references', 'app/render', 'app/room-canvas/sdk', 'app/room-canvas/workbench-template', 'app/room-canvas/split-pane', 'app/room-canvas/sandbox-host',
  'app/room-data', 'app/room-details', 'app/room-editor',
  'app/scroll', 'app/send-message', 'app/session', 'app/settings', 'app/sidebar', 'app/state', 'app/sync',
  'app/timeline', 'app/viewport', 'app/wakeups', 'app/work-band', 'app/work-state',
];
const styles = [
  'style', 'group-chat', 'typography', 'summon-brand', 'motion', 'clients', 'usage', 'models',
  'cybercab', 'hub', 'onboarding', 'secret-input',
  'cybercab/messages', 'cybercab/composer', 'cybercab/activity', 'cybercab/profile-webhooks',
  'cybercab/goals', 'cybercab/editor', 'cybercab/panels', 'cybercab/media',
  'cybercab/folders', 'cybercab/responsive', 'cybercab/prompts', 'cybercab/group-draft',
  'cybercab/settings', 'cybercab/canvas', 'cybercab/inspector', 'cybercab/pending-reply',
  'cybercab/diagnostics', 'cybercab/hub', 'cybercab/work-panel', 'cybercab/inference-speed', 'cybercab/room-canvas',
  'onboarding/model', 'onboarding/engines', 'onboarding/bot', 'onboarding/controls',
];

export const frontendAssets = new Map([
  ['/', ['index.html', 'text/html']],
  ...scripts.map(name => ['/' + name + '.js', [name + '.js', 'text/javascript']]),
  ...styles.map(name => ['/' + name + '.css', [name + '.css', 'text/css']]),
  ['/icons/owner-paper-frame.png', ['icons/owner-paper-frame.png', 'image/png']],
  ['/icons/ai-brands.svg', ['icons/ai-brands.svg', 'image/svg+xml']],
  ['/icons/ai-brands-LICENSE.txt', ['icons/ai-brands-LICENSE.txt', 'text/plain']],
  ['/icons/icon-192.png', ['icons/icon-192.png', 'image/png']],
]);
