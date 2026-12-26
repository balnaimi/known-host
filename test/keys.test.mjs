import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { fingerprintOf } from '../lib/known-hosts.mjs';
import { inspectSshKeys } from '../lib/keys.mjs';
import { startServer } from '../server.mjs';

const PRIVATE_SENTINEL = 'PRIVATE-KEY-CONTENT-MUST-NOT-LEAK';

function encodeBlob(type, data) {
  const typeBuffer = Buffer.from(type, 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(typeBuffer.length);
  return Buffer.concat([length, typeBuffer, Buffer.from(data)]).toString('base64');
}

function publicKey(type, data, comment = '') {
  const base64 = encodeBlob(type, data);
  return { type, base64, line: `${type} ${base64}${comment ? ` ${comment}` : ''}` };
}

async function makeHome(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'known-host-keys-'));
  const home = path.join(dir, 'home');
  const sshDir = path.join(home, '.ssh');
  await fs.mkdir(sshDir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return { dir, home, sshDir };
}

test('lists public keys, fingerprints, config usage and private-key status', async (t) => {
  const { home, sshDir } = await makeHome(t);
  const demo = publicKey('ssh-ed25519', 'demo-public-blob', 'demo@laptop');
  const unused = publicKey('ssh-rsa', 'unused-public-blob', 'backup@laptop');
  const publicOnly = publicKey('ssh-ed25519', 'public-only-blob', '');
  await fs.writeFile(path.join(sshDir, 'config'), [
    'Host alpha',
    '    IdentityFile ~/.ssh/id_demo',
    'Host beta',
    '    IdentityFile ~/.ssh/id_demo',
    'Host gamma',
    '    IdentityFile ~/.ssh/id_missing',
    'Host *',
    '    IdentityFile ~/.ssh/id_demo',
    '',
  ].join('\n'));
  await fs.writeFile(path.join(sshDir, 'id_demo'), `-----BEGIN OPENSSH PRIVATE KEY-----\n${PRIVATE_SENTINEL}\n`);
  await fs.writeFile(path.join(sshDir, 'id_demo.pub'), `${demo.line}\n`);
  await fs.chmod(path.join(sshDir, 'id_demo'), 0o644);
  await fs.writeFile(path.join(sshDir, 'id_unused'), `-----BEGIN OPENSSH PRIVATE KEY-----\n${PRIVATE_SENTINEL}\n`);
  await fs.writeFile(path.join(sshDir, 'id_unused.pub'), `${unused.line}\n`);
  await fs.chmod(path.join(sshDir, 'id_unused'), 0o600);
  await fs.writeFile(path.join(sshDir, 'id_publiconly.pub'), `${publicOnly.line}\n`);

  const result = await inspectSshKeys({ home });
  assert.equal(result.shellHome, os.homedir());
  assert.deepEqual(result.targets, ['alpha', 'beta', 'gamma']);
  assert.equal(result.keys.length, 3);
  assert.equal(result.summary.keys, 3);
  assert.equal(result.summary.used, 1);
  assert.equal(result.summary.privateWarnings, 1);

  const demoKey = result.keys[0];
  assert.equal(demoKey.publicPath, path.join(sshDir, 'id_demo.pub'));
  assert.equal(demoKey.privatePath, path.join(sshDir, 'id_demo'));
  assert.equal(demoKey.publicKey, demo.line);
  assert.equal(demoKey.comment, 'demo@laptop');
  assert.equal(demoKey.fingerprint, fingerprintOf(demo.base64));
  assert.deepEqual(demoKey.aliases, ['alpha', 'beta', '*']);
  assert.deepEqual(demoKey.installTargets, ['alpha', 'beta']);
  assert.equal(demoKey.privateMode, '644');
  assert.equal(demoKey.privateProblem, 'permissions');
  assert.equal(demoKey.privateSeverity, 'warn');
  assert.equal(demoKey.privateFix, `chmod 600 ${path.join(sshDir, 'id_demo')}`);

  assert.equal(result.keys[1].publicPath, path.join(sshDir, 'id_publiconly.pub'));
  assert.deepEqual(result.keys[1].aliases, []);
  assert.equal(result.keys[1].privateProblem, 'missing');
  assert.equal(result.keys[1].privateSeverity, 'info');
  assert.equal(result.keys[1].comment, '');
  assert.equal(result.keys[2].publicPath, path.join(sshDir, 'id_unused.pub'));
  assert.equal(result.keys[2].privateProblem, '');
  assert.deepEqual(result.keys[2].aliases, []);
  assert.equal(JSON.stringify(result).includes(PRIVATE_SENTINEL), false);
});

test('parses multiple keys per file and ignores malformed lines', async (t) => {
  const { home, sshDir } = await makeHome(t);
  const first = publicKey('ssh-ed25519', 'first-blob', 'first@example');
  const second = publicKey('ecdsa-sha2-nistp256', 'second-blob', 'second@example');
  await fs.writeFile(path.join(sshDir, 'id_multi.pub'), [
    '# public key comment',
    'not a public key',
    first.line,
    second.line,
    first.line,
    '',
  ].join('\n'));

  const result = await inspectSshKeys({ home });
  assert.equal(result.keys.length, 2);
  assert.deepEqual(result.keys.map((key) => key.publicKey), [first.line, second.line]);
  assert.deepEqual(result.keys.map((key) => key.type), ['ssh-ed25519', 'ecdsa-sha2-nistp256']);
  assert.deepEqual(result.keys.map((key) => key.comment), ['first@example', 'second@example']);
});

test('the keys API returns public keys without private key contents', async (t) => {
  const { dir, home, sshDir } = await makeHome(t);
  const key = publicKey('ssh-ed25519', 'api-public-blob', 'api@example');
  await fs.writeFile(path.join(sshDir, 'known_hosts'), '');
  await fs.writeFile(path.join(sshDir, 'config'), 'Host api-demo\n    IdentityFile ~/.ssh/id_api\n');
  await fs.writeFile(path.join(sshDir, 'id_api'), `-----BEGIN OPENSSH PRIVATE KEY-----\n${PRIVATE_SENTINEL}\n`);
  await fs.writeFile(path.join(sshDir, 'id_api.pub'), `${key.line}\n`);
  await fs.chmod(path.join(sshDir, 'id_api'), 0o600);
  const app = await startServer({
    home,
    file: path.join(sshDir, 'known_hosts'),
    backupDir: path.join(dir, 'backups'),
    port: 0,
    host: '127.0.0.1',
  });
  t.after(() => app.close());

  const response = await fetch(`${app.url}/api/keys`);
  const text = await response.text();
  assert.equal(response.status, 200);
  assert.equal(text.includes(PRIVATE_SENTINEL), false);
  const body = JSON.parse(text);
  assert.equal(body.ok, true);
  assert.equal(body.keys.length, 1);
  assert.equal(body.keys[0].publicKey, key.line);
  assert.deepEqual(body.keys[0].aliases, ['api-demo']);
  assert.deepEqual(body.targets, ['api-demo']);
});
