import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PREFERENCE_KEYS, Preferences, normalizePreferences } = require('../electron/preferences.cjs');

test('profile preferences persist the interface mode and known keys', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'known-host-preferences-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'preferences.json');
  const first = new Preferences(file);
  assert.equal(first.get('kh-mode'), null);
  assert.equal(first.set('kh-mode', 'advanced'), true);
  assert.equal(first.set('kh-lang', 'ar'), true);
  const second = new Preferences(file);
  assert.equal(second.get('kh-mode'), 'advanced');
  assert.equal(second.get('kh-lang'), 'ar');
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), {
    'kh-mode': 'advanced',
    'kh-lang': 'ar',
  });
});

test('preferences ignore unknown keys, non-string values, and oversized values', () => {
  assert.equal(normalizePreferences({ 'kh-mode': 'advanced', other: 'x', 'kh-lang': 1 }).other, undefined);
  assert.equal(normalizePreferences({ 'kh-mode': 'advanced', other: 'x', 'kh-lang': 1 })['kh-lang'], undefined);
  assert.equal(normalizePreferences({ 'kh-mode': 'x'.repeat(1000) })['kh-mode'].length, 512);
  assert.equal(PREFERENCE_KEYS.has('kh-mode'), true);
  assert.equal(PREFERENCE_KEYS.has('other'), false);
  const dir = os.tmpdir();
  const prefs = new Preferences(path.join(dir, 'known-host-invalid-preferences.json'));
  assert.equal(prefs.set('other', 'x'), false);
  assert.equal(prefs.set('kh-mode', 1), false);
  assert.equal(prefs.get('kh-mode'), null);
});
