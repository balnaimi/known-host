import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const terminal = require('../electron/terminal.cjs');

test('builds SSH arguments without a shell', () => {
  assert.deepEqual(terminal.buildSshArgs({ target: 'nas' }), ['nas']);
  assert.deepEqual(
    terminal.buildSshArgs({ target: '192.0.2.10', port: '2222', configFile: '/home/me/.ssh/config' }),
    ['-F', '/home/me/.ssh/config', '-p', '2222', '192.0.2.10'],
  );
  assert.equal(terminal.buildSshArgs({ target: '-oProxyCommand=bad' }), null);
  assert.equal(terminal.buildSshArgs({ target: 'nas', port: '99999' }), null);
});

test('uses terminal-specific command flags', () => {
  const ssh = ['ssh', 'nas'];
  assert.deepEqual(terminal.terminalArgs('xdg-terminal-exec', ssh), ['--', ...ssh]);
  assert.deepEqual(terminal.terminalArgs('/usr/bin/kgx', ssh), ['--', ...ssh]);
  assert.deepEqual(terminal.terminalArgs('gnome-terminal', ssh), ['--', ...ssh]);
  assert.deepEqual(terminal.terminalArgs('ptyxis', ssh), ['--', ...ssh]);
  assert.deepEqual(terminal.terminalArgs('konsole', ssh), ['-e', ...ssh]);
  assert.deepEqual(terminal.terminalArgs('xfce4-terminal', ssh), ['-x', ...ssh]);
  assert.deepEqual(terminal.terminalArgs('alacritty', ssh), ['-e', ...ssh]);
  assert.deepEqual(terminal.terminalArgs('kitty', ssh), ssh);
  assert.deepEqual(terminal.terminalArgs('wezterm', ssh), ['start', '--', ...ssh]);
  assert.deepEqual(terminal.terminalArgs('foot', ssh), ssh);
  assert.deepEqual(terminal.terminalArgs('xterm', ssh), ['-e', ...ssh]);
  assert.deepEqual(terminal.terminalArgs('unknown-terminal', ssh), ['-e', ...ssh]);
});

test('finds executables on PATH and reports missing terminals', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'known-host-terminal-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const fakeSsh = path.join(dir, 'ssh');
  await fs.writeFile(fakeSsh, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  assert.equal(terminal.findExecutable('ssh', dir), fakeSsh);
  assert.equal(terminal.findExecutable('missing-terminal', dir), null);
  const result = terminal.launchSsh({ target: 'nas' }, { PATH: dir });
  assert.deepEqual(result, { ok: false, error: 'no-terminal' });
  assert.deepEqual(terminal.launchSsh({ target: '-bad' }, { PATH: dir }), { ok: false, error: 'bad-ssh-target' });
});

test('generic terminal launch rejects empty or multiline arguments', () => {
  assert.deepEqual(terminal.launchProgram([], {}), { ok: false, error: 'bad-command' });
  assert.deepEqual(terminal.launchProgram(['/usr/bin/ssh', 'bad\narg'], {}), { ok: false, error: 'bad-command' });
  assert.deepEqual(terminal.launchProgram(['/usr/bin/ssh', ''], {}), { ok: false, error: 'bad-command' });
});
