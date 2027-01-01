import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

const read = (file) => fs.readFile(file, 'utf8');

test('the Host editor has an IdentityFile key picker with key details', async () => {
  const app = await read('public/app.js');
  const css = await read('public/styles.css');
  const en = JSON.parse(await read('public/locales/en.json'));
  const ar = JSON.parse(await read('public/locales/ar.json'));

  assert.match(app, /function identityPickerOptions\(/);
  assert.match(app, /function identityOptionText\(/);
  assert.match(app, /function findIdentityOption\(/);
  assert.match(app, /name="identityFile"/);
  assert.match(app, /data-identity-toggle/);
  assert.match(app, /data-identity-picker/);
  assert.match(app, /data-identity-option/);
  assert.match(app, /config\.identity\.choose/);
  assert.match(app, /config\.identity\.title/);
  assert.match(app, /config\.identity\.hint/);
  assert.match(app, /identityInput\.dispatchEvent\(new Event\('input'/);
  assert.match(app, /identityFile: key\.identityFile \|\| key\.privatePath/);
  assert.match(app, /async function loadKeyData\(/);
  assert.match(app, /loadKeyData\(\{ force: true \}\)/);
  assert.equal([...app.matchAll(/api\('\/api\/keys'\)/g)].length, 1);
  assert.match(css, /\.identity-picker\s*\{/);
  assert.match(css, /\.identity-option\.is-active/);
  assert.match(css, /\.identity-match\s*\{/);

  for (const key of [
    'config.identity.choose',
    'config.identity.hide',
    'config.identity.title',
    'config.identity.hint',
    'config.identity.empty',
    'config.identity.loading',
    'config.identity.error',
    'config.identity.missingPublic',
    'config.identity.usedBy',
    'config.identity.unused',
  ]) {
    assert.equal(typeof en[key], 'string', key);
    assert.equal(typeof ar[key], 'string', key);
  }
});

test('the Host form gives long fields room and keeps key assignment in the editor', async () => {
  const app = await read('public/app.js');
  assert.match(app, /<div class="field full">\s*<label>\$\{esc\(t\('config\.field\.hostName'\)\)\}/);
  assert.match(app, /<div class="field full identity-field">/);
  assert.match(app, /data-identity-list/);
});
