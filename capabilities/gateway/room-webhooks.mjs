export const roomWebhookPath = /^\/api\/rooms\/([^/]+)\/webhooks(?:\/([^/]+)(?:\/(test|logs))?)?$/;

export function routeRoomWebhooks(webhooks, { method, match, params, args }) {
  const [, room, hook, action] = match;
  const roomId = decodeURIComponent(room);
  if (!hook) {
    if (method === 'GET') return { items: webhooks.listForRoom(roomId) };
    if (method === 'POST') return webhooks.create(roomId, args);
    return undefined;
  }
  const webhookId = decodeURIComponent(hook);
  if (!action && method === 'PATCH') return webhooks.update(roomId, webhookId, args);
  if (!action && method === 'DELETE') return webhooks.remove(roomId, webhookId);
  if (action === 'test' && method === 'POST') return webhooks.test(roomId, webhookId, args.payload);
  if (action === 'logs' && method === 'GET') {
    const limit = params.has('limit') ? Number(params.get('limit')) : 20;
    return webhooks.listLogs(roomId, webhookId, { limit });
  }
  return undefined;
}
