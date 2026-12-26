/**
 * Read-only SSH health checks.
 *
 * This module never fixes permissions itself. It reports what it found and,
 * where useful, the exact non-destructive command the user can run.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { parseKnownHosts } from './known-hosts.mjs';
import { parseSshConfig } from './ssh-config.mjs';

const LEGACY_ALGORITHM_DIRECTIVES = new Set([
  'hostkeyalgorithms',
  'pubkeyacceptedalgorithms',
  'pubkeyacceptedkeytypes',
]);
const LEGACY_ALGORITHM_RE = /\bssh-(?:rsa|dss)\b/i;

function modeString(stat) {
  return (stat.mode & 0o777).toString(8).padStart(3, '0');
}

function shellQuote(value) {
  const text = String(value);
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(text)) return text;
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

export function resolveIdentityPath(raw, home, username) {
  let value = String(raw ?? '').trim();
  if (!value) return null;
  if (value === '~') value = home;
  else if (value.startsWith('~/')) value = path.join(home, value.slice(2));
  else if (value.startsWith('%d/')) value = path.join(home, value.slice(3));
  else {
    value = value.replace(/%d/g, home).replace(/%u/g, username);
    if (/%[A-Za-z]/.test(value)) return null;
  }
  if (!path.isAbsolute(value)) return null;
  return path.normalize(value);
}

/** Collect configured IdentityFile paths and the Host aliases that use them. */
export function collectIdentitySpecs(parsedConfig) {
  const identitySpecs = new Map();
  const addIdentity = (raw, alias) => {
    const configured = String(raw ?? '').trim();
    if (!configured) return;
    const key = `${alias}\u0000${configured}`;
    if (!identitySpecs.has(key)) identitySpecs.set(key, { configured, alias });
  };
  if (parsedConfig) {
    for (const block of parsedConfig.blocks) {
      const alias = block.aliases.find((item) => !item.startsWith('!')) || block.aliases[0] || '';
      addIdentity(block.identityFile, alias);
      for (const option of block.options || []) {
        if (String(option.key).toLowerCase() === 'identityfile') addIdentity(option.value, alias);
      }
    }
    for (const global of parsedConfig.globals || []) {
      if (String(global.key).toLowerCase() === 'identityfile') addIdentity(global.value, '');
    }
  }
  return [...identitySpecs.values()];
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

function classifyIdentity(entry) {
  if (!entry.resolved) {
    return {
      ...entry,
      severity: 'info',
      exists: false,
      resolved: false,
      problem: 'unresolved',
      fix: '',
    };
  }
  if (!entry.stat) {
    return {
      ...entry,
      severity: 'warn',
      exists: false,
      problem: 'missing',
      fix: '',
    };
  }
  const mode = modeString(entry.stat);
  if (!entry.stat.isFile()) {
    return {
      ...entry,
      severity: 'warn',
      exists: true,
      mode,
      problem: 'not-file',
      fix: '',
    };
  }
  if ((entry.stat.mode & 0o077) !== 0) {
    return {
      ...entry,
      severity: 'warn',
      exists: true,
      mode,
      problem: 'permissions',
      fix: `chmod 600 ${shellQuote(entry.path)}`,
    };
  }
  return {
    ...entry,
    severity: 'ok',
    exists: true,
    mode,
    problem: '',
    fix: '',
  };
}

function checkAgent(env, sshAdd) {
  const socket = env.SSH_AUTH_SOCK || '';
  if (!socket) {
    return { status: 'not-running', severity: 'info', keys: 0, socket: '' };
  }
  return fs.stat(socket).then((stat) => {
    if (!stat.isSocket()) {
      return { status: 'socket-invalid', severity: 'warn', keys: 0, socket };
    }
    const result = spawnSync(sshAdd, ['-l'], {
      encoding: 'utf8',
      timeout: 1500,
      maxBuffer: 64 * 1024,
    });
    if (result.error) {
      if (result.error.code === 'ENOENT') {
        return { status: 'unavailable', severity: 'info', keys: 0, socket };
      }
      return { status: 'unreachable', severity: 'warn', keys: 0, socket };
    }
    if (result.status === 0) {
      const keys = String(result.stdout || '').split(/\r?\n/).filter(Boolean).length;
      return { status: 'running', severity: 'ok', keys, socket };
    }
    if (result.status === 1) {
      return { status: 'empty', severity: 'info', keys: 0, socket };
    }
    return { status: 'unreachable', severity: 'warn', keys: 0, socket };
  }).catch(() => ({
    status: 'socket-missing',
    severity: 'warn',
    keys: 0,
    socket,
  }));
}

/**
 * Inspect file permissions, configured identity files, legacy algorithms and
 * the session ssh-agent. Returns data only; the renderer owns all wording.
 */
export async function inspectSshHealth({
  home = os.homedir(),
  knownHostsPath = path.join(home, '.ssh', 'known_hosts'),
  configPath = path.join(home, '.ssh', 'config'),
  env = process.env,
  sshAdd = 'ssh-add',
  username = os.userInfo().username,
} = {}) {
  const directories = [];
  const files = [];
  const identities = [];

  const dirs = [...new Set([path.join(home, '.ssh'), path.dirname(knownHostsPath), path.dirname(configPath)])];
  for (const dir of dirs) {
    let stat = null;
    try {
      stat = await fs.stat(dir);
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
    if (!stat) {
      directories.push({ path: dir, exists: false, severity: 'info', fix: '' });
      continue;
    }
    const mode = modeString(stat);
    const restricted = stat.isDirectory() && (stat.mode & 0o077) === 0;
    directories.push({
      path: dir,
      exists: true,
      isDirectory: stat.isDirectory(),
      mode,
      severity: restricted ? 'ok' : 'warn',
      fix: restricted ? '' : `chmod 700 ${shellQuote(dir)}`,
    });
  }

  const knownHosts = await readOptional(knownHostsPath);
  const config = await readOptional(configPath);
  for (const [target, pathName, info] of [
    ['known_hosts', knownHostsPath, knownHosts],
    ['config', configPath, config],
  ]) {
    if (!info) {
      files.push({ target, path: pathName, exists: false, severity: 'info', fix: '' });
      continue;
    }
    const mode = modeString(info.stat);
    const writableByOthers = (info.stat.mode & 0o022) !== 0;
    files.push({
      target,
      path: pathName,
      exists: true,
      mode,
      writableByOthers,
      severity: writableByOthers ? 'warn' : 'ok',
      fix: writableByOthers ? `chmod 600 ${shellQuote(pathName)}` : '',
    });
  }

  let parsedConfig = null;
  if (config) {
    try {
      parsedConfig = parseSshConfig(config.text);
    } catch {
      parsedConfig = null;
    }
  }

  const identitySpecs = collectIdentitySpecs(parsedConfig);
  const identityGroups = new Map();
  for (const spec of identitySpecs) {
    const resolved = resolveIdentityPath(spec.configured, home, username);
    const groupKey = resolved ? `path:${resolved}` : `raw:${spec.configured}`;
    let group = identityGroups.get(groupKey);
    if (!group) {
      group = { resolved, configured: spec.configured, aliases: [] };
      identityGroups.set(groupKey, group);
    }
    if (spec.alias && !group.aliases.includes(spec.alias)) group.aliases.push(spec.alias);
  }
  for (const group of identityGroups.values()) {
    let stat = null;
    if (group.resolved) {
      try {
        stat = await fs.stat(group.resolved);
      } catch (error) {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      }
    }
    const entry = {
      configured: group.configured,
      alias: group.aliases[0] || '',
      aliases: group.aliases,
      path: group.resolved || group.configured,
      resolved: Boolean(group.resolved),
      stat,
    };
    const { stat: _stat, ...publicEntry } = classifyIdentity(entry);
    identities.push(publicEntry);
  }

  const dsaEntries = [];
  if (knownHosts) {
    for (const line of parseKnownHosts(knownHosts.text).lines) {
      if (line.kind === 'entry' && line.keyType === 'ssh-dss') {
        dsaEntries.push({
          line: line.no,
          hosts: line.hosts.filter((host) => !host.hashed).map((host) => host.text),
          type: line.keyType,
        });
      }
    }
  }
  const configLegacy = [];
  if (parsedConfig) {
    const inspectOption = (option, alias) => {
      const key = String(option.key).toLowerCase();
      if (!LEGACY_ALGORITHM_DIRECTIVES.has(key)) return;
      const tokens = String(option.value || '').split(/[,\s]+/).filter(Boolean);
      if (!tokens.some((token) => !token.startsWith('-') && LEGACY_ALGORITHM_RE.test(token))) return;
      configLegacy.push({ key, value: option.value, alias });
    };
    for (const block of parsedConfig.blocks) {
      const alias = block.aliases.find((item) => !item.startsWith('!')) || block.aliases[0] || '';
      for (const option of block.options || []) inspectOption(option, alias);
    }
    for (const global of parsedConfig.globals || []) inspectOption(global, '');
  }
  const weakAlgorithms = {
    severity: dsaEntries.length || configLegacy.length ? 'warn' : 'ok',
    knownHosts: dsaEntries,
    config: configLegacy,
  };

  const agent = await checkAgent(env, sshAdd);

  let warnings = 0;
  let errors = 0;
  for (const check of [...directories, ...files, ...identities]) {
    if (check.severity === 'warn') warnings += 1;
    if (check.severity === 'error') errors += 1;
  }
  if (dsaEntries.length) warnings += 1;
  if (configLegacy.length) warnings += 1;
  if (agent.severity === 'warn') warnings += 1;
  if (agent.severity === 'error') errors += 1;

  return {
    generatedAt: new Date().toISOString(),
    home,
    knownHostsPath,
    configPath,
    directories,
    files,
    identities,
    weakAlgorithms,
    agent,
    summary: { warnings, errors },
  };
}
