import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { planKeyAction, runKeyAction } = require('../electron/key-actions.cjs');

async function makeDir(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'known-host-key-actions-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

const fakeFind = (name) => `/fake/bin/${name}`;

test('plans ssh-copy-id with a custom config and validates its inputs', async (t) => {
  const dir = await makeDir(t);
  const publicPath = path.join(dir, 'id_demo.pub');
  const configFile = path.join(dir, 'config');
  await fs.writeFile(publicPath, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDemo demo@example\n');
  await fs.writeFile(configFile, 'Host demo\n    HostName 192.0.2.10\n');
  assert.deepEqual(await planKeyAction({
    action: 'install-key',
    publicPath,
    configFile,
    target: 'demo',
  }, { find: fakeFind }), {
    ok: true,
    action: 'install-key',
    argv: ['/fake/bin/ssh-copy-id', '-i', publicPath, '-F', configFile, 'demo'],
  });
  assert.deepEqual(await planKeyAction({
    action: 'install-key',
    publicPath,
    target: 'demo',
  }, { find: fakeFind }), {
    ok: true,
    action: 'install-key',
    argv: ['/fake/bin/ssh-copy-id', '-i', publicPath, 'demo'],
  });
  assert.equal((await planKeyAction({ action: 'install-key', publicPath, target: '-oProxyCommand=bad' }, { find: fakeFind })).error, 'bad-install-request');
  assert.equal((await planKeyAction({ action: 'install-key', publicPath: path.join(dir, 'missing.pub'), target: 'demo' }, { find: fakeFind })).error, 'public-key-missing');
  assert.equal((await planKeyAction({ action: 'install-key', publicPath, target: 'demo' }, { find: () => null })).error, 'ssh-copy-id-missing');
});

test('plans key generation, hashing checks and safe arguments', async (t) => {
  const dir = await makeDir(t);
  const filePath = path.join(dir, 'id_new');
  assert.deepEqual(await planKeyAction({
    action: 'generate-key',
    type: 'rsa',
    bits: 4096,
    comment: 'demo@example',
    filePath,
  }, { find: fakeFind }), {
    ok: true,
    action: 'generate-key',
    argv: ['/fake/bin/ssh-keygen', '-t', 'rsa', '-b', '4096', '-C', 'demo@example', '-f', filePath],
  });
  assert.deepEqual(await planKeyAction({
    action: 'generate-key',
    type: 'ed25519',
    comment: '',
    filePath,
  }, { find: fakeFind }), {
    ok: true,
    action: 'generate-key',
    argv: ['/fake/bin/ssh-keygen', '-t', 'ed25519', '-f', filePath],
  });
  assert.equal((await planKeyAction({ action: 'generate-key', type: 'rsa', bits: 1024, filePath }, { find: fakeFind })).error, 'bad-key-bits');
  assert.equal((await planKeyAction({ action: 'generate-key', type: 'ed25519', bits: 256, filePath }, { find: fakeFind })).error, 'bad-key-bits');
  assert.equal((await planKeyAction({ action: 'generate-key', type: 'unknown', filePath }, { find: fakeFind })).error, 'bad-key-type');
  assert.equal((await planKeyAction({ action: 'generate-key', type: 'ed25519', filePath: path.join(dir, 'missing', 'id') }, { find: fakeFind })).error, 'key-directory-missing');
  await fs.writeFile(filePath, 'existing');
  assert.equal((await planKeyAction({ action: 'generate-key', type: 'ed25519', filePath }, { find: fakeFind })).error, 'key-exists');
});

test('plans missing public-key creation and ssh-add', async (t) => {
  const dir = await makeDir(t);
  const privatePath = path.join(dir, 'id_demo');
  const publicPath = `${privatePath}.pub`;
  await fs.writeFile(privatePath, 'fake-private-key');
  assert.deepEqual(await planKeyAction({
    action: 'create-public-key',
    privatePath,
    publicPath,
  }, { find: fakeFind }), {
    ok: true,
    action: 'create-public-key',
    argv: ['/fake/bin/sh', '-c', 'ssh-keygen -y -f "$1" > "$2"', 'known-host-key', privatePath, publicPath],
  });
  assert.equal((await planKeyAction({ action: 'create-public-key', privatePath, publicPath: `${privatePath}.txt` }, { find: fakeFind })).error, 'bad-public-key-request');
  await fs.writeFile(publicPath, 'existing-public');
  assert.equal((await planKeyAction({ action: 'create-public-key', privatePath, publicPath }, { find: fakeFind })).error, 'public-key-exists');
  assert.deepEqual(await planKeyAction({
    action: 'add-to-agent',
    privatePath,
  }, { find: fakeFind }), {
    ok: true,
    action: 'add-to-agent',
    argv: ['/fake/bin/ssh-add', privatePath],
  });
  assert.equal((await planKeyAction({ action: 'add-to-agent', privatePath: path.join(dir, 'none') }, { find: fakeFind })).error, 'private-key-missing');
});

test('runs a planned action through the injected terminal launcher', async (t) => {
  const dir = await makeDir(t);
  const publicPath = path.join(dir, 'id_demo.pub');
  await fs.writeFile(publicPath, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDemo demo@example\n');
  let launched = null;
  const result = await runKeyAction({
    action: 'install-key',
    publicPath,
    target: 'demo',
  }, {
    find: fakeFind,
    launch: (argv, env) => {
      launched = { argv, env };
      return { ok: true, terminal: 'kitty' };
    },
  });
  assert.deepEqual(result, { ok: true, action: 'install-key', terminal: 'kitty' });
  assert.deepEqual(launched.argv, ['/fake/bin/ssh-copy-id', '-i', publicPath, 'demo']);
  const noTerminal = await runKeyAction({
    action: 'install-key',
    publicPath,
    target: 'demo',
  }, { find: fakeFind, launch: () => ({ ok: false, error: 'no-terminal' }) });
  assert.deepEqual(noTerminal, { ok: false, error: 'no-terminal' });
});
