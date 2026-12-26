/**
 * Read-only inventory of SSH public keys and their matching private-key files.
 *
 * Only public key files are read. Private keys are inspected with fs.stat for
 * path and permission status; their contents are never read or returned.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { fingerprintOf } from './known-hosts.mjs';
import { parseSshConfig } from './ssh-config.mjs';
import { collectIdentitySpecs, resolveIdentityPath } from './health.mjs';

const KEY_TYPE_RE = /^(?:ssh-|ecdsa-|sk-)/;
const PUBLIC_KEY_RE = /^(\S+)\s+([A-Za-z0-9+/]+={0,2})(?:\s+(.*))?$/;

function modeString(stat) {
  return (stat.mode & 0o777).toString(8).padStart(3, '0');
}

function shellQuote(value) {
  const text = String(value);
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(text)) return text;
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

async function readOptional(file) {
  try {
    const [text, stat] = await Promise.all([fs.readFile(file, 'utf8'), fs.stat(file)]);
    return { text, stat };
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

function identityPaths(resolved) {
  if (resolved.endsWith('.pub')) {
    return { publicPath: resolved, privatePath: resolved.slice(0, -4) };
  }
  return { publicPath: `${resolved}.pub`, privatePath: resolved };
}

function parsePublicKeyLine(line) {
  const text = String(line || '').trim();
  if (!text || text.startsWith('#')) return null;
  const match = PUBLIC_KEY_RE.exec(text);
  if (!match) return null;
  const [, type, keyBase64, rawComment = ''] = match;
  if (!KEY_TYPE_RE.test(type)) return null;
  const blob = Buffer.from(keyBase64, 'base64');
  if (blob.length < 4) return null;
  const typeLength = blob.readUInt32BE(0);
  if (typeLength < 1 || typeLength > blob.length - 4) return null;
  if (blob.subarray(4, 4 + typeLength).toString('utf8') !== type) return null;
  const comment = rawComment.trim();
  return {
    type,
    base64: keyBase64,
    comment,
    line: `${type} ${keyBase64}${comment ? ` ${comment}` : ''}`,
    fingerprint: fingerprintOf(keyBase64),
  };
}

function parsePublicKeys(text) {
  const seen = new Set();
  const keys = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const key = parsePublicKeyLine(line);
    if (!key || seen.has(key.base64)) continue;
    seen.add(key.base64);
    keys.push(key);
  }
  return keys;
}

async function inspectPrivateKey(file, usedByConfig) {
  let stat = null;
  try {
    stat = await fs.stat(file);
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  }
  if (!stat) {
    return {
      exists: false,
      mode: '',
      problem: 'missing',
      severity: usedByConfig ? 'warn' : 'info',
      fix: '',
    };
  }
  const mode = modeString(stat);
  if (!stat.isFile()) {
    return { exists: true, mode, problem: 'not-file', severity: 'warn', fix: '' };
  }
  if ((stat.mode & 0o077) !== 0) {
    return {
      exists: true,
      mode,
      problem: 'permissions',
      severity: 'warn',
      fix: `chmod 600 ${shellQuote(file)}`,
    };
  }
  return { exists: true, mode, problem: '', severity: 'ok', fix: '' };
}

export async function inspectSshKeys({
  home = os.homedir(),
  configPath = path.join(home, '.ssh', 'config'),
  username = os.userInfo().username,
} = {}) {
  const sshDir = path.join(home, '.ssh');
  const candidates = new Map();
  const addCandidate = (publicPath, privatePath, alias = '', fromConfig = false) => {
    const publicKeyPath = path.normalize(publicPath);
    const privateKeyPath = path.normalize(privatePath);
    let candidate = candidates.get(publicKeyPath);
    if (!candidate) {
      candidate = {
        publicPath: publicKeyPath,
        privatePath: privateKeyPath,
        aliases: [],
        configured: false,
      };
      candidates.set(publicKeyPath, candidate);
    }
    if (fromConfig) candidate.configured = true;
    if (alias && !candidate.aliases.includes(alias)) candidate.aliases.push(alias);
  };

  const rawConfig = await readOptional(configPath);
  let parsedConfig = null;
  if (rawConfig) {
    try {
      parsedConfig = parseSshConfig(rawConfig.text);
    } catch {
      parsedConfig = null;
    }
  }

  const targets = [];
  if (parsedConfig) {
    for (const block of parsedConfig.blocks) {
      for (const alias of block.aliases || []) {
        if (!alias || alias.startsWith('!') || /[*?]/.test(alias)) continue;
        if (!targets.includes(alias)) targets.push(alias);
      }
    }
  }

  for (const spec of collectIdentitySpecs(parsedConfig)) {
    const resolved = resolveIdentityPath(spec.configured, home, username);
    if (!resolved) continue;
    const paths = identityPaths(resolved);
    addCandidate(paths.publicPath, paths.privatePath, spec.alias, true);
  }

  let entries = [];
  try {
    entries = await fs.readdir(sshDir, { withFileTypes: true });
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  }
  for (const entry of entries) {
    if (!String(entry.name).endsWith('.pub')) continue;
    const publicPath = path.join(sshDir, entry.name);
    addCandidate(publicPath, publicPath.slice(0, -4));
  }

  const keys = [];
  for (const candidate of candidates.values()) {
    let text;
    try {
      text = await fs.readFile(candidate.publicPath, 'utf8');
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'EISDIR', 'EACCES'].includes(error.code)) continue;
      throw error;
    }
    const parsed = parsePublicKeys(text);
    if (!parsed.length) continue;
    const privateInfo = await inspectPrivateKey(candidate.privatePath, candidate.aliases.length > 0);
    const installTargets = candidate.aliases.filter((alias) => alias && !/[*?]/.test(alias));
    for (const item of parsed) {
      keys.push({
        publicKey: item.line,
        type: item.type,
        comment: item.comment,
        fingerprint: item.fingerprint,
        publicPath: candidate.publicPath,
        privatePath: candidate.privatePath,
        privateExists: privateInfo.exists,
        privateMode: privateInfo.mode,
        privateProblem: privateInfo.problem,
        privateSeverity: privateInfo.severity,
        privateFix: privateInfo.fix,
        aliases: candidate.aliases,
        installTargets,
      });
    }
  }

  keys.sort((a, b) => {
    const usedA = a.aliases.length ? 0 : 1;
    const usedB = b.aliases.length ? 0 : 1;
    if (usedA !== usedB) return usedA - usedB;
    return a.publicPath.localeCompare(b.publicPath);
  });

  return {
    generatedAt: new Date().toISOString(),
    home,
    shellHome: os.homedir(),
    sshDir,
    targets,
    keys,
    summary: {
      keys: keys.length,
      used: keys.filter((key) => key.aliases.length > 0).length,
      installable: keys.filter((key) => key.installTargets.length > 0).length,
      privateWarnings: keys.filter((key) => key.privateSeverity === 'warn').length,
    },
  };
}
