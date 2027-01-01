import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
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

function sshField(buffer) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(buffer.length);
  return Buffer.concat([length, buffer]);
}

function mpint(buffer) {
  let index = 0;
  while (index < buffer.length - 1 && buffer[index] === 0) index += 1;
  let value = buffer.subarray(index);
  if (value[0] & 0x80) value = Buffer.concat([Buffer.from([0]), value]);
  return sshField(value);
}

function rsaPublicKey(bits, comment = '') {
  const bytes = Math.ceil(bits / 8);
  const modulus = Buffer.alloc(bytes, 0x01);
  modulus[0] = 0x80;
  const base64 = Buffer.concat([
    sshField(Buffer.from('ssh-rsa')),
    mpint(Buffer.from([1, 0, 1])),
    mpint(modulus),
  ]).toString('base64');
  return { type: 'ssh-rsa', base64, line: `ssh-rsa ${base64}${comment ? ` ${comment}` : ''}` };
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
  assert.equal(demoKey.identityFile, '~/.ssh/id_demo');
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

test('identityFile keeps keys outside the home directory absolute', async (t) => {
  const { dir, home, sshDir } = await makeHome(t);
  const external = publicKey('ssh-ed25519', 'external-blob', 'external@example');
  const keysDir = path.join(dir, 'external-keys');
  const privatePath = path.join(keysDir, 'id_external');
  await fs.mkdir(keysDir, { recursive: true });
  await fs.writeFile(privatePath, `-----BEGIN OPENSSH PRIVATE KEY-----\n${PRIVATE_SENTINEL}\n`);
  await fs.chmod(privatePath, 0o600);
  await fs.writeFile(`${privatePath}.pub`, `${external.line}\n`);
  await fs.writeFile(path.join(sshDir, 'config'), `Host external\n    IdentityFile ${privatePath}\n`);

  const result = await inspectSshKeys({ home, env: {} });
  assert.equal(result.keys.length, 1);
  assert.equal(result.keys[0].identityFile, privatePath);
  assert.equal(JSON.stringify(result).includes(PRIVATE_SENTINEL), false);
});

test('reports key quality, bits, duplicates and missing public files', async (t) => {
  const { home, sshDir } = await makeHome(t);
  const shared = publicKey('ssh-ed25519', 'shared-public-blob', 'shared@example');
  const weak = rsaPublicKey(1024, 'weak@example');
  const standard = rsaPublicKey(2048, 'standard@example');
  await fs.writeFile(path.join(sshDir, 'config'), [
    'Host alpha',
    '    IdentityFile ~/.ssh/id_shared',
    'Host missing',
    '    IdentityFile ~/.ssh/id_nopub',
    '',
  ].join('\n'));
  await fs.writeFile(path.join(sshDir, 'id_shared'), `-----BEGIN OPENSSH PRIVATE KEY-----\n${PRIVATE_SENTINEL}\n`);
  await fs.writeFile(path.join(sshDir, 'id_shared.pub'), `${shared.line}\n`);
  await fs.chmod(path.join(sshDir, 'id_shared'), 0o600);
  await fs.writeFile(path.join(sshDir, 'id_shared_copy.pub'), `${shared.line}\n`);
  await fs.writeFile(path.join(sshDir, 'id_weak.pub'), `${weak.line}\n`);
  await fs.writeFile(path.join(sshDir, 'id_standard.pub'), `${standard.line}\n`);
  await fs.writeFile(path.join(sshDir, 'id_nopub'), `-----BEGIN OPENSSH PRIVATE KEY-----\n${PRIVATE_SENTINEL}\n`);
  await fs.chmod(path.join(sshDir, 'id_nopub'), 0o600);

  const result = await inspectSshKeys({ home, env: {} });
  assert.equal(result.keys.length, 4);
  assert.equal(result.missingPublic.length, 1);
  assert.equal(result.missingPublic[0].privatePath, path.join(sshDir, 'id_nopub'));
  assert.equal(result.missingPublic[0].identityFile, '~/.ssh/id_nopub');
  assert.deepEqual(result.missingPublic[0].aliases, ['missing']);
  assert.equal(result.summary.missingPublic, 1);
  assert.equal(result.summary.duplicates, 2);
  assert.equal(result.summary.weak, 1);

  const byFile = new Map(result.keys.map((key) => [path.basename(key.publicPath), key]));
  assert.equal(byFile.get('id_shared.pub').quality.duplicate, true);
  assert.equal(byFile.get('id_shared_copy.pub').quality.duplicate, true);
  assert.equal(byFile.get('id_weak.pub').bits, 1024);
  assert.equal(byFile.get('id_weak.pub').quality.weak, true);
  assert.equal(byFile.get('id_standard.pub').bits, 2048);
  assert.equal(byFile.get('id_standard.pub').quality.weak, false);
  assert.equal(byFile.get('id_shared.pub').quality.legacy, false);
});

test('reports keys loaded in ssh-agent and matches them to files', async (t) => {
  const { dir, home, sshDir } = await makeHome(t);
  const fileKey = publicKey('ssh-ed25519', 'agent-file-blob', 'file@example');
  const agentOnly = publicKey('ssh-ed25519', 'agent-only-blob', 'agent@example');
  await fs.writeFile(path.join(sshDir, 'id_agent'), `-----BEGIN OPENSSH PRIVATE KEY-----\n${PRIVATE_SENTINEL}\n`);
  await fs.writeFile(path.join(sshDir, 'id_agent.pub'), `${fileKey.line}\n`);
  await fs.chmod(path.join(sshDir, 'id_agent'), 0o600);
  const socketPath = path.join(dir, 'agent.sock');
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const sshAdd = path.join(dir, 'ssh-add');
  await fs.writeFile(sshAdd, `#!/bin/sh\nprintf '%s\\n' '${fileKey.line}' '${agentOnly.line}'\n`, { mode: 0o755 });

  const result = await inspectSshKeys({
    home,
    env: { SSH_AUTH_SOCK: socketPath },
    sshAdd,
  });
  assert.equal(result.agent.status, 'running');
  assert.equal(result.agent.keys.length, 2);
  assert.equal(result.summary.agentKeys, 2);
  assert.equal(result.summary.agentOnly, 1);
  const file = result.keys.find((key) => key.publicPath.endsWith('id_agent.pub'));
  assert.equal(file.quality.inAgent, true);
  const matched = result.agent.keys.find((key) => key.fingerprint === file.fingerprint);
  assert.deepEqual(matched.matchedPublicPaths, [path.join(sshDir, 'id_agent.pub')]);
  const only = result.agent.keys.find((key) => key.fingerprint === fingerprintOf(agentOnly.base64));
  assert.ok(only);
  assert.deepEqual(only.matchedPublicPaths, []);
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
  assert.equal(body.keys[0].identityFile, '~/.ssh/id_api');
  assert.deepEqual(body.keys[0].aliases, ['api-demo']);
  assert.deepEqual(body.targets, ['api-demo']);
  assert.equal(body.hosts[0].alias, 'api-demo');
  assert.equal(body.agent.status !== undefined, true);
  assert.equal(Array.isArray(body.missingPublic), true);
});
