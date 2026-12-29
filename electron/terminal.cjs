'use strict';

/**
 * Launch an SSH client in the user's normal Linux terminal.
 *
 * All arguments are passed as an argv array; no shell string is involved.
 * Candidates are tried in order and terminal-specific flags are used where
 * they are known, with a conservative `-e` fallback for explicit TERMINAL
 * overrides.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const TERMINALS = [
  { binary: 'xdg-terminal-exec', args: (ssh) => ['--', ...ssh] },
  { binary: 'kgx', args: (ssh) => ['--', ...ssh] },
  { binary: 'gnome-terminal', args: (ssh) => ['--', ...ssh] },
  { binary: 'ptyxis', args: (ssh) => ['--', ...ssh] },
  { binary: 'konsole', args: (ssh) => ['-e', ...ssh] },
  { binary: 'xfce4-terminal', args: (ssh) => ['-x', ...ssh] },
  { binary: 'alacritty', args: (ssh) => ['-e', ...ssh] },
  { binary: 'kitty', args: (ssh) => ssh },
  { binary: 'wezterm', args: (ssh) => ['start', '--', ...ssh] },
  { binary: 'foot', args: (ssh) => ssh },
  { binary: 'xterm', args: (ssh) => ['-e', ...ssh] },
  { binary: 'x-terminal-emulator', args: (ssh) => ['-e', ...ssh] },
];

const TERMINAL_NAMES = new Set(TERMINALS.map((entry) => entry.binary));

function isExecutable(file) {
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function findExecutable(binary, pathValue = process.env.PATH || '') {
  if (!binary || typeof binary !== 'string') return null;
  if (binary.includes('/')) return isExecutable(binary) ? binary : null;
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, binary);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

function terminalArgs(terminal, sshArgs) {
  const name = path.basename(String(terminal));
  const entry = TERMINALS.find((item) => item.binary === name);
  return entry ? entry.args(sshArgs) : ['-e', ...sshArgs];
}

function buildSshArgs({ target, port, configFile } = {}) {
  const cleanTarget = String(target ?? '').trim();
  if (!cleanTarget || cleanTarget.length > 255 || cleanTarget.startsWith('-') || /[\s\x00-\x1f]/.test(cleanTarget)) {
    return null;
  }
  const args = [];
  if (configFile) {
    if (typeof configFile !== 'string' || configFile.length > 4096 || /[\0\r\n]/.test(configFile)) return null;
    args.push('-F', configFile);
  }
  if (port !== undefined && port !== null && port !== '') {
    const portNumber = Number(port);
    if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) return null;
    args.push('-p', String(portNumber));
  }
  args.push(cleanTarget);
  return args;
}

function candidateTerminals(env = process.env) {
  const candidates = [];
  if (env.KH_TERMINAL) candidates.push(env.KH_TERMINAL);
  if (env.TERMINAL) candidates.push(env.TERMINAL);
  for (const entry of TERMINALS) candidates.push(entry.binary);
  return [...new Set(candidates)];
}

function launchSsh({ target, port, configFile } = {}, env = process.env) {
  const sshArgs = buildSshArgs({ target, port, configFile });
  if (!sshArgs) return { ok: false, error: 'bad-ssh-target' };
  const ssh = findExecutable('ssh', env.PATH || '');
  if (!ssh) return { ok: false, error: 'ssh-missing' };
  const result = launchProgram([ssh, ...sshArgs], env);
  return result.ok ? result : { ok: false, error: 'no-terminal' };
}

function launchProgram(argv, env = process.env) {
  if (!Array.isArray(argv) || !argv.length) return { ok: false, error: 'bad-command' };
  if (argv.some((arg) => typeof arg !== 'string' || !arg || /[\0\r\n]/.test(arg))) {
    return { ok: false, error: 'bad-command' };
  }
  for (const candidate of candidateTerminals(env)) {
    const terminal = findExecutable(candidate, env.PATH || '');
    if (!terminal) continue;
    const args = terminalArgs(candidate, argv);
    try {
      const child = spawn(terminal, args, {
        detached: true,
        stdio: 'ignore',
        env,
      });
      child.on('error', () => {});
      child.unref();
      return { ok: true, terminal: path.basename(terminal) };
    } catch {
      /* Try the next terminal. */
    }
  }
  return { ok: false, error: 'no-terminal' };
}

module.exports = {
  TERMINAL_NAMES,
  buildSshArgs,
  candidateTerminals,
  findExecutable,
  launchProgram,
  launchSsh,
  terminalArgs,
};
