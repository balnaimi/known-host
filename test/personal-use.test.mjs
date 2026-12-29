import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

const read = (file) => fs.readFile(file, 'utf8');

test('README and website say known-host is a personal use and learning project', async () => {
  const readme = await read('README.md');
  const html = await read('docs/index.html');
  const css = await read('docs/site.css');
  const en = JSON.parse(await read('docs/locales/en.json'));
  const ar = JSON.parse(await read('docs/locales/ar.json'));

  assert.match(readme, /\*\*Personal project:\*\*/);
  assert.match(readme, /personal use and learning/i);
  assert.match(readme, /not a commercial product/i);
  assert.match(readme, /provided as-is, without warranty/i);

  assert.match(html, /class="personal-note" data-i18n="hero\.personalNote"/);
  assert.match(css, /\.personal-note\s*\{/);
  assert.match(en['hero.personalNote'], /personal use and learning/i);
  assert.match(en['hero.personalNote'], /not a commercial product/i);
  assert.match(en['hero.personalNote'], /without warranty/i);
  assert.match(en['footer.tagline'], /personal use and learning/i);
  assert.match(en['footer.tagline'], /Linux/);
  assert.match(ar['hero.personalNote'], /\u0645\u0634\u0631\u0648\u0639 \u0634\u062e\u0635\u064a/);
  assert.match(ar['hero.personalNote'], /\u0644\u0644\u0627\u0633\u062a\u062e\u062f\u0627\u0645 \u0627\u0644\u0634\u062e\u0635\u064a/);
  assert.match(ar['footer.tagline'], /\u0644\u0644\u0627\u0633\u062a\u062e\u062f\u0627\u0645 \u0627\u0644\u0634\u062e\u0635\u064a/);
  assert.match(ar['footer.tagline'], /\u0644\u064a\u0646\u0643\u0633/);
});
