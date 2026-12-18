import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { startServer } from '../server.mjs';

const b64 = (value) => Buffer.from(value).toString('base64');
const KEY_1 = b64('ed25519-key-one');
const KEY_2 = b64('ed25519-key-two');
const KEY_3 = b64('replacement-key');

const FIXTURE = [
  `192.168.10.20 ssh-ed25519 ${KEY_1}`,
  `192.168.10.20 ssh-rsa ${KEY_2}`,
  `192.168.10.21 ssh-ed25519 ${KEY_1}`,
  `legacy.test ssh-dss ${KEY_2}`,
].join('\n') + '\n';

async function setup(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'known-host-diagnostics-'));
  const home = path.join(dir, 'home');
  const sshDir = path.join(home, '.ssh');
  await fs.mkdir(sshDir, { recursive: true });
  const file = path.join(sshDir, 'known_hosts');
  const config = path.join(sshDir, 'config');
  await fs.writeFile(file, FIXTURE, { mode: 0o600 });
  await fs.writeFile(config, [
    'Host demo',
    '    HostName 192.168.10.20',
    '    User alice',
    '    Port 2200',
    '    IdentityFile ~/.ssh/id_demo',
    '    HostKeyAlgorithms ssh-rsa',
    '',
  ].join('\n'), { mode: 0o600 });
  await fs.writeFile(path.join(sshDir, 'id_demo'), 'not-a-real-key', { mode: 0o644 });
  await fs.chmod(sshDir, 0o755);
  const app = await startServer({
    file,
    configFile: config,
    backupDir: path.join(dir, 'backups'),
    home,
    port: 0,
    host: '127.0.0.1',
  });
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
  return { dir, home, sshDir, file, config, app, json };
}

test('API: replace-key swaps one host and keeps other entries', async (t) => {
  const { file, json } = await setup(t);
  const state = await json('/api/state');
  const response = await json('/api/replace-key', {
    method: 'POST',
    body: JSON.stringify({
      host: '192.168.10.20',
      expectedSha256: state.body.file.sha256,
      keys: [{ type: 'ssh-ed25519', keyBase64: KEY_3 }],
    }),
  });
  assert.equal(response.response.status, 200);
  assert.equal(response.body.ok, true);
  assert.equal(response.body.replaced.lines, 2);
  assert.equal(response.body.replaced.keys, 1);
  assert.equal(response.body.backup.reason, 'replace-key');
  const text = await fs.readFile(file, 'utf8');
  assert.doesNotMatch(text, new RegExp(`192\\.168\\.10\\.20 ssh-ed25519 ${KEY_1}`));
  assert.doesNotMatch(text, /192\.168\.10\.20 ssh-rsa/);
  assert.match(text, new RegExp(`192\\.168\\.10\\.20 ssh-ed25519 ${KEY_3}`));
  assert.match(text, /192\.168\.10\.21 ssh-ed25519/);
  assert.match(text, /legacy\.test ssh-dss/);

  const stale = await json('/api/replace-key', {
    method: 'POST',
    body: JSON.stringify({
      host: '192.168.10.20',
      expectedSha256: state.body.file.sha256,
      keys: [{ type: 'ssh-ed25519', keyBase64: KEY_3 }],
    }),
  });
  assert.equal(stale.response.status, 409);
  assert.equal(stale.body.error, 'stale-file');
});

test('API: health reports local checks', async (t) => {
  const { json } = await setup(t);
  const health = await json('/api/health');
  assert.equal(health.response.status, 200);
  assert.equal(health.body.ok, true);
  assert.ok(health.body.summary.warnings >= 3);
  assert.equal(health.body.files.length, 2);
  assert.equal(health.body.identities[0].problem, 'permissions');
  assert.equal(health.body.weakAlgorithms.knownHosts.length, 1);
  assert.ok(['not-running', 'empty', 'running', 'unavailable', 'socket-missing', 'socket-invalid', 'unreachable'].includes(health.body.agent.status));
});

test('API: ssh -G resolves effective settings and TCP checks work', async (t) => {
  const { json } = await setup(t);
  const effective = await json('/api/ssh/effective', {
    method: 'POST',
    body: JSON.stringify({ alias: 'demo' }),
  });
  assert.equal(effective.response.status, 200);
  assert.equal(effective.body.resolved.hostname, '192.168.10.20');
  assert.equal(effective.body.resolved.user, 'alice');
  assert.equal(effective.body.resolved.port, '2200');
  assert.ok(effective.body.options.length > 20);

  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const tcp = await json('/api/ssh/tcp-check', {
    method: 'POST',
    body: JSON.stringify({ host: '127.0.0.1', port: server.address().port }),
  });
  assert.equal(tcp.response.status, 200);
  assert.equal(tcp.body.reachable, true);

  const bad = await json('/api/ssh/tcp-check', {
    method: 'POST',
    body: JSON.stringify({ host: '-bad', port: 22 }),
  });
  assert.equal(bad.response.status, 400);
  assert.equal(bad.body.error, 'bad-host');
});

test('API: SSE announces external known_hosts changes', async (t) => {
  const { file, app } = await setup(t);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const response = await fetch(`${app.url}/api/events`, { signal: controller.signal });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const readUntil = async (pattern, timeoutMs = 3000) => {
    const deadline = Date.now() + timeoutMs;
    while (!pattern.test(buffer)) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(`SSE timeout; received: ${buffer}`);
      const chunk = await Promise.race([
        reader.read(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('SSE read timeout')), remaining)),
      ]);
      if (chunk.done) throw new Error('SSE stream ended early');
      buffer += decoder.decode(chunk.value, { stream: true });
    }
  };

  await readUntil(/connected/);
  await fs.appendFile(file, `192.168.10.30 ssh-ed25519 ${b64('new-host-key')}\n`);
  await readUntil(/event:\s*files/);
  assert.match(buffer, /"targets":\["known_hosts"\]/);
  controller.abort();
  await reader.cancel().catch(() => {});
});
