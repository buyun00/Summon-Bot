import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { reject } from './contract.mjs';

export async function localWebBridge(dataRoot) {
  let deployment;
  try { deployment = JSON.parse(await readFile(join(dataRoot, 'config', 'deployment.json'), 'utf8')); }
  catch { reject('hub_unavailable', 'Local deployment configuration is unavailable', 503); }
  const accessToken = deployment?.web?.accessToken;
  if (!accessToken) reject('hub_unavailable', 'Local web access token is unavailable', 503);
  let baseUrl = `http://${deployment?.web?.host || '127.0.0.1'}:${deployment?.web?.port || 8787}`;
  try {
    const run = JSON.parse(await readFile(join(dataRoot, 'web', 'run', 'current.json'), 'utf8'));
    if (run?.url) baseUrl = run.url;
  } catch {}
  return { baseUrl, accessToken };
}

export async function manageHub({ baseUrl, accessToken }, args) {
  const request = async (method, path, body) => {
    const res = await fetch(new URL(path, baseUrl), {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    }).catch(error => {
      reject('hub_unreachable', `无法连接本机 Web 中枢服务：${error.message}`, 502);
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) reject(data.code || 'hub_error', data.error || `中枢操作失败（HTTP ${res.status}）`, res.status);
    return data;
  };
  const action = args.action;
  if (action === 'status') {
    const [me, nodesResp] = await Promise.all([
      request('GET', '/hub/auth/me'),
      request('GET', '/hub/nodes').catch(() => ({ nodes: [] })),
    ]);
    return {
      action: 'status',
      mode: me.mode || 'local',
      hubUrl: me.hubUrl || null,
      authenticated: Boolean(me.authenticated ?? me.user),
      hubConnected: Boolean(me.hubConnected),
      hubError: me.hubError || '',
      localNodeId: me.localNodeId || null,
      localNodeName: me.localNodeName || '',
      user: me.user ? { username: me.user.username, displayName: me.user.displayName, role: me.user.role } : null,
      nodes: (nodesResp.nodes || []).map(n => ({
        id: n.id, name: n.name, hostname: n.hostname, platform: n.platform, online: Boolean(n.online), isLocal: Boolean(n.isLocal),
      })),
    };
  }
  if (action === 'login' || action === 'register') {
    if (!args.username || !args.password) reject('invalid_hub_credentials', '请提供用户名和密码');
    if (action === 'register' && !args.invite_code) reject('invalid_hub_credentials', '邀请码注册需要提供 invite_code');
    const payload = {
      username: args.username,
      password: args.password,
      ...(args.invite_code ? { inviteCode: args.invite_code } : {}),
      ...(args.display_name ? { displayName: args.display_name } : {}),
      ...(args.node_name ? { nodeName: args.node_name } : {}),
      ...(args.hub_url ? { hubUrl: args.hub_url } : {}),
    };
    const res = await request('POST', action === 'register' ? '/hub/auth/register' : '/hub/auth/login', payload);
    return {
      action,
      authenticated: Boolean(res.authenticated ?? res.user),
      hubUrl: res.hubUrl || args.hub_url || null,
      hubConnected: Boolean(res.hubConnected),
      localNodeId: res.localNodeId || null,
      localNodeName: res.localNodeName || args.node_name || '',
      user: res.user ? { username: res.user.username, displayName: res.user.displayName, role: res.user.role } : null,
    };
  }
  if (action === 'disconnect') {
    await request('POST', '/hub/auth/logout', {});
    return { action: 'disconnect', authenticated: false, hubConnected: false };
  }
  if (action === 'rename_node') {
    if (!args.node_name?.trim()) reject('invalid_node_name', '请提供新的电脑名称 node_name');
    let targetId = args.node_id;
    if (!targetId) {
      const me = await request('GET', '/hub/auth/me');
      targetId = me.localNodeId;
    }
    if (!targetId) reject('node_not_found', '找不到目标节点 ID', 404);
    const res = await request('PATCH', `/hub/nodes/${encodeURIComponent(targetId)}`, { name: args.node_name.trim() });
    return { action: 'rename_node', nodeId: targetId, name: args.node_name.trim(), ok: Boolean(res.ok ?? true) };
  }
  if (action === 'delete_node') {
    if (!args.node_id) reject('node_not_found', '请提供要解绑的 node_id');
    await request('DELETE', `/hub/nodes/${encodeURIComponent(args.node_id)}`);
    return { action: 'delete_node', nodeId: args.node_id, removed: true };
  }
  if (action === 'list_devices') {
    const data = await request('GET', '/hub/devices');
    return { action: 'list_devices', devices: data.devices || [], currentSessionId: data.currentSessionId || null };
  }
  if (action === 'revoke_device') {
    if (!args.device_id) reject('invalid_arguments', '请提供要下线的 device_id');
    await request('DELETE', `/hub/devices/${encodeURIComponent(args.device_id)}`);
    return { action: 'revoke_device', deviceId: args.device_id, removed: true };
  }
  reject('invalid_hub_action', '不支持的中枢操作');
}
