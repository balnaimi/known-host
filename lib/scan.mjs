/**
 * Live host-key check: ask the host what key it currently presents with
 * ssh-keyscan and compare it to what known_hosts remembers.
 *
 * This is what tells the DHCP story apart: "this IP now belongs to a different
 * machine" versus "the entry is still correct".
 */

import { spawn, spawnSync } from 'node:child_process';

import { fingerprintOf, splitHostPort } from './known-hosts.mjs';

const SCAN_TYPES = 'ed25519,rsa,ecdsa';

let keyscanProbe = null;

export function keyscanAvailable() {
  if (keyscanProbe === null) {
    const probe = spawnSync('ssh-keyscan', ['-h'], { timeout: 3000, encoding: 'utf8' });
    keyscanProbe = !probe.error || probe.error.code !== 'ENOENT';
  }
  return keyscanProbe;
}

export function isScannableHost(host) {
  if (typeof host !== 'string') return false;
  const text = host.trim();
  if (!text || text.length > 255) return false;
  if (text.startsWith('-')) return false;
  return /^[A-Za-z0-9._:\-\[\]]+$/.test(text);
}

function parseKeyscan(stdout) {
  const keys = [];
  const seen = new Set();
  for (const raw of String(stdout || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const fields = line.split(/\s+/);
    let idx = 0;
    if (fields[idx] && fields[idx].startsWith('@')) idx += 1;
    if (fields.length - idx < 3) continue;
    const keyType = fields[idx + 1];
    const keyBase64 = fields[idx + 2];
    if (!/^(?:ssh|ecdsa|sk)-/.test(keyType)) continue;
    let fp;
    try {
      fp = fingerprintOf(keyBase64);
    } catch {
      continue;
    }
    if (seen.has(fp)) continue;
    seen.add(fp);
    keys.push({ type: keyType, fp, keyBase64: keyBase64 });
  }
  return keys;
}

export function scanHost(host, { timeoutMs = 4000 } = {}) {
  return new Promise((resolve) => {
    const started = Date.now();
    const { name, port } = splitHostPort(host);
    const args = ['-T', String(Math.max(1, Math.ceil(timeoutMs / 1000))), '-t', SCAN_TYPES];
    if (port) args.push('-p', String(port));
    args.push(name);

    const child = spawn('ssh-keyscan', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs + 1500);

    const finish = (extra = {}) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const live = parseKeyscan(stdout);
      const errorText = (extra.error || stderr || '').trim().split('\n')[0] || '';
      resolve({
        host,
        live,
        error: live.length === 0 ? errorText : '',
        timedOut,
        ms: Date.now() - started,
        ...extra,
      });
    };

    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', (error) => {
      finish({ error: error.code === 'ENOENT' ? 'ssh-keyscan is not installed' : error.message });
    });
    child.on('close', () => {
      finish(timedOut ? { error: 'timed out' } : {});
    });
  });
}

/** Run scans with a small concurrency pool and a hard input cap. */
export async function scanHosts(hosts, { concurrency = 6, timeoutMs = 4000 } = {}) {
  const queue = [...hosts];
  const results = [];
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, queue.length)) }, async () => {
    for (;;) {
      const host = queue.shift();
      if (!host) return;
      const result = await scanHost(host, { timeoutMs });
      results.push(result);
    }
  });
  await Promise.all(workers);
  return results;
}
