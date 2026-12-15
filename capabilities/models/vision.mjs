import { reject } from '../platform/contract.mjs';
import { connectionModel, connectionRuntime, grokProxyHeaders, modelError, resolveBotModelSelection } from '../../bot/src/agent/connections.mjs';
import { invalidateVisionCacheEntry, pruneVisionCacheForConnection, readVisionCacheByKey, visionCacheKey } from '../shared/vision-cache.mjs';
import { probeChatModelVision, visionRejectionMessage } from '../shared/vision-probe.mjs';

export class ModelVision {
  constructor({ dataRoot, credentials, refreshProfile }) {
    this.dataRoot = dataRoot;
    this.credentials = credentials;
    this.refreshProfile = refreshProfile;
  }

  invalidate(connectionId, modelId, api, baseUrl) {
    const key = visionCacheKey({ id: connectionId }, modelId, api, baseUrl);
    invalidateVisionCacheEntry(this.dataRoot, key);
  }

  prune(id) {
    try { pruneVisionCacheForConnection(this.dataRoot, id); } catch {}
  }

  status(entry, modelId = entry?.model) {
    if (!entry || !modelId) return null;
    try {
      const m = connectionModel({ ...entry, model: modelId }, { visionStatus: null });
      const key = visionCacheKey(entry, m.id, m.api, m.baseUrl);
      const cached = readVisionCacheByKey(this.dataRoot, key);
      if (!cached) return null;
      return { status: cached.status, detail: cached.detail || '', checked_at: cached.checked_at || null };
    } catch {
      return null;
    }
  }

  async probe(entry, modelId = entry?.model, { tempApiKey = null, force = false, timeoutMs = 15_000, signal = null } = {}) {
    const result = await probeChatModelVision({
      dataRoot: this.dataRoot,
      connection: entry,
      modelId,
      credentials: this.credentials,
      tempApiKey,
      force,
      timeoutMs,
      signal,
    });
    if (result?.status === 'supported' || result?.status === 'unsupported') {
      try { this.refreshProfile(); } catch {}
    }
    return result;
  }

  async ensure(entry, modelId = entry?.model, { tempApiKey = null, force = false, roleLabel = '主聊天' } = {}) {
    const vision = await this.probe(entry, modelId, { tempApiKey, force });
    if (vision.status === 'supported') return vision;
    const publicVision = { status: vision.status, detail: vision.detail || '', checked_at: vision.checked_at || null };
    if (vision.status === 'unsupported') {
      reject('vision_unsupported_for_chat', visionRejectionMessage(modelId, vision), 422, {
        connection_id: entry.id,
        model: modelId,
        role: roleLabel,
        vision: publicVision,
      });
    }
    reject(
      'vision_probe_inconclusive',
      `无法完成模型「${modelId}」的视觉能力实测（${vision.detail || '连接失败'}），暂未用于${roleLabel}；请检查网络、代理或凭据后重试。`,
      422,
      { connection_id: entry.id, model: modelId, role: roleLabel, vision: publicVision },
    );
  }

  async ensureBot(binding, cat, isConfigured) {
    const checked = new Set();
    for (const purpose of ['conversation', 'pi_session']) {
      const resolved = resolveBotModelSelection(cat, binding, purpose);
      if (!resolved?.connection_id || !resolved.id) continue;
      const dedup = `${resolved.connection_id}|${resolved.id}`;
      if (checked.has(dedup)) continue;
      checked.add(dedup);
      const conn = cat.connections.find(c => c.id === resolved.connection_id);
      if (!conn || !isConfigured(conn)) continue;
      await this.ensure(conn, resolved.id, {
        roleLabel: purpose === 'pi_session' ? 'Pi 工作会话' : 'Bot 主对话',
      });
    }
  }

  startupTargets(catalog, isConfigured) {
    const targets = [];
    const seen = new Set();
    const pushTarget = (connId, modelId) => {
      if (!connId || !modelId) return;
      const conn = catalog.connections.find(c => c.id === connId);
      if (!conn || !isConfigured(conn)) return;
      const key = `${conn.id}|${modelId}`;
      if (seen.has(key)) return;
      seen.add(key);
      const cached = this.status(conn, modelId);
      if (cached && (cached.status === 'supported' || cached.status === 'unsupported')) return;
      targets.push({ conn, modelId });
    };
    if (catalog.roleRouting?.conversation) pushTarget(catalog.roleRouting.conversation.connection_id, catalog.roleRouting.conversation.model);
    if (catalog.roleRouting?.pi_session) pushTarget(catalog.roleRouting.pi_session.connection_id, catalog.roleRouting.pi_session.model);
    if (catalog.activeId) {
      const activeConn = catalog.connections.find(c => c.id === catalog.activeId);
      if (activeConn) pushTarget(activeConn.id, activeConn.model);
    }
    return targets;
  }

  warning(catalog, isConfigured) {
    if (!catalog) return null;
    const checks = [
      catalog.roleRouting?.conversation ? { role: '主聊天', connId: catalog.roleRouting.conversation.connection_id, model: catalog.roleRouting.conversation.model } : null,
      catalog.roleRouting?.pi_session ? { role: 'Pi 工作会话', connId: catalog.roleRouting.pi_session.connection_id, model: catalog.roleRouting.pi_session.model } : null,
      catalog.activeId ? (() => {
        const c = catalog.connections.find(x => x.id === catalog.activeId);
        return c ? { role: '默认聊天连接', connId: c.id, model: c.model } : null;
      })() : null,
    ].filter(Boolean);
    for (const item of checks) {
      const conn = catalog.connections.find(c => c.id === item.connId);
      if (!conn || !isConfigured(conn)) continue;
      const v = this.status(conn, item.model);
      if (v?.status === 'unsupported') {
        return {
          role: item.role,
          connection_id: conn.id,
          model: item.model,
          detail: v.detail || '',
          message: `${item.role}当前使用的模型「${item.model}」实测不支持看图，请尽快在模型设置中更换支持多模态的模型。`,
        };
      }
    }
    return null;
  }

  async test(connection, id, onSuccess) {
    const started = Date.now();
    const vision = await this.probe(connection, connection.model, { force: true, timeoutMs: 18_000 });
    const publicVision = {
      status: vision.status,
      detail: vision.detail || '',
      checked_at: vision.checked_at || new Date().toISOString(),
    };
    if (vision.status === 'supported') {
      onSuccess();
      return {
        ok: true,
        id,
        name: connection.name,
        model: connection.model,
        latencyMs: vision.latencyMs ?? (Date.now() - started),
        preview: vision.preview || 'OK',
        vision: publicVision,
      };
    }
    if (vision.status === 'unknown') {
      throw Object.assign(new Error(vision.detail || '模型连接检测失败'), { status: 400, code: 'model_test_failed', details: { vision: publicVision } });
    }
    return this.testText(connection, id, publicVision, onSuccess);
  }

  async testText(connection, id, publicVision, onSuccess) {
    // Vision explicitly unsupported, verify pure-text connectivity so user knows if fast_read/task_observer works
    const model = connectionModel(connection);
    const runtime = connectionRuntime(connection, this.credentials, model);
    const textStarted = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('连接检测超时，请检查网络或代理设置')), 15_000);
    try {
      const resolved = await runtime.models.getAuth(id, { signal: controller.signal });
      if (!resolved && !connection.allowNoKey) throw new Error('尚未完成授权或未填写 API Key');
      const apiKey = resolved?.auth?.apiKey ?? (connection.allowNoKey ? 'no-key' : '');
      const wireModel = connection.kind === 'grok'
        ? { ...model, headers: { ...model.headers, ...grokProxyHeaders(connection) } }
        : model;
      const context = {
        systemPrompt: 'Reply briefly with OK.',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with OK.' }], timestamp: Date.now() }],
      };
      const stream = runtime.models.streamSimple(wireModel, context, {
        apiKey,
        maxTokens: 16,
        signal: controller.signal,
        timeoutMs: 14_000,
        sessionId: `summon-test-${connection.id}`,
        maxRetries: 0,
        ...(connection.kind === 'codex' ? { transport: 'sse' } : {}),
      });
      let text = '';
      for await (const event of stream) {
        if (event?.type === 'text_delta' && typeof event.delta === 'string') text += event.delta;
        if (event?.type === 'error') {
          const msg = event.error?.errorMessage || event.error?.message || event.reason || '模型返回错误';
          throw new Error(msg);
        }
        if (event?.type === 'done') {
          if (event.message?.stopReason === 'error' || event.message?.errorMessage) {
            throw new Error(event.message.errorMessage || '模型调用失败');
          }
          break;
        }
      }
      onSuccess();
      return {
        ok: true,
        id,
        name: connection.name,
        model: model.id,
        latencyMs: Date.now() - textStarted,
        preview: text.trim().slice(0, 40) || 'OK',
        vision: publicVision,
      };
    } catch (error) {
      const message = modelError(error) || error?.message || '模型连接检测失败';
      throw Object.assign(new Error(message), { status: 400, code: 'model_test_failed', details: { vision: publicVision } });
    } finally {
      clearTimeout(timer);
    }
  }
}
