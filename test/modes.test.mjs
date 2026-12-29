import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

const read = (file) => fs.readFile(file, 'utf8');

test('the interface defaults to Simple and exposes a persisted mode switch', async () => {
  const html = await read('public/index.html');
  const css = await read('public/styles.css');
  const init = await read('public/theme-init.js');
  const app = await read('public/app.js');
  assert.match(html, /<html[^>]*data-mode="simple"/);
  assert.match(html, /id="modeSwitch"/);
  assert.match(html, /data-mode="simple"/);
  assert.match(html, /data-mode="advanced"/);
  assert.match(css, /html\[data-mode="simple"\] \.advanced-only \{ display: none !important; \}/);
  assert.match(init, /readPreference\('kh-mode'\) === 'advanced'/);
  assert.match(init, /window\.desktop\.preferences/);
  assert.match(app, /mode: storage\.get\('kh-mode'\) === 'advanced' \? 'advanced' : 'simple'/);
  assert.match(app, /window\.desktop\.preferences/);
  assert.match(app, /function applyMode\(/);
  assert.match(app, /function setMode\(/);
  assert.match(app, /storage\.set\('kh-mode', S\.mode\)/);
});

test('Simple mode hides advanced-only navigation and workspace controls', async () => {
  const html = await read('public/index.html');
  const app = await read('public/app.js');
  for (const pattern of [
    /class="navitem advanced-only" id="backupsBtn"/,
    /class="navitem advanced-only" id="healthBtn"/,
    /class="stats advanced-only" id="stats"/,
    /class="filters advanced-only" id="filters"/,
    /class="stats advanced-only" id="configStats"/,
    /class="config-hint advanced-only" id="configHint"/,
    /class="btn ghost advanced-only" id="configRawBtn"/,
    /class="readonly-panel advanced-only" id="configReadonly"/,
  ]) {
    assert.match(html, pattern);
  }
  assert.match(app, /class="keys advanced-only"/);
  assert.match(app, /class="details advanced-only"/);
  assert.match(app, /class="key-meta advanced-only"/);
  assert.match(app, /class="key-quality advanced-only"/);
  assert.match(app, /class="keys-toolbar advanced-only"/);
  assert.match(app, /class="keys-section advanced-only"/);
  assert.match(app, /class="key-install-actions advanced-only"/);
});

test('the user guide documents both modes in both locales', async () => {
  const app = await read('public/app.js');
  const en = JSON.parse(await read('public/locales/en.json'));
  const ar = JSON.parse(await read('public/locales/ar.json'));
  assert.match(app, /const GUIDE_SECTIONS = \['start', 'window', 'modes'/);
  for (const locale of [en, ar]) {
    assert.equal(typeof locale['guide.sections.modes.title'], 'string');
    assert.ok(locale['guide.sections.modes.body'].length > 250);
  }
  assert.match(en['guide.sections.modes.body'], /Simple/);
  assert.match(en['guide.sections.modes.body'], /Advanced/);
  assert.match(ar['guide.sections.modes.body'], /\u0628\u0633\u064a\u0637/);
  assert.match(ar['guide.sections.modes.body'], /\u0645\u062a\u0642\u062f\u0645/);
});
