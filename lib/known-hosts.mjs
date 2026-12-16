/**
 * known_hosts parsing, grouping and surgical deletion.
 *
 * The file format (one entry per line):
 *   [@cert-authority|@revoked] host[,host...] keytype base64 [comment]
 *
 * Hosts are either plain text ("192.168.1.5", "[::1]:2222") or hashed
 * ("|1|salt|hash"), where hash = base64(HMAC-SHA1(salt, hostname)).
 */

import crypto from 'node:crypto';
import net from 'node:net';

const KEY_TYPE_RE = /^(?:ssh|ecdsa|sk)-[A-Za-z0-9@._-]+$/;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const HASHED_RE = /^\|1\|([A-Za-z0-9+/]+={0,2})\|([A-Za-z0-9+/]+={0,2})$/;

export class KnownHostsError extends Error {
  constructor(code, message, status = 400) {
    super(message || code);
    this.name = 'KnownHostsError';
    this.code = code;
    this.status = status;
  }
}

function isBase64(value) {
  return typeof value === 'string' && value.length >= 16 && value.length % 4 === 0 && B64_RE.test(value);
}

/** OpenSSH-style SHA256 fingerprint for a base64 key blob. */
export function fingerprintOf(keyBase64) {
  const blob = Buffer.from(keyBase64, 'base64');
  return 'SHA256:' + crypto.createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
}

/** HMAC-SHA1 host hash used by HashKnownHosts (base64, no padding rules apply). */
export function hashHost(host, saltBase64) {
  const salt = Buffer.from(saltBase64, 'base64');
  return crypto.createHmac('sha1', salt).update(host).digest('base64');
}

export function hostMatchesHash(host, hashedToken) {
  const m = HASHED_RE.exec(String(hashedToken || ''));
  if (!m) return false;
  const expected = Buffer.from(m[2], 'base64');
  const actual = Buffer.from(hashHost(host, m[1]), 'base64');
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

/** Strip a port from "[::1]:22" / "host:2222" for name lookups. */
export function hostWithoutPort(host) {
  const text = String(host || '');
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(text);
  if (bracketed) return bracketed[1];
  const withPort = /^([^:]+):(\d+)$/.exec(text);
  return withPort ? withPort[1] : text;
}

export function splitHostPort(host) {
  const text = String(host || '');
  const bracketed = /^\[([^\]]+)\](?::(\d+))?$/.exec(text);
  if (bracketed) return { name: bracketed[1], port: bracketed[2] ? Number(bracketed[2]) : 0 };
  const withPort = /^([^:]+):(\d+)$/.exec(text);
  if (withPort) return { name: withPort[1], port: Number(withPort[2]) };
  return { name: text, port: 0 };
}

export function isIpHost(host) {
  return net.isIP(hostWithoutPort(host)) > 0;
}

/** True for LAN / mDNS style names, useful for sorting and copy hints. */
export function isLocalHost(host) {
  const h = hostWithoutPort(host).toLowerCase();
  if (net.isIP(h)) {
    if (net.isIPv4(h)) {
      return /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^127\./.test(h);
    }
    return h === '::1' || /^f[cd]/.test(h) || /^fe[89ab]/.test(h);
  }
  return /\.(local|lan|lab|home|internal|intranet|home\.arpa)$/.test(h) || !h.includes('.');
}

function tokenizeFields(raw) {
  const fields = [];
  let pos = 0;
  while (pos < raw.length) {
    while (pos < raw.length && /\s/.test(raw[pos])) pos += 1;
    if (pos >= raw.length) break;
    const start = pos;
    while (pos < raw.length && !/\s/.test(raw[pos])) pos += 1;
    fields.push({ text: raw.slice(start, pos), start, end: pos });
  }
  return fields;
}

function makeHostToken(text, start, end) {
  if (text.startsWith('|')) {
    const m = HASHED_RE.exec(text);
    if (!m) return { text, start, end, hashed: true, invalid: true };
    return { text, start, end, hashed: true, salt: m[1], hash: m[2] };
  }
  return { text, start, end, hashed: false };
}

function splitHosts(field, raw) {
  const tokens = [];
  let start = field.start;
  for (let i = field.start; i <= field.end; i += 1) {
    const atEnd = i === field.end;
    if (atEnd || raw[i] === ',') {
      if (i > start) tokens.push(makeHostToken(raw.slice(start, i), start, i));
      start = i + 1;
    }
  }
  return tokens;
}

/**
 * Parse one line without throwing; malformed entries become kind="invalid"
 * so the UI can show and delete them instead of hiding them.
 */
export function parseLine(raw, no = 0) {
  const base = {
    no, raw, kind: 'entry', marker: null, hosts: [], hostsField: null,
    keyType: null, keyBase64: null, fingerprint: null, comment: '', reason: null,
  };

  if (!raw || !raw.trim()) return { ...base, kind: 'blank' };
  const trimmed = raw.trim();
  if (trimmed.startsWith('#')) return { ...base, kind: 'comment' };

  const fields = tokenizeFields(raw);
  let idx = 0;
  let marker = null;
  if (fields[0] && fields[0].text.startsWith('@')) {
    marker = fields[0].text;
    idx = 1;
    if (marker !== '@cert-authority' && marker !== '@revoked') {
      return { ...base, kind: 'invalid', marker, reason: 'unknown-marker' };
    }
  }
  if (fields.length - idx < 3) return { ...base, kind: 'invalid', marker, reason: 'incomplete' };

  const hostField = fields[idx];
  const keyField = fields[idx + 1];
  const blobField = fields[idx + 2];

  if (!KEY_TYPE_RE.test(keyField.text)) {
    return { ...base, kind: 'invalid', marker, reason: 'unknown-key-type' };
  }
  if (!isBase64(blobField.text)) {
    return { ...base, kind: 'invalid', marker, reason: 'bad-key' };
  }

  const hosts = splitHosts(hostField, raw);
  if (!hosts.length || hosts.some((h) => h.invalid)) {
    return { ...base, kind: 'invalid', marker, reason: 'bad-host' };
  }

  const commentStart = fields[idx + 3] ? fields[idx + 3].start : null;
  return {
    ...base,
    kind: 'entry',
    marker,
    hostsField: { start: hostField.start, end: hostField.end },
    hosts,
    keyType: keyField.text,
    keyBase64: blobField.text,
    fingerprint: fingerprintOf(blobField.text),
    comment: commentStart === null ? '' : raw.slice(commentStart).trim(),
  };
}

export function parseKnownHosts(text) {
  const source = typeof text === 'string' ? text : '';
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/).map((raw, index) => parseLine(raw, index + 1));
  return { eol, lines };
}

/**
 * Group entries by the exact host token they cover. Hashed tokens become their
 * own group (their name is unknown), invalid lines become single-line groups.
 */
export function buildGroups(parsed) {
  const groups = new Map();

  const ensure = (id, init) => {
    let group = groups.get(id);
    if (!group) {
      group = { id, keys: [], lineNumbers: [], shared: [], ...init };
      groups.set(id, group);
    }
    return group;
  };

  for (const line of parsed.lines) {
    if (line.kind === 'blank' || line.kind === 'comment') continue;

    if (line.kind === 'invalid') {
      ensure(`bad:${line.no}`, {
        kind: 'invalid',
        name: `#${line.no}`,
        reason: line.reason,
        raw: line.raw.trim().slice(0, 200),
        lineNumbers: [line.no],
      });
      continue;
    }

    for (const host of line.hosts) {
      const id = host.hashed ? `x:${host.text}` : `h:${host.text}`;
      const group = ensure(id, {
        kind: host.hashed ? 'hashed' : isIpHost(host.text) ? 'ip' : 'name',
        name: host.text,
        rawHost: host.text,
        hashShort: host.hashed ? host.hash.slice(0, 10) : null,
      });
      group.keys.push({
        line: line.no,
        type: line.keyType,
        fp: line.fingerprint,
        marker: line.marker,
        comment: line.comment,
        hosts: line.hosts.map((h) => (h.hashed ? 'hashed' : h.text)),
      });
      if (!group.lineNumbers.includes(line.no)) group.lineNumbers.push(line.no);
    }
  }

  const fpGroups = new Map();
  for (const group of groups.values()) {
    const seen = new Set();
    group.keys = group.keys.filter((key) => {
      const id = `${key.line}|${key.type}|${key.fp}|${key.marker}`;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    group.lineNumbers.sort((a, b) => a - b);
    group.keys.sort((a, b) => a.line - b.line || a.type.localeCompare(b.type));

    for (const key of group.keys) {
      if (!key.fp || key.marker === '@revoked') continue;
      let ids = fpGroups.get(key.fp);
      if (!ids) {
        ids = new Set();
        fpGroups.set(key.fp, ids);
      }
      ids.add(group.id);
    }
  }

  for (const [fp, ids] of fpGroups) {
    if (ids.size < 2) continue;
    for (const id of ids) {
      const group = groups.get(id);
      if (group.shared.some((s) => s.fp === fp)) continue;
      group.shared.push({ fp, with: [...ids].filter((other) => other !== id) });
    }
  }

  // The DHCP signal: the same host key remembered for more than one IP.
  // A hostname + its own IP sharing a key is expected and is not counted.
  const crossIpGroups = new Set();
  let crossIpKeys = 0;
  for (const [fp, ids] of fpGroups) {
    const ipIds = [...ids].filter((id) => groups.get(id).kind === 'ip');
    if (ipIds.length < 2) continue;
    crossIpKeys += 1;
    for (const id of ipIds) {
      crossIpGroups.add(id);
      const group = groups.get(id);
      group.dupIp = (group.dupIp || 0) + 1;
    }
  }

  const list = [...groups.values()];
  const entryLines = parsed.lines.filter((l) => l.kind === 'entry');
  const stats = {
    groups: list.length,
    servers: list.filter((g) => g.kind === 'ip' || g.kind === 'name').length,
    keys: entryLines.length,
    sharedKeys: [...fpGroups.values()].filter((ids) => ids.size > 1).length,
    sharedGroups: list.filter((g) => g.shared.length > 0).length,
    crossIpKeys,
    crossIpGroups: crossIpGroups.size,
    hashed: list.filter((g) => g.kind === 'hashed').length,
    invalid: list.filter((g) => g.kind === 'invalid').length,
    lines: parsed.lines.filter((l) => l.raw !== '').length,
  };

  return { groups: list, stats };
}

/**
 * Remove specific host tokens (or whole lines) while keeping every other byte
 * of the file intact. Throws a 409 when the requested target no longer exists.
 */
export function applyDeletes(parsed, targets) {
  if (!Array.isArray(targets) || targets.length === 0) {
    throw new KnownHostsError('no-targets', 'No deletion targets were provided.', 400);
  }

  const byLine = new Map();
  for (const target of targets) {
    if (!target || typeof target !== 'object') {
      throw new KnownHostsError('bad-target', 'Invalid deletion target.', 400);
    }
    const lineNo = Number(target.line);
    if (!Number.isInteger(lineNo) || lineNo < 1) {
      throw new KnownHostsError('bad-target', 'Invalid line number.', 400);
    }
    const entry = byLine.get(lineNo) || { whole: false, hosts: new Set() };
    if (target.whole === true) entry.whole = true;
    if (typeof target.host === 'string' && target.host.length > 0) entry.hosts.add(target.host);
    if (!entry.whole && entry.hosts.size === 0) {
      throw new KnownHostsError('bad-target', 'A deletion target needs a host or whole=true.', 400);
    }
    byLine.set(lineNo, entry);
  }

  const byNo = new Map(parsed.lines.map((line) => [line.no, line]));
  for (const lineNo of byLine.keys()) {
    if (!byNo.has(lineNo)) {
      throw new KnownHostsError('stale-target', `Line ${lineNo} is no longer in the file.`, 409);
    }
  }

  const out = [];
  let removedLines = 0;
  let removedHosts = 0;

  for (const line of parsed.lines) {
    const target = byLine.get(line.no);
    if (!target) {
      out.push(line.raw);
      continue;
    }
    if (target.whole) {
      removedLines += 1;
      removedHosts += line.hosts ? line.hosts.length : 0;
      continue;
    }
    if (line.kind !== 'entry') {
      throw new KnownHostsError('stale-target', `Line ${line.no} can no longer be edited by host.`, 409);
    }
    for (const host of target.hosts) {
      if (!line.hosts.some((h) => h.text === host)) {
        throw new KnownHostsError('stale-target', `"${host}" is no longer on line ${line.no}.`, 409);
      }
    }
    const remaining = line.hosts.filter((h) => !target.hosts.has(h.text));
    removedHosts += line.hosts.length - remaining.length;
    if (remaining.length === 0) {
      removedLines += 1;
      continue;
    }
    const newHosts = remaining.map((h) => h.text).join(',');
    out.push(line.raw.slice(0, line.hostsField.start) + newHosts + line.raw.slice(line.hostsField.end));
  }

  if (removedLines === 0 && removedHosts === 0) {
    throw new KnownHostsError('nothing-removed', 'Nothing matched the requested deletion.', 400);
  }

  return { text: out.join(parsed.eol), removedLines, removedHosts };
}
