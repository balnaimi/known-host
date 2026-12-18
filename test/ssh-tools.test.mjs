import assert from 'node:assert/strict';
import net from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';

import {
  checkTcp,
  isSafeNetworkHost,
  parseSshG,
  runSshEffective,
} from '../lib/ssh-tools.mjs';

test('parseSshG keeps ordered key/value pairs', () => {
  const parsed = parseSshG([
    'hostname 192.0.2.10',
    'identityfile ~/.ssh/id_one',
    'identityfile ~/.ssh/id_two',
    'user alice',
  ].join('\n'));
  assert.deepEqual(parsed, [
    { key: 'hostname', value: '192.0.2.10' },
    { key: 'identityfile', value: '~/.ssh/id_one' },
    { key: 'identityfile', value: '~/.ssh/id_two' },
    { key: 'user', value: 'alice' },
  ]);
});

test('ssh -G resolves a Host block from a custom config file', async (t) => {
  const probe = spawnSync('ssh', ['-V'], { encoding: 'utf8' });
  if (probe.error) {
    t.skip('OpenSSH client is not installed');
    return;
  }
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'known-host-sshg-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const config = path.join(dir, 'config');
  await fs.writeFile(config, [
    'Host demo',
    '    HostName 203.0.113.10',
    '    User alice',
    '    Port 2200',
    '    IdentityFile ~/.ssh/id_demo',
    '    ProxyJump nas',
    '',
  ].join('\n'));

  const result = runSshEffective({ alias: 'demo', configFile: config });
  assert.equal(result.alias, 'demo');
  assert.equal(result.resolved.hostname, '203.0.113.10');
  assert.equal(result.resolved.user, 'alice');
  assert.equal(result.resolved.port, '2200');
  assert.equal(result.resolved.proxyjump, 'nas');
  assert.equal(result.resolved.identityFile, '~/.ssh/id_demo');
  assert.ok(result.options.length > 20);
});

test('checkTcp detects local reachability and rejects bad input', async (t) => {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const port = server.address().port;

  const open = await checkTcp({ host: '127.0.0.1', port, timeoutMs: 1500 });
  assert.equal(open.reachable, true);
  assert.equal(open.error, null);

  await new Promise((resolve) => server.close(resolve));
  const closed = await checkTcp({ host: '127.0.0.1', port, timeoutMs: 500 });
  assert.equal(closed.reachable, false);
  assert.ok(closed.error);

  assert.throws(() => checkTcp({ host: '-oProxyCommand=x', port: 22 }), /Invalid hostname/);
  assert.throws(() => checkTcp({ host: 'localhost', port: 70000 }), /Invalid TCP port/);
  assert.equal(isSafeNetworkHost('[::1]'), true);
  assert.equal(isSafeNetworkHost('bad host'), false);
});
