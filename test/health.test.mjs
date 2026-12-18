import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { inspectSshHealth, resolveIdentityPath } from '../lib/health.mjs';

const b64 = (value) => Buffer.from(value).toString('base64');

async function makeHome() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'known-host-health-'));
  const home = path.join(dir, 'home');
  const sshDir = path.join(home, '.ssh');
  await fs.mkdir(sshDir, { recursive: true });
  return { dir, home, sshDir };
}

test('resolveIdentityPath expands home and user tokens', () => {
  assert.equal(resolveIdentityPath('~/.ssh/id_demo', '/home/alice', 'alice'), '/home/alice/.ssh/id_demo');
  assert.equal(resolveIdentityPath('%d/.ssh/id_demo', '/home/alice', 'alice'), '/home/alice/.ssh/id_demo');
  assert.equal(resolveIdentityPath('/keys/%u/id', '/home/alice', 'alice'), '/keys/alice/id');
  assert.equal(resolveIdentityPath('%h/id', '/home/alice', 'alice'), null);
  assert.equal(resolveIdentityPath('relative/id', '/home/alice', 'alice'), null);
});

test('health checks report permission, identity and algorithm warnings', async (t) => {
  const { dir, home, sshDir } = await makeHome();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(sshDir, 'known_hosts'), [
    `192.0.2.10 ssh-ed25519 ${b64('ed25519-key')}`,
    `legacy.example ssh-dss ${b64('legacy-dsa-key-00003')}`,
  ].join('\n') + '\n');
  await fs.writeFile(path.join(sshDir, 'config'), [
    'Host demo',
    '    HostName 192.0.2.10',
    '    IdentityFile ~/.ssh/id_demo',
    '    HostKeyAlgorithms ssh-rsa',
    '',
    'Host demo2',
    '    HostName 192.0.2.11',
    '    IdentityFile ~/.ssh/id_demo',
    '',
  ].join('\n'));
  await fs.writeFile(path.join(sshDir, 'id_demo'), 'not-a-real-key');
  await fs.chmod(sshDir, 0o755);
  await fs.chmod(path.join(sshDir, 'id_demo'), 0o644);
  await fs.chmod(path.join(sshDir, 'known_hosts'), 0o600);
  await fs.chmod(path.join(sshDir, 'config'), 0o600);

  const result = await inspectSshHealth({ home, env: {} });
  assert.ok(result.summary.warnings >= 3);
  assert.equal(result.directories[0].severity, 'warn');
  assert.match(result.directories[0].fix, /^chmod 700 /);
  assert.equal(result.identities.length, 1);
  assert.deepEqual(result.identities[0].aliases, ['demo', 'demo2']);
  assert.equal(result.identities[0].alias, 'demo');
  assert.equal(result.identities[0].problem, 'permissions');
  assert.match(result.identities[0].fix, /^chmod 600 /);
  assert.equal(result.weakAlgorithms.knownHosts.length, 1);
  assert.equal(result.weakAlgorithms.config.length, 1);
  assert.equal(result.agent.status, 'not-running');
});

test('health checks are quiet for a restricted, conventional setup', async (t) => {
  const { dir, home, sshDir } = await makeHome();
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(sshDir, 'known_hosts'), `192.0.2.10 ssh-ed25519 ${b64('ed25519-key')}\n`);
  await fs.writeFile(path.join(sshDir, 'config'), 'Host demo\n    HostName 192.0.2.10\n    HostKeyAlgorithms -ssh-rsa,ssh-ed25519\n');
  await fs.chmod(sshDir, 0o700);
  await fs.chmod(path.join(sshDir, 'known_hosts'), 0o600);
  await fs.chmod(path.join(sshDir, 'config'), 0o600);

  const result = await inspectSshHealth({ home, env: {} });
  assert.equal(result.summary.warnings, 0);
  assert.equal(result.summary.errors, 0);
  assert.equal(result.identities.length, 0);
  assert.equal(result.weakAlgorithms.severity, 'ok');
  assert.equal(result.agent.status, 'not-running');
});
