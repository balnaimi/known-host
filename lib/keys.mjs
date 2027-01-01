/**
 * Read-only inventory of SSH public keys and their matching private-key files.
 *
 * Only public key files are read. Private keys are inspected with fs.stat for
 * path and permission status; their contents are never read or returned.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { fingerprintOf } from './known-hosts.mjs';
import { parseSshConfig } from './ssh-config.mjs';
import { collectIdentitySpecs, resolveIdentityPath } from './health.mjs';

const KEY_TYPE_RE = /^(?:ssh-|ecdsa-|sk-)/;
const PUBLIC_KEY_RE = /^(\S+)\s+([A-Za-z0-9+/]+={0,2})(?:\s+(.*))?$/;
const KEY_ALGORITHM_BITS = new Map([
  ['ssh-ed25519', 256],
  ['sk-ssh-ed25519@openssh.com', 256],
  ['ecdsa-sha2-nistp256', 256],
  ['ecdsa-sha2-nistp384', 384],
  ['ecdsa-sha2-nistp521', 521],
  ['sk-ecdsa-sha2-nistp256@openssh.com', 256],
]);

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

function homeRelativePath(file, home) {
  const root = path.normalize(String(home || ''));
  const target = path.normalize(String(file || ''));
  if (!root) return target;
  const relative = path.relative(root, target);
  if (!relative) return '~';
  if (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
    return `~/${relative.split(path.sep).join('/')}`;
  }
  return target;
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

function readSshField(buffer, offset) {
  if (offset + 4 > buffer.length) return null;
  const length = buffer.readUInt32BE(offset);
  const start = offset + 4;
  const end = start + length;
  if (end > buffer.length) return null;
  return { data: buffer.subarray(start, end), next: end };
}

function unsignedBits(buffer) {
  let index = 0;
  while (index < buffer.length && buffer[index] === 0) index += 1;
  if (index === buffer.length) return 0;
  return (buffer.length - index - 1) * 8 + Math.floor(Math.log2(buffer[index])) + 1;
}

function keyBits(type, base64) {
  const known = KEY_ALGORITHM_BITS.get(type);
  if (known) return known;
  if (type !== 'ssh-rsa' && type !== 'ssh-dss') return null;
  const blob = Buffer.from(base64, 'base64');
  const typeField = readSshField(blob, 0);
  if (!typeField) return null;
  if (type === 'ssh-rsa') {
    const exponent = readSshField(blob, typeField.next);
    if (!exponent) return null;
    const modulus = readSshField(blob, exponent.next);
    return modulus ? unsignedBits(modulus.data) : null;
  }
  const params = readSshField(blob, typeField.next);
  return params ? unsignedBits(params.data) : null;
}

async function inspectPrivateKey(file, usedByConfig) {
  let stat = null;
  try {
    stat = await fs.stat(file);
  } catch (error) {
    if (error.code === 'EACCES') {
      return {
        exists: false,
        mode: '',
        problem: 'unreadable',
        severity: 'warn',
        fix: '',
        mtimeMs: 0,
      };
    }
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  }
  if (!stat) {
    return {
      exists: false,
      mode: '',
      problem: 'missing',
      severity: usedByConfig ? 'warn' : 'info',
      fix: '',
      mtimeMs: 0,
    };
  }
  const mode = modeString(stat);
  const mtimeMs = stat.mtimeMs || 0;
  if (!stat.isFile()) {
    return { exists: true, mode, problem: 'not-file', severity: 'warn', fix: '', mtimeMs };
  }
  if ((stat.mode & 0o077) !== 0) {
    return {
      exists: true,
      mode,
      problem: 'permissions',
      severity: 'warn',
      fix: `chmod 600 ${shellQuote(file)}`,
      mtimeMs,
    };
  }
  return { exists: true, mode, problem: '', severity: 'ok', fix: '', mtimeMs };
}

function concreteAliases(aliases) {
  return (aliases || []).filter((alias) => alias && !/[*?]/.test(alias));
}

async function inspectAgent(env, sshAdd) {
  const socket = env.SSH_AUTH_SOCK || '';
  if (!socket) return { status: 'not-running', keys: [] };
  let stat;
  try {
    stat = await fs.stat(socket);
  } catch {
    return { status: 'socket-missing', keys: [] };
  }
  if (!stat.isSocket()) return { status: 'socket-invalid', keys: [] };
  const result = spawnSync(sshAdd, ['-L'], {
    encoding: 'utf8',
    timeout: 1500,
    maxBuffer: 256 * 1024,
    env,
  });
  if (result.error) {
    if (result.error.code === 'ENOENT') return { status: 'unavailable', keys: [] };
    return { status: 'unreachable', keys: [] };
  }
  if (result.status === 1) return { status: 'empty', keys: [] };
  if (result.status !== 0) return { status: 'unreachable', keys: [] };
  const parsed = parsePublicKeys(result.stdout);
  return {
    status: parsed.length ? 'running' : 'empty',
    keys: parsed.map((item) => ({
      publicKey: item.line,
      type: item.type,
      comment: item.comment,
      fingerprint: item.fingerprint,
      bits: keyBits(item.type, item.base64),
    })),
  };
}

function hostTargets(parsedConfig) {
  const hosts = [];
  if (!parsedConfig) return hosts;
  const seen = new Set();
  for (const block of parsedConfig.blocks) {
    for (const alias of concreteAliases(block.aliases)) {
      if (alias.startsWith('!') || seen.has(alias)) continue;
      seen.add(alias);
      hosts.push({
        alias,
        blockId: block.id,
        hostName: block.hostName || '',
        user: block.user || '',
        port: block.port || '',
        identityFile: block.identityFile || '',
        aliases: concreteAliases(block.aliases),
      });
    }
  }
  return hosts;
}

export async function inspectSshKeys({
  home = os.homedir(),
  configPath = path.join(home, '.ssh', 'config'),
  username = os.userInfo().username,
  env = process.env,
  sshAdd = 'ssh-add',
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

  const hosts = hostTargets(parsedConfig);
  const targets = hosts.map((host) => host.alias);
  const configFile = rawConfig ? configPath : '';
  const customConfig = Boolean(rawConfig
    && path.resolve(configPath) !== path.resolve(path.join(os.homedir(), '.ssh', 'config')));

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
  const missingPublic = [];
  for (const candidate of candidates.values()) {
    let publicInfo = null;
    try {
      publicInfo = await readOptional(candidate.publicPath);
    } catch (error) {
      if (error.code === 'EISDIR' || error.code === 'EACCES') publicInfo = null;
      else throw error;
    }
    if (!publicInfo) {
      if (!candidate.configured) continue;
      const privateInfo = await inspectPrivateKey(candidate.privatePath, candidate.aliases.length > 0);
      if (privateInfo.exists) {
        missingPublic.push({
          privatePath: candidate.privatePath,
          publicPath: candidate.publicPath,
          identityFile: homeRelativePath(candidate.privatePath, home),
          aliases: candidate.aliases,
          privateMode: privateInfo.mode,
          privateProblem: privateInfo.problem,
          privateSeverity: privateInfo.severity,
          privateFix: privateInfo.fix,
          mtimeMs: privateInfo.mtimeMs || 0,
        });
      }
      continue;
    }
    const parsed = parsePublicKeys(publicInfo.text);
    if (!parsed.length) continue;
    const privateInfo = await inspectPrivateKey(candidate.privatePath, candidate.aliases.length > 0);
    const installTargets = concreteAliases(candidate.aliases);
    for (const item of parsed) {
      const bits = keyBits(item.type, item.base64);
      keys.push({
        publicKey: item.line,
        type: item.type,
        comment: item.comment,
        fingerprint: item.fingerprint,
        publicPath: candidate.publicPath,
        privatePath: candidate.privatePath,
        identityFile: homeRelativePath(candidate.privatePath, home),
        privateExists: privateInfo.exists,
        privateMode: privateInfo.mode,
        privateProblem: privateInfo.problem,
        privateSeverity: privateInfo.severity,
        privateFix: privateInfo.fix,
        aliases: candidate.aliases,
        installTargets,
        bits,
        mtimeMs: privateInfo.mtimeMs || publicInfo.stat.mtimeMs || 0,
        quality: {
          weak: item.type === 'ssh-dss' || (item.type === 'ssh-rsa' && bits !== null && bits < 2048),
          legacy: item.type === 'ssh-dss',
          unused: candidate.aliases.length === 0,
          duplicate: false,
          publicOnly: privateInfo.problem === 'missing',
          privatePermissions: privateInfo.problem === 'permissions',
          privateNotFile: privateInfo.problem === 'not-file',
          privateUnreadable: privateInfo.problem === 'unreadable',
          inAgent: false,
        },
      });
    }
  }

  const fingerprintCounts = new Map();
  for (const key of keys) {
    fingerprintCounts.set(key.fingerprint, (fingerprintCounts.get(key.fingerprint) || 0) + 1);
  }
  for (const key of keys) key.quality.duplicate = fingerprintCounts.get(key.fingerprint) > 1;

  const agent = await inspectAgent(env, sshAdd);
  const keysByFingerprint = new Map();
  for (const key of keys) {
    const matches = keysByFingerprint.get(key.fingerprint) || [];
    matches.push(key);
    keysByFingerprint.set(key.fingerprint, matches);
  }
  for (const agentKey of agent.keys) {
    const matches = keysByFingerprint.get(agentKey.fingerprint) || [];
    agentKey.matchedPublicPaths = matches.map((key) => key.publicPath);
    agentKey.matchedPrivatePaths = matches.map((key) => key.privatePath);
    for (const key of matches) key.quality.inAgent = true;
  }

  keys.sort((a, b) => {
    const usedA = a.aliases.length ? 0 : 1;
    const usedB = b.aliases.length ? 0 : 1;
    if (usedA !== usedB) return usedA - usedB;
    return a.publicPath.localeCompare(b.publicPath);
  });
  missingPublic.sort((a, b) => a.publicPath.localeCompare(b.publicPath));

  return {
    generatedAt: new Date().toISOString(),
    home,
    shellHome: os.homedir(),
    sshDir,
    configFile,
    customConfig,
    targets,
    hosts,
    suggestedComment: `${username}@${os.hostname()}`,
    keys,
    missingPublic,
    agent,
    summary: {
      keys: keys.length,
      used: keys.filter((key) => key.aliases.length > 0).length,
      installable: keys.filter((key) => key.installTargets.length > 0).length,
      privateWarnings: keys.filter((key) => key.privateSeverity === 'warn').length,
      weak: keys.filter((key) => key.quality.weak).length,
      unused: keys.filter((key) => key.quality.unused).length,
      duplicates: keys.filter((key) => key.quality.duplicate).length,
      missingPublic: missingPublic.length,
      agentKeys: agent.keys.length,
      agentOnly: agent.keys.filter((key) => !(key.matchedPublicPaths || []).length).length,
    },
  };
}
