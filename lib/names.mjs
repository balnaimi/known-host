/**
 * Human-friendly names for IPs in known_hosts.
 *
 * Sources:
 *  - ~/.ssh/config (Host aliases, HostName, User, Port, Include)
 *  - /etc/hosts
 *
 * Everything is best effort: a broken config must never break the UI.
 */

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { hostWithoutPort, isIpHost } from './known-hosts.mjs';

const MAX_DEPTH = 3;
const MAX_FILES = 40;

function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

function expandHome(value, home) {
  if (value === '~') return home;
  if (value.startsWith('~/')) return path.join(home, value.slice(2));
  return value;
}

async function readConfigFile(file, out, seen, depth, home) {
  if (depth > MAX_DEPTH || seen.size >= MAX_FILES) return;
  let real;
  try {
    real = await fsp.realpath(file);
  } catch {
    return;
  }
  if (seen.has(real)) return;
  seen.add(real);

  let text;
  try {
    text = await fsp.readFile(real, 'utf8');
  } catch {
    return;
  }

  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = stripComment(raw).trim();
    if (!line) continue;
    const match = /^([A-Za-z][A-Za-z0-9]*)(?:[=\s]+(.*))?$/.exec(line);
    if (!match) continue;
    const key = match[1].toLowerCase();
    const value = (match[2] || '').trim();

    if (key === 'host') {
      current = {
        patterns: value.split(/\s+/).filter(Boolean),
        hostName: '',
        user: '',
        port: '',
        file: real,
      };
      out.push(current);
    } else if (key === 'match') {
      current = null;
    } else if (key === 'include') {
      for (const rawPattern of value.split(/\s+/).filter(Boolean)) {
        const pattern = expandHome(rawPattern, home);
        const absolute = path.isAbsolute(pattern) ? pattern : path.join(path.dirname(real), pattern);
        let files = [];
        try {
          files = typeof fs.globSync === 'function' ? fs.globSync(absolute) : [absolute];
        } catch {
          files = [];
        }
        for (const included of files.slice(0, 20)) {
          await readConfigFile(included, out, seen, depth + 1, home);
        }
      }
    } else if (current) {
      if (key === 'hostname') current.hostName = value;
      else if (key === 'user') current.user = value;
      else if (key === 'port') current.port = value;
    }
  }
}

async function readHostsFile(file) {
  const map = new Map();
  let text;
  try {
    text = await fsp.readFile(file, 'utf8');
  } catch {
    return map;
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = stripComment(raw).trim();
    if (!line) continue;
    const fields = line.split(/\s+/);
    if (fields.length < 2) continue;
    const ip = fields[0];
    if (!isIpHost(ip)) continue;
    const names = fields.slice(1).filter(Boolean);
    if (!names.length) continue;
    const existing = map.get(ip) || [];
    map.set(ip, [...new Set([...existing, ...names])]);
  }
  return map;
}

/**
 * Build a lookup object used to decorate known_hosts groups.
 */
export async function loadNameIndex({ home = os.homedir(), hostsFile = '/etc/hosts' } = {}) {
  const entries = [];
  const seen = new Set();
  await readConfigFile(path.join(home, '.ssh', 'config'), entries, seen, 0, home);
  const hostsMap = await readHostsFile(hostsFile);

  const byTarget = new Map(); // hostname -> { aliases, user, port, files }
  const byAlias = new Map(); // alias -> { target, user, port }

  for (const entry of entries) {
    if (!entry.hostName) continue;
    const target = entry.hostName.toLowerCase();
    let record = byTarget.get(target);
    if (!record) {
      record = { aliases: new Set(), user: '', port: '', files: new Set() };
      byTarget.set(target, record);
    }
    if (!record.user && entry.user) record.user = entry.user;
    if (!record.port && entry.port) record.port = entry.port;
    record.files.add(entry.file);

    for (const pattern of entry.patterns) {
      if (!pattern || /[*?!]/.test(pattern)) continue;
      record.aliases.add(pattern);
      if (!byAlias.has(pattern.toLowerCase())) {
        byAlias.set(pattern.toLowerCase(), {
          target: entry.hostName,
          user: entry.user,
          port: entry.port,
        });
      }
    }
  }

  return {
    lookup(host) {
      const bare = hostWithoutPort(host);
      const lc = bare.toLowerCase();
      const targetInfo = byTarget.get(lc);
      const aliasInfo = byAlias.get(lc);
      return {
        aliases: targetInfo ? [...targetInfo.aliases] : [],
        names: hostsMap.get(bare) || [],
        target: aliasInfo ? aliasInfo.target : '',
        user: (targetInfo && targetInfo.user) || (aliasInfo && aliasInfo.user) || '',
        port: (targetInfo && targetInfo.port) || (aliasInfo && aliasInfo.port) || '',
      };
    },
    entries,
  };
}

/** Attach aliases, /etc/hosts names and key-linked names to every group. */
export function decorateGroups(groups, index) {
  const namesByFp = new Map();
  for (const group of groups) {
    if (group.kind !== 'name') continue;
    for (const key of group.keys) {
      if (!key.fp) continue;
      let names = namesByFp.get(key.fp);
      if (!names) {
        names = new Set();
        namesByFp.set(key.fp, names);
      }
      names.add(group.name);
    }
  }

  for (const group of groups) {
    group.aliases = [];
    group.names = [];
    group.linkedNames = [];
    group.targetHost = '';
    group.user = '';
    group.port = '';

    if (group.kind === 'ip' || group.kind === 'name') {
      const info = index.lookup(group.name);
      group.aliases = info.aliases;
      group.names = info.names;
      group.targetHost = info.target;
      group.user = info.user;
      group.port = info.port;
    }

    if (group.kind !== 'invalid') {
      const linked = new Set();
      for (const key of group.keys) {
        const names = namesByFp.get(key.fp);
        if (!names) continue;
        for (const name of names) {
          if (name.toLowerCase() !== group.name.toLowerCase()) linked.add(name);
        }
      }
      group.linkedNames = [...linked];
    }
  }

  return groups;
}
