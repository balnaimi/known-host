import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function read(relative) {
  return fs.readFile(path.join(root, relative), 'utf8');
}

async function locales() {
  const [en, ar, html, app] = await Promise.all([
    read('public/locales/en.json').then(JSON.parse),
    read('public/locales/ar.json').then(JSON.parse),
    read('public/index.html'),
    read('public/app.js'),
  ]);
  return { en, ar, html, app };
}

test('English and Arabic locale files expose the same keys', async () => {
  const { en, ar } = await locales();
  assert.deepEqual(Object.keys(en).sort(), Object.keys(ar).sort());
  assert.ok(Object.keys(en).length > 200);
  for (const [key, value] of Object.entries(en)) assert.equal(typeof value, 'string', key);
  for (const [key, value] of Object.entries(ar)) assert.equal(typeof value, 'string', key);
});

test('translation placeholders match between locales', async () => {
  const { en, ar } = await locales();
  const placeholders = (value) => [...String(value).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const key of Object.keys(en)) {
    assert.deepEqual(placeholders(ar[key]), placeholders(en[key]), key);
  }
});

test('every literal UI key exists in both locale files', async () => {
  const { en, ar, html, app } = await locales();
  const keys = new Set();
  for (const match of html.matchAll(/\bdata-i18n(?:-html|-placeholder|-title|-aria-label)?="([^"]+)"/g)) {
    keys.add(match[1]);
  }
  for (const match of app.matchAll(/\bt\(\s*['"]([^'"]+)['"]/g)) {
    keys.add(match[1]);
  }
  for (const key of keys) {
    assert.ok(key in en, `missing English key: ${key}`);
    assert.ok(key in ar, `missing Arabic key: ${key}`);
  }
  assert.ok(keys.size > 200);
});

test('interface defaults to English and left-to-right', async () => {
  const { html, app } = await locales();
  assert.match(html, /<html lang="en" dir="ltr" data-theme="dark">/);
  assert.match(app, /lang: storage\.get\('kh-lang'\) === 'ar' \? 'ar' : 'en'/);
  assert.match(app, /\/locales\/en\.json/);
  assert.match(app, /\/locales\/ar\.json/);
});

test('Arabic text lives only in the Arabic locale file', async () => {
  const arabic = /[\u0600-\u06FF]/;
  const extensions = new Set(['.js', '.mjs', '.cjs', '.json', '.md', '.html', '.css', '.sh', '.yml', '.yaml', '.desktop', '.txt']);
  const skipDirs = new Set(['.git', 'node_modules', '.cache', '.appdir', 'dist', 'docs']);
  const skipFiles = new Set(['public/locales/ar.json', 'package-lock.json']);
  const hits = [];

  async function walk(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) await walk(path.join(dir, entry.name));
        continue;
      }
      const relative = path.relative(root, path.join(dir, entry.name)).split(path.sep).join('/');
      if (skipFiles.has(relative)) continue;
      if (!extensions.has(path.extname(entry.name))) continue;
      const text = await read(relative);
      if (arabic.test(text)) hits.push(relative);
    }
  }

  await walk(root);
  assert.deepEqual(hits, []);
});
