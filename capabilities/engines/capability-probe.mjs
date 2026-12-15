import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { extraToolDirs } from './service.mjs';
import { generateFourQuadPng } from '../shared/vision-probe.mjs';

export function probeEnvironment() {
  const env = { ...process.env };
  const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH';
  const extras = extraToolDirs();
  if (extras.length) env[pathKey] = [...extras, env[pathKey] || ''].filter(Boolean).join(process.platform === 'win32' ? ';' : ':');
  return env;
}

function canaryStartPayload({ engine, probeDir, activeModel }, pngPath, pngSize) {
  const prompt = [
    'This is an automated read-only vision capability probe. Do NOT modify any files.',
    `Inspect the attached/provided image file "canary.png" (${pngPath}).`,
    'It is a 2x2 grid of 4 solid colored squares (top_left, top_right, bottom_left, bottom_right), each using a distinct color from: red, blue, green, yellow, black.',
    'Reply ONLY with: top_left=<color> top_right=<color> bottom_left=<color> bottom_right=<color>',
  ].join('\n');
  const isAcp = engine.protocol === 'acp';
  return {
    ...(isAcp ? {
      engineId: engine.id,
      engineName: engine.name || engine.id,
      command: engine.command || engine.detected_path,
      acpArgs: Array.isArray(engine.args) && engine.args.length ? engine.args.map(String) : ['acp'],
    } : {
      extraArgs: Array.isArray(engine.args) ? engine.args.map(String) : [],
    }),
    executable: engine.detected_path,
    cwd: probeDir,
    text: prompt,
    ...(activeModel ? { model: activeModel } : {}),
    effort: 'low',
    sandbox: 'read-only',
    approvalPolicy: 'never',
    session_resources_dir: probeDir,
    materialized_resources: [{
      id: 'vision-canary',
      name: 'canary.png',
      mimeType: 'image/png',
      media_kind: 'image',
      size: pngSize,
      host_path: pngPath,
    }],
  };
}

export async function runVisionProbe(context, quad) {
  const { engine, bridgeScript, probeDir, timeoutMs } = context;
  const pngPath = join(probeDir, `${engine.id}-${randomUUID().slice(0, 8)}.png`);
  const pngBuf = generateFourQuadPng(quad, 96);
  writeFileSync(pngPath, pngBuf);
  const env = probeEnvironment();
  return new Promise(resolveProbe => {
    let settled = false;
    let resultText = '';
    let progressText = '';
    const child = spawn(process.execPath, [bridgeScript], {
      cwd: probeDir,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const finish = val => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { rl.close(); } catch {}
      try { child.stdin.end(); } catch {}
      try { child.kill(); } catch {}
      try { rmSync(pngPath, { force: true }); } catch {}
      resolveProbe(val);
    };
    const timer = setTimeout(() => finish({ ok: false, error: '引擎视觉金丝雀探测超时' }), timeoutMs);
    rl.on('line', line => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      const ev = msg?.summonEvent;
      if (!ev) return;
      if (ev.type === 'result' && typeof ev.text === 'string') resultText = ev.text;
      else if (ev.type === 'progress' && typeof ev.text === 'string') progressText += `\n${ev.text}`;
      else if (ev.type === 'outcome') {
        const outcomeStatus = ev.status || '';
        const outcomeError = ev.error || '';
        finish({ ok: outcomeStatus === 'completed', text: (resultText || progressText).trim(), error: outcomeError });
      }
    });
    child.once('error', err => finish({ ok: false, error: err.message }));
    child.once('close', () => finish({ ok: Boolean(resultText), text: (resultText || progressText).trim(), error: '引擎进程提前退出' }));
    const startPayload = canaryStartPayload(context, pngPath, pngBuf.length);
    try {
      child.stdin.write(JSON.stringify({ summonStart: startPayload }) + '\n');
    } catch (err) {
      finish({ ok: false, error: err.message });
    }
  });
}

export function acpProtocolPatch(latest, acpCaps) {
  const transportMods = ['text'];
  if (acpCaps.promptCapabilities?.image) transportMods.push('image');
  if (acpCaps.promptCapabilities?.audio) transportMods.push('audio');
  const baseCaps = (Array.isArray(latest.verified_capabilities) ? latest.verified_capabilities : [])
    .filter(c => c !== 'mcp');
  const caps = new Set(baseCaps);
  if (acpCaps.mcpCapabilities?.http || acpCaps.mcpCapabilities?.sse) caps.add('mcp');
  return {
    capabilities: [...caps],
    transport_modalities: transportMods,
    acp_capabilities: acpCaps,
  };
}
