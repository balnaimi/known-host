import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractReleaseNotes } from '../lib/release-notes.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function changelog() {
  return fs.readFile(path.join(root, 'CHANGELOG.md'), 'utf8');
}

test('the current package version has a CHANGELOG.md section', async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
  const text = await changelog();
  assert.match(text, new RegExp(`^## \\[${pkg.version.replaceAll('.', '\\.')}\\]`, 'm'));
});

test('release notes for 1.4.0 include the rename and comparison link', async () => {
  const notes = extractReleaseNotes(await changelog(), '1.4.0');
  assert.match(notes, /Platform:\*\* Linux x86_64 only/);
  assert.match(notes, /no mobile app/);
  assert.match(notes, /Renamed the application from SSH Manager to known-host/);
  assert.match(notes, /migrated automatically/);
  assert.match(notes, /compare\/v1\.3\.0\.\.\.v1\.4\.0/);
  assert.doesNotMatch(notes, /^## /m);
});

test('release notes for the initial 1.3.0 release use the commit history link', async () => {
  const notes = extractReleaseNotes(await changelog(), '1.3.0');
  assert.match(notes, /Initial public release/);
  assert.match(notes, /commits\/v1\.3\.0/);
  assert.match(notes, /known_hosts browser/);
});

test('release notes for 1.4.1 mention the transparent icon fix', async () => {
  const notes = extractReleaseNotes(await changelog(), '1.4.1');
  assert.match(notes, /transparent background/);
  assert.match(notes, /compare\/v1\.4\.0\.\.\.v1\.4\.1/);
});

test('release notes for 1.12.0 describe modes and key actions', async () => {
  const notes = extractReleaseNotes(await changelog(), '1.12.0');
  assert.match(notes, /Simple and Advanced interface modes/);
  assert.match(notes, /ssh-copy-id/);
  assert.match(notes, /Profile-backed preferences/);
  assert.match(notes, /compare\/v1\.11\.0\.\.\.v1\.12\.0/);
});

test('release notes for 1.13.0 describe the key picker and context menus', async () => {
  const notes = extractReleaseNotes(await changelog(), '1.13.0');
  assert.match(notes, /IdentityFile key picker/);
  assert.match(notes, /context menus/i);
  assert.match(notes, /right-click/i);
  assert.match(notes, /compare\/v1\.12\.0\.\.\.v1\.13\.0/);
});

test('release notes for 1.11.0 describe the SSH keys view', async () => {
  const notes = extractReleaseNotes(await changelog(), '1.11.0');
  assert.match(notes, /SSH keys view/);
  assert.match(notes, /ssh-copy-id/);
  assert.match(notes, /compare\/v1\.10\.0\.\.\.v1\.11\.0/);
});

test('release notes for 1.10.0 describe the desktop-only policy', async () => {
  const notes = extractReleaseNotes(await changelog(), '1.10.0');
  assert.match(notes, /desktop-only/);
  assert.match(notes, /127\.0\.0\.1/);
  assert.match(notes, /compare\/v1\.9\.0\.\.\.v1\.10\.0/);
});

test('release notes for 1.9.0 describe in-app update downloads', async () => {
  const notes = extractReleaseNotes(await changelog(), '1.9.0');
  assert.match(notes, /Download update/);
  assert.match(notes, /SHA-256/);
  assert.match(notes, /compare\/v1\.8\.0\.\.\.v1\.9\.0/);
});

test('release notes for 1.8.0 describe the built-in user guide', async () => {
  const notes = extractReleaseNotes(await changelog(), '1.8.0');
  assert.match(notes, /Built-in user guide/);
  assert.match(notes, /English and Arabic/);
  assert.match(notes, /compare\/v1\.7\.1\.\.\.v1\.8\.0/);
});

test('release notes for 1.7.1 document the GPL relicensing', async () => {
  const notes = extractReleaseNotes(await changelog(), '1.7.1');
  assert.match(notes, /GPL-3\.0-or-later/);
  assert.match(notes, /compare\/v1\.7\.0\.\.\.v1\.7\.1/);
});

test('release notes for 1.7.0 describe the new connection and diagnostics tools', async () => {
  const notes = extractReleaseNotes(await changelog(), '1.7.0');
  assert.match(notes, /Connect to a host/);
  assert.match(notes, /ssh -G/);
  assert.match(notes, /Server-Sent Events/);
  assert.match(notes, /compare\/v1\.6\.0\.\.\.v1\.7\.0/);
});

test('release notes for 1.6.0 mention the Electron and Node updates', async () => {
  const notes = extractReleaseNotes(await changelog(), '1.6.0');
  assert.match(notes, /Electron runtime from 44\.0\.0 to 45\.8\.2/);
  assert.match(notes, /Node 24 and 26/);
  assert.match(notes, /compare\/v1\.5\.0\.\.\.v1\.6\.0/);
});

test('release notes for 1.5.0 mention update checking', async () => {
  const notes = extractReleaseNotes(await changelog(), '1.5.0');
  assert.match(notes, /Automatic update check/);
  assert.match(notes, /Check for updates/);
  assert.match(notes, /compare\/v1\.4\.1\.\.\.v1\.5\.0/);
});

test('release note extraction rejects an undocumented version', async () => {
  assert.throws(() => extractReleaseNotes('# Changelog\n', '9.9.9'), /CHANGELOG\.md has no release notes/);
});
