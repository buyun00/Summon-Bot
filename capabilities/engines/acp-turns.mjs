import { readFile } from 'node:fs/promises';
import { prepareImageForModel } from '../shared/media-image.mjs';
import { emit, extractTextContent } from './acp-events.mjs';

export function createPromptBuilder(session) {
  async function buildPromptBlocks(text, resources = []) {
    const blocks = [{ type: 'text', text: String(text || '') }];
    if (session.promptCapabilities?.image === true && Array.isArray(resources) && resources.length) {
      for (const item of resources) {
        if (!item || typeof item.host_path !== 'string' || !item.host_path.trim()) continue;
        const kind = String(item.media_kind || '').toLowerCase();
        const mime = String(item.mimeType || '').toLowerCase();
        if (kind !== 'image' && !mime.startsWith('image/')) continue;
        try {
          const bytes = await readFile(item.host_path);
          const prepared = await prepareImageForModel(bytes, {
            maxWidth: 2000,
            maxHeight: 2000,
            maxBytes: 4_500_000,
          });
          blocks.push({ type: 'image', mimeType: prepared.mimeType, data: prepared.data });
        } catch {}
      }
    }
    return blocks;
  }
  return buildPromptBlocks;
}

export function createPromptLoop({ engineLabel, session, queuedMessages, rpc, finish, buildPromptBlocks }) {
  async function executePromptLoop(initialText, initialResources = []) {
    let nextText = session.pendingRedirect?.text ?? String(initialText || '');
    let nextResources = session.pendingRedirect ? (session.pendingRedirect.resources || []) : (Array.isArray(initialResources) ? initialResources : []);
    session.pendingRedirect = null;
    while (!session.ending && !session.stopping) {
      session.turnInFlight = true;
      session.turnText = '';
      session.lastProgressAt = 0;
      let promptResult = null;
      let promptError = null;
      try {
        const promptBlocks = await buildPromptBlocks(nextText, nextResources);
        promptResult = await rpc('session/prompt', {
          sessionId: session.sessionId,
          prompt: promptBlocks,
        }, 0);
      } catch (err) {
        promptError = err;
      } finally {
        session.turnInFlight = false;
      }

      if (session.ending) return;

      if (!session.stopping && session.pendingRedirect) {
        const redirect = session.pendingRedirect;
        session.pendingRedirect = null;
        emit('progress', { text: '已中断跑偏轮次，正在沿同一会话原地纠偏…' });
        nextText = redirect.text;
        nextResources = redirect.resources || [];
        continue;
      }

      if (!session.stopping && !promptError && queuedMessages.length) {
        const followUp = queuedMessages.shift();
        emit('progress', { text: '收到补充指令，继续在同一会话推进…' });
        nextText = followUp.text;
        nextResources = followUp.resources || [];
        continue;
      }

      const stopReason = String(promptResult?.stopReason || '').toLowerCase();
      const finalText = (session.turnText || extractTextContent(promptResult?.output ?? promptResult?.text ?? '')).trim();
      if (finalText) {
        emit('result', { text: finalText, confirmed: !promptError && !session.stopping && stopReason !== 'cancelled' });
      }
      if (session.stopping || stopReason === 'cancelled') {
        finish('stopped');
        return;
      }
      if (promptError) {
        finish('failed', promptError.message || session.stderrTail.trim() || `${engineLabel} 执行失败`);
        return;
      }
      finish('completed');
      return;
    }
    if (!session.ending) finish('stopped');
  }
  return executePromptLoop;
}

export function listenForAcpInput({ prompts, session, queuedMessages, send, finish, sendCancel }) {
  globalThis.__handleAcpInput = async msg => {
    if (msg.type === 'stop') {
      session.stopping = true;
      session.pendingRedirect = null;
      queuedMessages.length = 0;
      sendCancel();
      setTimeout(() => { if (!session.ending) finish('stopped'); }, 1500).unref();
      return;
    }
    if (msg.type === 'answer') {
      const pr = prompts.get(msg.requestId);
      if (pr) {
        prompts.delete(msg.requestId);
        try { send({ id: pr.id, result: pr.answer(msg.text) }); } catch {}
        emit('resolved', { id: msg.requestId });
      }
      return;
    }
    if (msg.type === 'message' && typeof msg.text === 'string' && msg.text.trim()) {
      const resources = Array.isArray(msg.materialized_resources) ? msg.materialized_resources : [];
      if (msg.interrupt === true) {
        session.pendingRedirect = { id: msg.id, text: msg.text.trim(), resources };
        emit('progress', { text: '收到硬改道指令，正在中断当前跑偏轮次…' });
        if (session.turnInFlight) sendCancel();
      } else {
        queuedMessages.push({ id: msg.id, text: msg.text.trim(), resources });
        emit('progress', { text: '已排队补充指令，当前轮结束后自动续跑…' });
      }
    }
  };
}
