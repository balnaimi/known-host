import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

const read = (file) => fs.readFile(file, 'utf8');

test('the in-app user guide has every section in both locales', async () => {
  const app = await read('public/app.js');
  const html = await read('public/index.html');
  const en = JSON.parse(await read('public/locales/en.json'));
  const ar = JSON.parse(await read('public/locales/ar.json'));

  const match = /const GUIDE_SECTIONS = \[([^\]]+)\];/.exec(app);
  assert.ok(match, 'GUIDE_SECTIONS is missing');
  const ids = [...match[1].matchAll(/'([^']+)'/g)].map((item) => item[1]);
  assert.deepEqual(ids, ['start', 'window', 'modes', 'hosts', 'checks', 'connect', 'config', 'keys', 'health', 'backups', 'safety', 'troubleshooting']);

  for (const key of ['guide.title', 'guide.subtitle', 'guide.tocLabel', 'guide.close', 'actions.guide', 'actions.guideTitle']) {
    assert.equal(typeof en[key], 'string', key);
    assert.equal(typeof ar[key], 'string', key);
  }
  for (const id of ids) {
    for (const suffix of ['title', 'body']) {
      const key = `guide.sections.${id}.${suffix}`;
      const min = suffix === 'body' ? 80 : 1;
      assert.ok(en[key].length >= min, `short English guide value: ${key}`);
      assert.ok(ar[key].length >= min, `short Arabic guide value: ${key}`);
    }
  }

  assert.match(html, /id="guideBtn"/);
  assert.match(html, /data-i18n="actions\.guide"/);
  assert.match(html, /<symbol id="i-book"/);
  assert.match(app, /event\.key === 'F1'/);
  assert.match(app, /function openGuide\(/);
  assert.match(app, /function renderGuideMarkdown\(/);
  assert.match(app, /dom\.modalHost\.scrollTop = 0/);
});
