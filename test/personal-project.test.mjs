import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

const read = (file) => fs.readFile(file, 'utf8');

test('README and website explain the project was built for the author and shared to use or learn from', async () => {
  const readme = await read('README.md');
  const html = await read('docs/index.html');
  const css = await read('docs/site.css');
  const en = JSON.parse(await read('docs/locales/en.json'));
  const ar = JSON.parse(await read('docs/locales/ar.json'));

  assert.match(readme, /\*\*Personal project:\*\*/);
  assert.match(readme, /I built known-host for myself/i);
  assert.match(readme, /my own needs and workflow/i);
  assert.match(readme, /wants to learn the way I am learning/i);
  assert.match(readme, /not a general-purpose product/i);
  assert.match(readme, /may not fit your setup/i);
  assert.match(readme, /I am learning as I build it/i);

  assert.match(html, /class="personal-note" data-i18n="hero\.personalNote"/);
  assert.match(css, /\.personal-note\s*\{/);
  assert.match(en['hero.personalNote'], /built for myself/i);
  assert.match(en['hero.personalNote'], /my own needs/i);
  assert.match(en['hero.personalNote'], /learn the way I am learning/i);
  assert.match(en['hero.personalNote'], /not a general-purpose product/i);
  assert.match(en['hero.personalNote'], /may not fit your setup/i);
  assert.match(en['footer.tagline'], /personal project/i);
  assert.match(en['footer.tagline'], /built for myself/i);
  assert.match(en['footer.tagline'], /Linux/);
  assert.match(ar['hero.personalNote'], /\u0645\u0634\u0631\u0648\u0639 \u0634\u062e\u0635\u064a/);
  assert.match(ar['hero.personalNote'], /\u0644\u0646\u0641\u0633\u064a/);
  assert.match(ar['hero.personalNote'], /\u0643\u0645\u0627 \u0623\u062a\u0639\u0644\u0645/);
  assert.match(ar['footer.tagline'], /\u0644\u0646\u0641\u0633\u064a/);
  assert.match(ar['footer.tagline'], /\u0644\u064a\u0646\u0643\u0633/);
});
