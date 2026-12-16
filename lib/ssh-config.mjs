/**
 * ~/.ssh/config parsing and surgical editing.
 *
 * The editor works on Host blocks only. Everything else (comments, global
 * options, Include and Match blocks) is left byte-for-byte untouched. Editing a
 * block rebuilds just that block: common fields first, then any extra options.
 */

const COMMON_KEYS = {
  hostname: 'hostName',
  user: 'user',
  port: 'port',
  identityfile: 'identityFile',
};

const RESERVED_KEY = /^(host|match)\b/i;

export class SshConfigError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message || code);
    this.name = 'SshConfigError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

function parseDirectiveLine(raw) {
  const text = String(raw ?? '');
  const trimmed = text.trim();
  if (!trimmed) return { kind: 'blank', text: '' };
  if (trimmed.startsWith('#')) return { kind: 'comment', text: trimmed };
  const match = /^([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+)([\s\S]*)$/.exec(trimmed);
  if (!match) return { kind: 'raw', text: trimmed };
  return {
    kind: 'directive',
    key: match[1].toLowerCase(),
    name: match[1],
    value: match[2].trim(),
    text: trimmed,
  };
}

function isBlankOrComment(line) {
  const trimmed = String(line || '').trim();
  return trimmed === '' || trimmed.startsWith('#');
}

function cleanScalar(value, code) {
  const text = String(value ?? '').trim();
  if (/[\r\n\0]/.test(text)) throw new SshConfigError(code, 'Value contains a line break.');
  if (text.includes('#')) throw new SshConfigError(code, 'Value cannot contain "#".');
  return text;
}

export function normalizeExtra(value) {
  const raw = String(value ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = raw.split('\n').map((line) => line.replace(/[ \t]+$/g, '').trim());
  const cleaned = [];
  for (const line of lines) {
    if (!line) {
      if (cleaned.length && cleaned[cleaned.length - 1] !== '') cleaned.push('');
      continue;
    }
    if (line.includes('\0')) throw new SshConfigError('invalid-extra', 'Invalid character in extra options.');
    if (RESERVED_KEY.test(line)) {
      throw new SshConfigError('reserved-directive', `"${line.split(/\s+/)[0]}" is not allowed in extra options.`, 400, { line });
    }
    cleaned.push(line);
  }
  while (cleaned.length && cleaned[cleaned.length - 1] === '') cleaned.pop();
  return cleaned.join('\n');
}

/** Validate and normalize the form payload. Throws SshConfigError. */
export function normalizeHostInput(input = {}) {
  const aliasText = String(input.aliases ?? '').trim();
  const aliases = aliasText.split(/\s+/).filter(Boolean);
  if (!aliases.length) throw new SshConfigError('alias-required', 'At least one Host alias is required.');
  if (aliases.length > 64) throw new SshConfigError('too-many-aliases', 'Too many aliases.');
  for (const alias of aliases) {
    if (alias.length > 255) throw new SshConfigError('invalid-alias', 'Alias is too long.', 400, { alias });
    if (/[,\s#]/.test(alias)) throw new SshConfigError('invalid-alias', 'Alias contains invalid characters.', 400, { alias });
  }

  const hostName = cleanScalar(input.hostName, 'invalid-hostname');
  const user = cleanScalar(input.user, 'invalid-user');
  if (hostName && /\s/.test(hostName)) {
    throw new SshConfigError('invalid-hostname', 'HostName cannot contain spaces.');
  }
  if (user && /\s/.test(user)) {
    throw new SshConfigError('invalid-user', 'User cannot contain spaces.');
  }

  const port = cleanScalar(input.port, 'invalid-port');
  if (port && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) {
    throw new SshConfigError('invalid-port', 'Port must be between 1 and 65535.');
  }

  const identityFile = cleanScalar(input.identityFile, 'invalid-identity-file');
  if (identityFile && /\s/.test(identityFile)) {
    throw new SshConfigError('invalid-identity-file', 'IdentityFile cannot contain spaces.');
  }

  return {
    aliases,
    hostName,
    user,
    port,
    identityFile,
    extra: normalizeExtra(input.extra),
  };
}

function assertUniqueAliases(parsed, host, blockId = null) {
  const others = parsed.blocks.filter((block) => block.id !== blockId);
  for (const alias of host.aliases) {
    const lower = alias.toLowerCase();
    const clash = others.find((block) => block.aliases.some((existing) => existing.toLowerCase() === lower));
    if (clash) {
      throw new SshConfigError(
        'duplicate-alias',
        `Alias "${alias}" is already used by "${clash.aliases.join(' ')}".`,
        400,
        { alias, aliases: clash.aliases, blockId: clash.id },
      );
    }
  }
}

export function formatHostBlock(host, indent = '') {
  const optionIndent = `${indent}    `;
  const lines = [`${indent}Host ${host.aliases.join(' ')}`];
  if (host.hostName) lines.push(`${optionIndent}HostName ${host.hostName}`);
  if (host.user) lines.push(`${optionIndent}User ${host.user}`);
  if (host.port) lines.push(`${optionIndent}Port ${host.port}`);
  if (host.identityFile) lines.push(`${optionIndent}IdentityFile ${host.identityFile}`);
  const extra = String(host.extra || '');
  if (extra) {
    for (const line of extra.split('\n')) {
      if (!line.trim()) lines.push('');
      else lines.push(`${optionIndent}${line.trim()}`);
    }
  }
  return lines;
}

/**
 * Parse a config into host blocks plus read-only metadata.
 * Block `start`/`end` are 0-based line offsets; `startLine`/`endLine` are
 * 1-based and inclusive for display.
 */
export function parseSshConfig(text) {
  const source = typeof text === 'string' ? text : '';
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(/\r?\n/);

  const starts = [];
  lines.forEach((raw, index) => {
    const parsed = parseDirectiveLine(raw);
    if (parsed.kind === 'directive' && (parsed.key === 'host' || parsed.key === 'match')) {
      starts.push({
        index,
        kind: parsed.key,
        value: parsed.value,
        indent: (raw.match(/^[ \t]*/) || [''])[0],
      });
    }
  });

  const rawBlocks = starts.map((start, position) => {
    const next = starts[position + 1];
    let end = next ? next.index : lines.length;
    if (next) {
      let cursor = end - 1;
      while (cursor > start.index && isBlankOrComment(lines[cursor])) cursor -= 1;
      end = cursor + 1;
    } else {
      let cursor = end - 1;
      while (cursor > start.index && lines[cursor].trim() === '') cursor -= 1;
      end = cursor + 1;
    }
    return { ...start, end };
  });

  const inside = new Set();
  for (const block of rawBlocks) {
    for (let i = block.index; i < block.end; i += 1) inside.add(i);
  }

  const blocks = [];
  const matches = [];
  for (const rawBlock of rawBlocks) {
    const items = [];
    for (let i = rawBlock.index + 1; i < rawBlock.end; i += 1) {
      items.push({ line: i + 1, raw: lines[i], ...parseDirectiveLine(lines[i]) });
    }
    const blockText = lines.slice(rawBlock.index, rawBlock.end).join(eol);
    const directives = items.filter((item) => item.kind === 'directive');

    if (rawBlock.kind === 'match') {
      matches.push({
        id: `m${matches.length}`,
        kind: 'match',
        condition: rawBlock.value,
        start: rawBlock.index,
        end: rawBlock.end,
        startLine: rawBlock.index + 1,
        endLine: rawBlock.end,
        lineCount: rawBlock.end - rawBlock.index,
        optionCount: directives.length,
        raw: blockText,
      });
      continue;
    }

    const aliases = rawBlock.value.split(/\s+/).filter(Boolean);
    const fields = { hostName: '', user: '', port: '', identityFile: '' };
    const seen = new Set();
    const extraItems = [];

    for (const item of items) {
      if (item.kind === 'directive' && COMMON_KEYS[item.key] && !seen.has(item.key)) {
        fields[COMMON_KEYS[item.key]] = item.value;
        seen.add(item.key);
        continue;
      }
      extraItems.push(item);
    }

    const extra = extraItems
      .map((item) => (item.kind === 'blank' ? '' : item.text))
      .join('\n')
      .replace(/\n+$/, '');

    blocks.push({
      id: `h${blocks.length}`,
      kind: 'host',
      start: rawBlock.index,
      end: rawBlock.end,
      startLine: rawBlock.index + 1,
      endLine: rawBlock.end,
      lineCount: rawBlock.end - rawBlock.index,
      indent: rawBlock.indent,
      aliases,
      ...fields,
      extra,
      raw: blockText,
      optionCount: directives.length,
      wildcard: aliases.some((alias) => /[*?]/.test(alias)),
      options: directives.map((item) => ({
        line: item.line,
        key: item.key,
        name: item.name,
        value: item.value,
        raw: item.text,
      })),
    });
  }

  const globals = [];
  const includes = [];
  lines.forEach((raw, index) => {
    if (inside.has(index)) return;
    const parsed = parseDirectiveLine(raw);
    if (parsed.kind !== 'directive' || parsed.key === 'include') return;
    globals.push({ line: index + 1, key: parsed.key, name: parsed.name, value: parsed.value, raw: parsed.text });
  });
  lines.forEach((raw, index) => {
    const parsed = parseDirectiveLine(raw);
    if (parsed.kind === 'directive' && parsed.key === 'include') {
      includes.push({ line: index + 1, patterns: parsed.value.split(/\s+/).filter(Boolean), raw: parsed.text });
    }
  });

  const warnings = [];
  const aliasMap = new Map();
  for (const block of blocks) {
    for (const alias of block.aliases) {
      const key = alias.toLowerCase();
      const list = aliasMap.get(key) || [];
      list.push(block.aliases.join(' '));
      aliasMap.set(key, list);
    }
  }
  for (const [alias, owners] of aliasMap) {
    if (owners.length > 1) warnings.push({ code: 'duplicate-alias', alias, owners });
  }
  if (includes.length) warnings.push({ code: 'includes', count: includes.length });
  if (matches.length) warnings.push({ code: 'match-blocks', count: matches.length });

  const optionCount = blocks.reduce((sum, block) => sum + block.optionCount, 0);
  const stats = {
    hosts: blocks.length,
    options: optionCount,
    matches: matches.length,
    includes: includes.length,
    globals: globals.length,
    lines: lines.filter((line) => line.trim() !== '').length,
    bytes: Buffer.byteLength(source, 'utf8'),
  };

  return { eol, lines, blocks, matches, globals, includes, stats, warnings, raw: source };
}

function findInsertIndex(parsed) {
  const wildcard = parsed.blocks.find((block) => block.aliases.some((alias) => !alias.startsWith('!') && /[*?]/.test(alias)));
  const candidates = [];
  if (wildcard) candidates.push({ start: wildcard.start, reason: 'before-wildcard' });
  if (parsed.matches[0]) candidates.push({ start: parsed.matches[0].start, reason: 'before-match' });
  candidates.sort((a, b) => a.start - b.start);
  const target = candidates[0];
  if (!target) {
    const trailing = parsed.lines.length > 0 && parsed.lines[parsed.lines.length - 1] === '';
    return { index: parsed.lines.length - (trailing ? 1 : 0), reason: 'end' };
  }
  let cursor = target.start - 1;
  while (cursor >= 0 && isBlankOrComment(parsed.lines[cursor])) cursor -= 1;
  return { index: Math.max(0, cursor + 1), reason: target.reason };
}

function insertBlockLines(lines, index, blockLines) {
  const out = [...lines];
  const trailingEmpty = out.length > 0 && out[out.length - 1] === '';
  if (trailingEmpty) out.pop();
  const at = Math.min(Math.max(index, 0), out.length);
  const before = at > 0 && out[at - 1].trim() !== '' ? [''] : [];
  const after = at < out.length && out[at].trim() !== '' ? [''] : [];
  out.splice(at, 0, ...before, ...blockLines, ...after);
  if (trailingEmpty) out.push('');
  return out;
}

/**
 * Apply one create/update/delete operation and return the complete new text.
 * Throws SshConfigError for invalid input or a missing block.
 */
export function applyHostChange(text, { action, blockId = null, host = null } = {}) {
  if (!['create', 'update', 'delete'].includes(action)) {
    throw new SshConfigError('bad-action', 'Unknown config action.');
  }
  const parsed = parseSshConfig(text);
  const lines = [...parsed.lines];

  if (action === 'create') {
    const input = normalizeHostInput(host);
    assertUniqueAliases(parsed, input);
    const blockLines = formatHostBlock(input, '');
    let { index, reason } = findInsertIndex(parsed);
    if (!Number.isFinite(index)) {
      const trailing = lines.length > 0 && lines[lines.length - 1] === '';
      index = lines.length - (trailing ? 1 : 0);
      reason = 'end';
    }
    const next = insertBlockLines(lines, index, blockLines);
    return {
      text: next.join(parsed.eol),
      action,
      insertReason: reason,
      aliases: input.aliases,
    };
  }

  const block = parsed.blocks.find((item) => item.id === blockId);
  if (!block) {
    throw new SshConfigError('missing-block', 'That Host block no longer exists.', 404);
  }

  if (action === 'update') {
    const input = normalizeHostInput(host);
    assertUniqueAliases(parsed, input, block.id);
    const blockLines = formatHostBlock(input, block.indent);
    lines.splice(block.start, block.end - block.start, ...blockLines);
    return { text: lines.join(parsed.eol), action, aliases: input.aliases, blockId: block.id };
  }

  lines.splice(block.start, block.end - block.start);
  while (lines.length > 1 && lines[lines.length - 1] === '' && lines[lines.length - 2].trim() === '') {
    lines.pop();
  }
  return { text: lines.join(parsed.eol), action, aliases: block.aliases, blockId: block.id };
}
