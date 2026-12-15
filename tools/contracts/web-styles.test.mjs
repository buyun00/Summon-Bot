import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { frontendAssets } from '../../web/backend/frontend-assets.mjs';

const root = new URL('../../web/frontend/', import.meta.url);
const html = readFileSync(new URL('index.html', root), 'utf8');
const sheets = Array.from(html.matchAll(/<link rel="stylesheet" href="\/([^"]+)"/g), m => m[1]);

function styles(name) {
  return sheets.filter(file => file === name + '.css' || file.startsWith(name + '/'))
    .map(file => readFileSync(new URL(file, root), 'utf8')).join('\n').replace(/\/\*[^]*?\*\//g, '');
}

function ordered(text, ...parts) {
  let next = 0;
  for (const part of parts) {
    const i = text.indexOf(part, next);
    assert.notEqual(i, -1, part);
    next = i + part.length;
  }
}

const chat = styles('cybercab');
test('the chat and onboarding sheets load in the same cascade on the desktop and Relay', () => {
  assert.equal(new Set(sheets).size, sheets.length);
  for (const file of sheets) assert.deepEqual(frontendAssets.get('/' + file), [file, 'text/css']);
  const order = sheets.map(f => f.split('/')[0].replace(/\.css$/, ''));
  assert.deepEqual(order.filter((f, i) => !i || order[i-1] !== f).slice(-5),
    ['typography', 'cybercab', 'hub', 'onboarding', 'secret-input']);
});

test('light and dark tokens precede the sidebar, message stream and composer overrides', () => {
  ordered(chat, ':root {', '--bg: #f8f6f1;', 'html.dark {', '--bg: #0b0c10;',
    '.contact-sidebar {', 'background: var(--sidebar);', '.message-bubble {', 'background: var(--bubble-bot);',
    '.composer-shell {', '.composer-shell .composer {', 'background: transparent !important;');
});

test('awaiting reply and progress animations respect reduced motion', () => {
  ordered(chat, '.composer-shell-wrap.is-awaiting-reply > .composer-glow-fx {', 'display: block;',
    '.composer-shell-wrap.is-awaiting-reply:focus-within', 'opacity: 0.31;',
    '@media (prefers-reduced-motion: reduce)', '.composer-glow-ring::before {', 'animation: none;',
    '@keyframes cybercabShimmerGpu', '@media (prefers-reduced-motion: reduce)',
    '.shimmer-status::after { display: none; }');
  const names = Array.from(chat.matchAll(/@keyframes ([\w-]+)/g), m => m[1]);
  assert.equal(new Set(names).size, names.length);
  for (const name of ['replyGlowSpin', 'goalStepPulse', 'liveWorkPulse', 'summonPromptFlash', 'workDotPulse']) {
    assert.ok(names.includes(name), name);
  }
});

test('the collapsed rail keeps the mobile chat and management layout on the same viewport', () => {
  ordered(chat, '.contact-sidebar {', '.contact-sidebar {', 'width: 288px;',
    '@media (max-width: 820px)', '.app-shell.mobile-room,', '.app-shell.management-open {',
    'height: var(--ui-vh) !important;', 'flex-direction: row !important;', '.prompt-card {');
});

test('draft, settings and inspector overrides remain after the desktop layout', () => {
  ordered(chat, '.draft-group-stage {', '@media (max-width: 640px)', '.draft-group-stage {',
    '.settings-shell {', '@media (max-width: 680px)', '.settings-shell {', 'flex-direction: column;',
    '.cv-inspector {', 'top: 14px;', '@media (max-width: 680px)', '.cv-inspector {', 'top: auto;');
});

test('pending prompts, diagnostics, hub cards and the work panel keep their override order', () => {
  ordered(chat, '.pending-prompt-dock {', '@keyframes summonPromptFlash', '.modal.field-modal {',
    '.summon-hub-anchor-section', '.hub-webhooks-drawer', '@keyframes workDotPulse',
    '@media (max-width: 640px)', '.work-panel-drawer {', '.work-goals-scroll {', 'max-height: 240px;');
});

test('desktop onboarding keeps the model, engines, bot and accessibility overrides in order', () => {
  ordered(styles('onboarding'), 'html.desktop-onboarding-window .app-shell {', 'opacity: 0;',
    'pointer-events: none;', '.ob-stage {', '.ob-window-bar {', '.ob-model-scroll {',
    '.ob-engine-list {', '.ob-bot-shell {', '.ob-status {', '@media (max-width: 560px)',
    'grid-template-columns: repeat(2, minmax(0, 1fr));', '@media (prefers-reduced-motion: reduce)',
    'transition: none !important;', 'animation: none !important;');
});
