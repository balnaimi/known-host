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

async function siteLocales() {
  const [en, ar, html, js, init, css] = await Promise.all([
    read('docs/locales/en.json').then(JSON.parse),
    read('docs/locales/ar.json').then(JSON.parse),
    read('docs/index.html'),
    read('docs/site.js'),
    read('docs/site-init.js'),
    read('docs/site.css'),
  ]);
  return { en, ar, html, js, init, css };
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

test('project website exposes matching English and Arabic locale files', async () => {
  const { en, ar } = await siteLocales();
  assert.deepEqual(Object.keys(en).sort(), Object.keys(ar).sort());
  assert.ok(Object.keys(en).length > 80);
  for (const [key, value] of Object.entries(en)) assert.equal(typeof value, 'string', key);
  for (const [key, value] of Object.entries(ar)) assert.equal(typeof value, 'string', key);
});

test('every landing page copy key exists in both website locale files', async () => {
  const { en, ar, html } = await siteLocales();
  const keys = new Set();
  for (const match of html.matchAll(/data-i18n(?:-alt|-aria-label|-content)?="([^"]+)"/g)) {
    keys.add(match[1]);
  }
  for (const key of keys) {
    assert.ok(key in en, `missing English website key: ${key}`);
    assert.ok(key in ar, `missing Arabic website key: ${key}`);
  }
  assert.ok(keys.size > 80);
});

test('project website defaults to English and loads both language files', async () => {
  const { html, js, init } = await siteLocales();
  assert.match(html, /<html lang="en" dir="ltr">/);
  assert.match(init, /var lang = 'en';/);
  assert.match(init, /known-host-site-lang/);
  assert.match(js, /locales\/en\.json/);
  assert.match(js, /locales\/ar\.json/);
});

test('landing page image styles preserve the screenshots aspect ratio', async () => {
  const { css } = await siteLocales();
  assert.match(css, /img\s*\{\s*max-width:\s*100%;\s*height:\s*auto;\s*display:\s*block;\s*\}/);
});

test('Arabic text lives only in the Arabic locale files', async () => {
  const arabic = /[\u0600-\u06FF]/;
  const extensions = new Set(['.js', '.mjs', '.cjs', '.json', '.md', '.html', '.css', '.sh', '.yml', '.yaml', '.desktop', '.txt']);
  const skipDirs = new Set(['.git', 'node_modules', '.cache', '.appdir', 'dist']);
  const skipFiles = new Set(['public/locales/ar.json', 'docs/locales/ar.json', 'package-lock.json']);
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
