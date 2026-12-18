/**
 * Local OpenSSH diagnostics.
 *
 * `ssh -G` only resolves configuration; it never connects or authenticates.
 * The TCP probe intentionally opens one TCP connection to check reachability.
 */

import net from 'node:net';
import { spawnSync } from 'node:child_process';

function toolError(code, message, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

export function isSafeSshAlias(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 255) return false;
  if (text.startsWith('-')) return false;
  return !/[\s\x00-\x1f]/.test(text);
}

export function isSafeNetworkHost(value) {
  const text = String(value ?? '').trim();
  if (!text || text.length > 255) return false;
  if (text.startsWith('-')) return false;
  if (/[\s\x00-\x1f]/.test(text)) return false;
  return /^[A-Za-z0-9._:%\-\[\]]+$/.test(text);
}

/** Turn `ssh -G` output into ordered key/value pairs. */
export function parseSshG(stdout) {
  const options = [];
  for (const raw of String(stdout || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^(\S+)\s+(.*)$/.exec(line);
    if (!match) continue;
    options.push({ key: match[1].toLowerCase(), value: match[2] });
  }
  return options;
}

export function runSshEffective({ alias, configFile, ssh = 'ssh' } = {}) {
  const cleanAlias = String(alias ?? '').trim();
  if (!isSafeSshAlias(cleanAlias)) throw toolError('bad-alias', 'Invalid host alias.', 400);
  if (configFile !== undefined && configFile !== null && typeof configFile !== 'string') {
    throw toolError('bad-config', 'Invalid SSH config path.', 400);
  }

  const args = ['-G'];
  if (configFile) args.push('-F', configFile);
  args.push(cleanAlias);

  const result = spawnSync(ssh, args, {
    encoding: 'utf8',
    timeout: 5000,
    maxBuffer: 512 * 1024,
  });

  if (result.error) {
    if (result.error.code === 'ENOENT') {
      throw toolError('ssh-missing', 'The OpenSSH client (ssh) is not available.', 503);
    }
    throw toolError('ssh-failed', result.error.message || 'Could not resolve SSH settings.', 500);
  }
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || '').trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(0, 3)
      .join(' ');
    throw toolError('ssh-effective-failed', detail || 'Could not resolve SSH settings.', 502);
  }

  const options = parseSshG(result.stdout);
  if (!options.length) throw toolError('ssh-effective-empty', 'ssh returned no settings.', 502);
  const first = (key) => options.find((option) => option.key === key)?.value || '';

  return {
    alias: cleanAlias,
    options,
    resolved: {
      hostname: first('hostname'),
      user: first('user'),
      port: first('port'),
      proxyjump: first('proxyjump'),
      identityFile: first('identityfile'),
    },
  };
}

/** Resolve a single hostname to a TCP reachability result. */
export function checkTcp({ host, port, timeoutMs = 2000 } = {}) {
  const cleanHost = String(host ?? '').trim().replace(/^\[|\]$/g, '');
  if (!isSafeNetworkHost(cleanHost)) throw toolError('bad-host', 'Invalid hostname.', 400);
  const portNumber = Number(port);
  if (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535) {
    throw toolError('bad-port', 'Invalid TCP port.', 400);
  }
  const limit = Math.min(Math.max(Number(timeoutMs) || 2000, 100), 10000);

  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.connect({ host: cleanHost, port: portNumber });
    let settled = false;

    const finish = (reachable, error = null) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({
        host: cleanHost,
        port: portNumber,
        reachable,
        error,
        ms: Date.now() - started,
      });
    };

    socket.setTimeout(limit);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false, 'timeout'));
    socket.once('error', (error) => finish(false, error.code || 'connect-failed'));
  });
}
