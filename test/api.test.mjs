import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { hashHost } from '../lib/known-hosts.mjs';
import { startServer } from '../server.mjs';

const b64 = (value) => Buffer.from(value).toString('base64');
const KEY_1 = b64('ed25519-key-one-0001');
const KEY_2 = b64('rsa-key-two-00000002');
const KEY_3 = b64('ed25519-key-three-003');
const KEY_4 = b64('ed25519-key-four-00004');
const SALT = b64('fedcba9876543210jihg');
const HIDDEN = 'hidden.lan';
const HASHED = `|1|${SALT}|${hashHost(HIDDEN, SALT)}`;

const FIXTURE = [
  `192.168.1.10 ssh-ed25519 ${KEY_1}`,
  `192.168.1.10 ssh-rsa ${KEY_2}`,
  `192.168.1.20,alias.lan ssh-ed25519 ${KEY_3}`,
  `${HASHED} ssh-ed25519 ${KEY_4}`,
].join('\n') + '\n';

async function setup(t, { config = null, allowShutdown = false, updateCheck = null } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'known-host-test-'));
  const file = path.join(dir, 'known_hosts');
  const backupDir = path.join(dir, 'backups');
  const home = path.join(dir, 'home');
  await fs.mkdir(path.join(home, '.ssh'), { recursive: true });
  await fs.writeFile(file, FIXTURE, { mode: 0o600 });
  if (config !== null) await fs.writeFile(path.join(home, '.ssh', 'config'), config, { mode: 0o600 });
  const app = await startServer({ file, backupDir, home, port: 0, host: '127.0.0.1', maxBackups: 10, allowShutdown, updateCheck });
  t.after(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const json = async (pathname, options = {}) => {
    const response = await fetch(app.url + pathname, {
      ...options,
      headers: { 'content-type': 'application/json', ...(options.headers || {}) },
    });
    const body = await response.json();
    return { response, body };
  };

  return { dir, file, backupDir, app, json };
}

test('API: state, deletion, backup, restore and guards', async (t) => {
  const { file, backupDir, app, json } = await setup(t);

  const state = await json('/api/state');
  assert.equal(state.response.status, 200);
  assert.equal(state.body.ok, true);
  assert.equal(state.body.stats.servers, 3);
  assert.equal(state.body.stats.keys, 4);
  assert.equal(state.body.groups.length, 4);
  assert.ok(state.body.file.sha256);
  assert.equal(state.body.file.writable, true);
  assert.equal(state.body.meta.hashSupport, true);

  const html = await fetch(app.url + '/');
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-type'), /text\/html/);
  assert.match(await html.text(), /known_hosts/);

  const traversal = await fetch(app.url + '/..%2f..%2fserver.mjs');
  assert.ok([403, 404].includes(traversal.status));

  const stale = await json('/api/delete', {
    method: 'POST',
    body: JSON.stringify({ expectedSha256: 'deadbeef', targets: [{ line: 1, whole: true }] }),
  });
  assert.equal(stale.response.status, 409);
  assert.equal(stale.body.error, 'stale-file');

  const removed = await json('/api/delete', {
    method: 'POST',
    body: JSON.stringify({
      expectedSha256: state.body.file.sha256,
      targets: [{ line: 1, whole: true }, { line: 2, whole: true }],
    }),
  });
  assert.equal(removed.response.status, 200);
  assert.equal(removed.body.removed.lines, 2);
  assert.equal(removed.body.removed.hosts, 2);
  assert.ok(removed.body.backup.name.startsWith('known_hosts.'));
  assert.equal(removed.body.state.stats.keys, 2);

  const afterDelete = await fs.readFile(file, 'utf8');
  assert.doesNotMatch(afterDelete, /192\.168\.1\.10/);
  assert.match(afterDelete, /alias\.lan/);
  assert.equal(afterDelete.split('\n').filter(Boolean).length, 2);

  const backups = await json('/api/backups');
  assert.equal(backups.body.backups.length, 1);
  assert.equal(backups.body.backups[0].meta.reason, 'delete');
  assert.deepEqual(backups.body.backups[0].meta.names, ['192.168.1.10']);

  const backupFile = await fs.readFile(path.join(backupDir, backups.body.backups[0].name), 'utf8');
  assert.equal(backupFile, FIXTURE);

  const restored = await json('/api/restore', {
    method: 'POST',
    body: JSON.stringify({
      name: backups.body.backups[0].name,
      expectedSha256: removed.body.state.file.sha256,
    }),
  });
  assert.equal(restored.response.status, 200);
  assert.equal(await fs.readFile(file, 'utf8'), FIXTURE);
  assert.equal(restored.body.state.stats.keys, 4);

  const afterRestore = await json('/api/backups');
  assert.equal(afterRestore.body.backups.length, 2);
  assert.equal(afterRestore.body.backups[0].meta.reason, 'restore');
});

test('API: hashed hosts can be revealed by name', async (t) => {
  const { json } = await setup(t);

  const match = await json('/api/reveal', {
    method: 'POST',
    body: JSON.stringify({ name: HIDDEN }),
  });
  assert.equal(match.response.status, 200);
  assert.equal(match.body.matches.length, 1);
  assert.equal(match.body.matches[0].line, 4);

  const miss = await json('/api/reveal', {
    method: 'POST',
    body: JSON.stringify({ name: 'not-hidden.lan' }),
  });
  assert.equal(miss.body.matches.length, 0);
});

test('API: rejects bad input and never leaves a broken file', async (t) => {
  const { file, json } = await setup(t);
  const state = await json('/api/state');

  const badTarget = await json('/api/delete', {
    method: 'POST',
    body: JSON.stringify({ expectedSha256: state.body.file.sha256, targets: [{ line: 3, host: 'nope.lan' }] }),
  });
  assert.equal(badTarget.response.status, 409);
  assert.equal(await fs.readFile(file, 'utf8'), FIXTURE);

  const emptyTargets = await json('/api/delete', {
    method: 'POST',
    body: JSON.stringify({ expectedSha256: state.body.file.sha256, targets: [] }),
  });
  assert.equal(emptyTargets.response.status, 400);

  const noHosts = await json('/api/scan', { method: 'POST', body: JSON.stringify({ hosts: [] }) });
  assert.equal(noHosts.response.status, 400);

  const badBackup = await json('/api/restore', {
    method: 'POST',
    body: JSON.stringify({ name: '../../etc/passwd' }),
  });
  assert.equal(badBackup.response.status, 400);
});

test('API: deleting one host keeps the other host on a shared line', async (t) => {
  const { file, json } = await setup(t);
  const state = await json('/api/state');

  const response = await json('/api/delete', {
    method: 'POST',
    body: JSON.stringify({
      expectedSha256: state.body.file.sha256,
      targets: [{ line: 3, host: '192.168.1.20' }],
    }),
  });
  assert.equal(response.response.status, 200);
  assert.equal(response.body.removed.hosts, 1);
  assert.equal(response.body.removed.lines, 0);
  const text = await fs.readFile(file, 'utf8');
  assert.match(text, /alias\.lan ssh-ed25519/);
  assert.doesNotMatch(text, /192\.168\.1\.20/);
});


const CONFIG = `# SSH configuration file
Host devserver
    HostName 192.168.30.35
    User mrn

Host Termix
    HostName termix.majlis.lab
    User mrn
    PreferredAuthentications keyboard-interactive,password
`;

async function readConfig(home) {
  return fs.readFile(path.join(home, '.ssh', 'config'), 'utf8');
}

test('API: reads SSH config blocks and metadata', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'known-host-cfg-'));
  const home = path.join(dir, 'home');
  await fs.mkdir(path.join(home, '.ssh'), { recursive: true });
  await fs.writeFile(path.join(home, '.ssh', 'config'), CONFIG, { mode: 0o600 });
  await fs.writeFile(path.join(home, '.ssh', 'known_hosts'), FIXTURE, { mode: 0o600 });
  const app = await startServer({ home, port: 0, host: '127.0.0.1', backupDir: path.join(dir, 'backups') });
  t.after(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const response = await fetch(app.url + '/api/config');
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.stats.hosts, 2);
  assert.equal(body.blocks[0].aliases[0], 'devserver');
  assert.equal(body.blocks[1].hostName, 'termix.majlis.lab');
  assert.equal(body.blocks[1].extra, 'PreferredAuthentications keyboard-interactive,password');
  assert.match(body.raw, /^# SSH configuration file/);
  assert.equal(body.file.kind, 'config');
});

test('API: creates, edits, deletes and restores Host blocks with config backups', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'known-host-cfg-'));
  const home = path.join(dir, 'home');
  await fs.mkdir(path.join(home, '.ssh'), { recursive: true });
  await fs.writeFile(path.join(home, '.ssh', 'config'), CONFIG, { mode: 0o600 });
  const app = await startServer({ home, port: 0, host: '127.0.0.1', backupDir: path.join(dir, 'backups') });
  t.after(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const json = async (pathname, options = {}) => {
    const response = await fetch(app.url + pathname, {
      ...options,
      headers: { 'content-type': 'application/json', ...(options.headers || {}) },
    });
    return { response, body: await response.json() };
  };

  const initial = await json('/api/config');
  const created = await json('/api/config/host', {
    method: 'POST',
    body: JSON.stringify({
      expectedSha256: initial.body.file.sha256,
      action: 'create',
      host: { aliases: 'nas', hostName: '192.168.30.20', user: 'admin', port: '2222', identityFile: '~/.ssh/id_ed25519', extra: 'ProxyJump bastion' },
    }),
  });
  assert.equal(created.response.status, 200);
  assert.equal(created.body.state.stats.hosts, 3);
  let text = await readConfig(home);
  assert.match(text, /Host nas\n    HostName 192\.168\.30\.20\n    User admin\n    Port 2222\n    IdentityFile ~\/\.ssh\/id_ed25519\n    ProxyJump bastion/);

  const duplicate = await json('/api/config/host', {
    method: 'POST',
    body: JSON.stringify({
      expectedSha256: created.body.state.file.sha256,
      action: 'create',
      host: { aliases: 'devserver', hostName: '10.0.0.9' },
    }),
  });
  assert.equal(duplicate.response.status, 400);
  assert.equal(duplicate.body.error, 'duplicate-alias');
  assert.equal(duplicate.body.details.alias, 'devserver');

  const updated = await json('/api/config/host', {
    method: 'POST',
    body: JSON.stringify({
      expectedSha256: created.body.state.file.sha256,
      action: 'update',
      blockId: 'h1',
      host: { aliases: 'Termix', hostName: 'termix.majlis.lab', user: 'root', extra: 'PreferredAuthentications keyboard-interactive,password' },
    }),
  });
  assert.equal(updated.response.status, 200);
  text = await readConfig(home);
  assert.match(text, /Host Termix\n    HostName termix\.majlis\.lab\n    User root\n    PreferredAuthentications/);
  assert.match(text, /Host devserver/);

  const stale = await json('/api/config/host', {
    method: 'POST',
    body: JSON.stringify({
      expectedSha256: initial.body.file.sha256,
      action: 'update',
      blockId: 'h0',
      host: { aliases: 'devserver' },
    }),
  });
  assert.equal(stale.response.status, 409);

  const backups = await json('/api/backups?target=config');
  assert.equal(backups.body.target, 'config');
  assert.ok(backups.body.backups.length >= 2);
  assert.ok(backups.body.backups.every((backup) => backup.name.startsWith('config.')));
  assert.equal(backups.body.backups[0].meta.reason, 'config-edit');

  const knownBackups = await json('/api/backups');
  assert.equal(knownBackups.body.target, 'known_hosts');
  assert.ok(knownBackups.body.backups.every((backup) => backup.name.startsWith('known_hosts.')));

  const configBackup = backups.body.backups.find((backup) => backup.meta.reason === 'config-create');
  const restored = await json('/api/restore', {
    method: 'POST',
    body: JSON.stringify({ name: configBackup.name, target: 'config', expectedSha256: updated.body.state.file.sha256 }),
  });
  assert.equal(restored.response.status, 200);
  assert.equal(restored.body.target, 'config');
  text = await readConfig(home);
  assert.doesNotMatch(text, /Host nas/);
  assert.match(text, /Host devserver/);

  const removed = await json('/api/config/host', {
    method: 'POST',
    body: JSON.stringify({ expectedSha256: restored.body.state.file.sha256, action: 'delete', blockId: 'h0' }),
  });
  assert.equal(removed.response.status, 200);
  text = await readConfig(home);
  assert.doesNotMatch(text, /Host devserver/);
  assert.match(text, /# SSH configuration file/);
});

test('API: creates the SSH config file when it does not exist', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'known-host-cfg-'));
  const home = path.join(dir, 'home');
  await fs.mkdir(home, { recursive: true });
  const app = await startServer({ home, port: 0, host: '127.0.0.1', backupDir: path.join(dir, 'backups') });
  t.after(async () => {
    await app.close();
    await fs.rm(dir, { recursive: true, force: true });
  });

  const initial = await (await fetch(app.url + '/api/config')).json();
  assert.equal(initial.file.exists, false);
  const created = await fetch(app.url + '/api/config/host', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      expectedSha256: null,
      action: 'create',
      host: { aliases: 'first', hostName: '10.0.0.1' },
    }),
  });
  assert.equal(created.status, 200);
  assert.equal(await readConfig(home), 'Host first\n    HostName 10.0.0.1\n');
});


test('API: ping identifies the app and shutdown is opt-in', async (t) => {
  const { json } = await setup(t);
  const ping = await json('/api/ping');
  assert.equal(ping.response.status, 200);
  assert.equal(ping.body.app, 'known-host');
  assert.ok(ping.body.version);
  assert.equal(ping.body.canQuit, false);

  const state = await json('/api/state');
  assert.equal(state.body.meta.canQuit, false);

  const denied = await json('/api/shutdown', { method: 'POST', body: '{}' });
  assert.equal(denied.response.status, 403);
  assert.equal(denied.body.error, 'shutdown-disabled');
});

test('API: AppImage mode exposes canQuit', async (t) => {
  const { json, app } = await setup(t, { allowShutdown: true });
  const state = await json('/api/state');
  assert.equal(state.body.meta.canQuit, true);
  const config = await json('/api/config');
  assert.equal(config.body.meta.canQuit, true);
  const ping = await json('/api/ping');
  assert.equal(ping.body.canQuit, true);
  assert.equal(ping.body.app, 'known-host');
  // Do not call /api/shutdown here: it terminates the test process by design.
  assert.ok(app);
});

test('API: update checks use the configured checker', async (t) => {
  const { json } = await setup(t, {
    updateCheck: async ({ currentVersion }) => ({
      currentVersion,
      latestVersion: '9.9.9',
      updateAvailable: true,
      releaseUrl: 'https://github.com/balnaimi/known-host/releases/tag/v9.9.9',
    }),
  });
  const result = await json('/api/update-check');
  assert.equal(result.response.status, 200);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.updateAvailable, true);
  assert.equal(result.body.latestVersion, '9.9.9');
  assert.deepEqual(result.body.releaseUrl, 'https://github.com/balnaimi/known-host/releases/tag/v9.9.9');
});

test('API: update-check failures are reported without crashing', async (t) => {
  const { json } = await setup(t, {
    updateCheck: async () => { throw new Error('offline'); },
  });
  const result = await json('/api/update-check');
  assert.equal(result.response.status, 502);
  assert.equal(result.body.ok, false);
  assert.equal(result.body.error, 'update-check-failed');
});
