import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { defaultConfig, startServer } from '../server.mjs';

const read = (file) => fs.readFile(file, 'utf8');

test('the app UI has no mobile breakpoints or mobile viewport metadata', async () => {
  const css = await read('public/styles.css');
  const html = await read('public/index.html');
  assert.doesNotMatch(html, /<meta\s+name="viewport"/i);
  const queries = [...css.matchAll(/@media\s*([^{]+)\{/g)].map((match) => match[1].trim());
  assert.ok(queries.some((query) => /max-width:\s*1240px/.test(query)), 'compact desktop breakpoint is missing');
  for (const query of queries) {
    const max = /max-width:\s*(\d+)px/.exec(query);
    if (!max) continue;
    const min = /min-width:\s*(\d+)px/.exec(query);
    assert.ok(min && Number(min[1]) >= 1040, `mobile-width breakpoint remains: ${query}`);
    assert.ok(Number(max[1]) >= 1040, `mobile-width breakpoint remains: ${query}`);
  }
  assert.doesNotMatch(css, /@media\s*\(max-width:/);
});

test('the desktop window enforces its desktop minimum size', async () => {
  const main = await read('electron/main.cjs');
  assert.match(main, /minWidth:\s*1040/);
  assert.match(main, /minHeight:\s*700/);
  assert.match(main, /frame:\s*false/);
});

test('docs and guide state that known-host is desktop-only', async () => {
  const readme = await read('README.md');
  const en = JSON.parse(await read('public/locales/en.json'));
  const ar = JSON.parse(await read('public/locales/ar.json'));
  assert.match(readme, /There are no Windows or macOS builds, and no mobile app/);
  assert.doesNotMatch(readme, /KH_HOST|phone access|0\.0\.0\.0/i);
  assert.match(readme, /There is no mobile app or phone interface/);
  assert.match(en['guide.sections.safety.body'], /desktop-only/);
  assert.match(en['guide.sections.safety.body'], /There is no mobile app/);
  assert.match(ar['guide.sections.safety.body'], /\u0644\u0627 \u064A\u0648\u062C\u062F \u062A\u0637\u0628\u064A\u0642 \u0644\u0644\u062C\u0648\u0627\u0644/);
  assert.doesNotMatch(en['guide.sections.connect.body'], /browser/i);
  assert.doesNotMatch(ar['guide.sections.connect.body'], /\u0627\u0644\u0645\u062A\u0635\u0641\u062D|browser/i);
});

test('the internal server always binds to loopback', async (t) => {
  assert.equal(defaultConfig({ KH_HOST: '0.0.0.0' }).host, '127.0.0.1');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'known-host-desktop-only-'));
  const home = path.join(dir, 'home');
  const file = path.join(dir, 'known_hosts');
  await fs.mkdir(path.join(home, '.ssh'), { recursive: true });
  await fs.writeFile(file, '', { mode: 0o600 });
  const app = await startServer({
    home,
    file,
    backupDir: path.join(dir, 'backups'),
    port: 0,
    host: '0.0.0.0',
  });
  t.after(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  assert.equal(app.cfg.host, '127.0.0.1');
  assert.match(app.url, /^http:\/\/127\.0\.0\.1:\d+$/);
});
