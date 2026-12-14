import { capture, content, facts, fastReadBatch, tool } from './protocol.mjs';
import { requireThat } from './scenarios.mjs';
import { pages } from './gateway-client.mjs';

function one(candidates, label) {
  requireThat(candidates.length === 1, 'scenario', (candidates.length ? 'Ambiguous' : 'Unmatched') + ' ' + label);
  return candidates[0];
}
const say = (text, request) => tool('send', { message: { text, end_turn: true } }, request);
function associatedTool(request, name, callId) {
  const messages = request.messages;
  const issued = messages.flatMap(m => m.role === 'assistant' ? m.tool_calls || [] : [])
    .filter(t => t.id === callId && t.function?.name === name);
  if (issued.length !== 1) return null;
  const result = messages.findLast(m => m.role === 'tool' && m.tool_call_id === callId);
  return result && content(result).join('\n');
}

async function fastRead(run, bot, batch) {
  requireThat(batch && batch.self?.id === run.bots[bot] && batch.pending_message_ids?.length, 'scenario', 'Invalid fast_read_batch for ' + bot);
  const items = [];
  for (const id of batch.pending_message_ids) {
    const job = run.jobs.find(j => j.messageId === id && run.rooms[j.room].id === batch.room.id);
    let route;
    if (job) {
      run.hit(job, bot + '.fast_read', { message: id });
      route = job.fast_read[bot];
    } else {
      const message = await run.api.get('/events/' + encodeURIComponent(id));
      const roomJobs = run.jobs.filter(j => run.rooms[j.room].id === batch.room.id);
      requireThat(bot === 'egg' && message.senderId === run.bots.lead && message.roomId === batch.room.id &&
        roomJobs.length, 'scenario', 'Unmatched pending message ' + id + ' for ' + bot);
      // A live lead can choose different words or deliver intermediate updates.
      run.note('peer.fast_read', { bot, message: id });
      route = 'quiet';
    }
    items.push({ message_id: id, route, ...(route === 'main' ? { activity: '正在核查工单记录' } : {}) });
  }
  return { text: JSON.stringify({ items }) };
}

async function pi(run, request, fs) {
  const resources = fs.findLast(f => f.type === 'session_resources');
  const job = one(run.jobs.filter(j => j.pi_read && run.rooms[j.room].workspaceId === resources?.workspace?.id), 'Pi workspace input');
  if (!job.piTool) {
    const out = tool('read', { ref: resources.workspace, path: job.pi_read.path }, request);
    job.piTool = out.callId;
    run.hit(job, 'pi.read', { provider_tool: out.callId });
    return out;
  }
  const result = associatedTool(request, 'read', job.piTool);
  run.hit(job, 'pi.result', { provider_tool: job.piTool });
  return { text: capture(result, job.pi_read, job.piTool) };
}
export async function scripted(run, bot, purpose, request, signal) {
  requireThat(!run.live(bot, purpose), 'scenario', 'A selected live purpose reached the script: ' + bot + '/' + purpose);
  const fs = facts(request.messages);
  if (bot === 'global' && purpose === 'room_dream')
    return { text: JSON.stringify({ room_memory: 'Synthetic replay summary.' }) };
  if (bot === 'global' && purpose === 'task_observer')
    return { text: JSON.stringify({ panel_update: { worth_showing: false, live_summary: null, milestone: null }, alert: null }) };
  if (purpose === 'reflection') {
    const scriptedReflection = run.spec?.reflection;
    const payload = typeof scriptedReflection === 'function'
      ? await scriptedReflection(run, request, fs)
      : (scriptedReflection && typeof scriptedReflection === 'object'
        ? scriptedReflection
        : {
          claims: [],
          open_questions: [],
          decisions: [],
          tension_updates: [],
          ideas: [],
          summary: 'Synthetic replay reflection noop.',
        });
    run.note('reflection.scripted', { bot });
    return { text: JSON.stringify(payload) };
  }
  // User POSTs can race model intake. Bind the actual POST response before matching its id.
  await Promise.all(run.jobs.map(j => j.posting).filter(Boolean));
  await run.api.ready;
  if (purpose === 'fast_read') {
    if (fs.some(f => f.type === 'pulse_glance')) {
      const scriptedPulse = run.spec?.pulse_glance;
      const pulsePayload = typeof scriptedPulse === 'function'
        ? await scriptedPulse(run, request, fs)
        : (scriptedPulse && typeof scriptedPulse === 'object' ? scriptedPulse : { action: 'sleep' });
      return { text: JSON.stringify(pulsePayload) };
    }
    return fastRead(run, bot, fastReadBatch(request.messages));
  }
  if (purpose === 'pi_session') return pi(run, request, fs);
  requireThat(bot === 'lead' && purpose === 'conversation', 'scenario', 'Unexpected script connection ' + bot + '/' + purpose);

  const receipts = fs.filter(f => f.type === 'call_result' && ['completed','failed','stopped'].includes(f.status) && f.target?.kind === 'session');
  const matches = [];
  const sessions = receipts.length ? await pages(run.api, '/executions') : [];
  for (const receipt of receipts) {
    const session = sessions.find(s => s.kind === 'session' && s.id === receipt.target.id);
    if (!session) continue;
    const job = run.jobs.find(j => j.dispatch && j.messageId === session.origin_message_id && run.rooms[j.room].id === session.origin_room?.id);
    if (!job) continue;
    if (receipt.call_id !== session.latest_call_id || (job.dispatch.engine !== 'pi' && !job.starts.some(s => s.callId === receipt.call_id))) continue;
    if (job.hits.has('receipt.send') && receipts.length > 1) continue;
    matches.push({ job, receipt });
  }
  if (matches.length) {
    const { job, receipt } = one(matches, 'terminal receipt');
    requireThat(receipt.status === job.on_receipt.status, 'behavior', job.alias + ' received terminal status ' + receipt.status);
    if (run.restart === job.alias && !run.restarted) {
      job.heldReceipt = receipt.result_ref.id;
      run.note('receipt held before response', { alias: job.alias, call: receipt.call_id, event: job.heldReceipt });
      await new Promise(resolve => { if (signal.aborted) resolve(); else signal.addEventListener('abort', resolve, { once: true }); });
      return null;
    }
    if (job.heldReceipt) requireThat(receipt.result_ref.id === job.heldReceipt, 'behavior', 'Restart changed the receipt id');
    const output = receipt.result?.output;
    const resultText = receipt.status === 'failed' ? receipt.result?.error : typeof output === 'string' ? output : output?.text;
    const reply = capture(resultText, job.on_receipt, job.alias + ' call=' + receipt.call_id + ' receipt=' + receipt.result_ref?.id);
    run.hit(job, 'receipt.send', { call: receipt.call_id, event: receipt.result_ref?.id });
    job.replyText = reply;
    return say(reply, request);
  }
  const inputReceipt = fs.findLast(f => f.type === 'call_result' && f.status === 'needs_input');
  if (inputReceipt) {
    const j = one(run.jobs.filter(j => j.on_input && j.starts.some(s => s.callId === inputReceipt.call_id)), 'input request receipt');
    run.hit(j, 'engine.question', { call: inputReceipt.call_id });
    return { text: '等待用户补充查询范围。' };
  }
  const trigger = fs.findLast(f => f.type === 'current_room_inputs');
  if (!trigger && !receipts.length && !fs.some(f => f.type === 'current_event')) {
    // A room observation can run after the lead's own posted result. It may only acknowledge
    // the already-visible, correlated delivery. A new user input or receipt goes through its rule.
    const roomId = fs.findLast(f => f.type === 'project_workspace')?.room?.id;
    const visible = request.messages.filter(m => m.role === 'user').flatMap(content);
    const finished = run.jobs.filter(j => run.rooms[j.room].id === roomId && j.replyText && visible.some(text =>
      text.includes('(' + run.bots.lead + ')') && text.includes(j.replyText)));
    if (finished.length) {
      const j = one(finished, 'posted delivery observation');
      run.hit(j, 'delivery.observed');
      return { text: '本群已收到交付。' };
    }
  }
  const job = one(run.jobs.filter(j => trigger?.room === run.rooms[j.room].id && trigger.message_ids?.includes(j.messageId)),
    'lead conversation; facts=' + fs.map(f => f.type).join(',') + '; terminal_calls=' + receipts.map(f => f.call_id).join(',') +
    '; input_tail=' + request.messages.filter(m => m.role === 'user').flatMap(content).filter(t => !t.startsWith('{')).slice(-3).map(t => t.slice(0,140)).join(' | '));
  if (job.tool && job.providerTool) {
    const result = associatedTool(request, job.tool.name, job.providerTool);
    requireThat(result?.includes(job.on_tool_error.code), 'behavior', 'Missing correlated tool rejection ' + job.on_tool_error.code + '; observed ' + String(result).slice(0, 250));
    run.hit(job, 'tool.rejected', { provider_tool: job.providerTool, code: job.on_tool_error.code });
    job.replyText = job.on_tool_error.reply;
    return say(job.on_tool_error.reply, request);
  }
  let answer;
  if (job.dispatch) answer = tool('open_session', { ...job.dispatch, end_turn: true }, request);
  else {
    const args = JSON.parse(JSON.stringify(job.tool.args).replaceAll('{{workspace}}', run.rooms[job.room].workspaceId));
    answer = tool(job.tool.name, args, request);
  }
  run.hit(job, 'dispatch', { message: job.messageId, tool: answer.tool, provider_tool: answer.callId });
  job.providerTool = answer.callId;
  return answer;
}
