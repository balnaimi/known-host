import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyDeletes,
  buildGroups,
  hashHost,
  hostMatchesHash,
  parseKnownHosts,
  parseLine,
} from '../lib/known-hosts.mjs';
import { decorateGroups } from '../lib/names.mjs';

const b64 = (value) => Buffer.from(value).toString('base64');
const KEY_1 = b64('ed25519-key-one-0001');
const KEY_2 = b64('rsa-key-two-00000002');
const KEY_3 = b64('ed25519-key-three-003');
const SALT = b64('0123456789abcdefghij');
const HIDDEN = 'hidden.lan';
const HASHED = `|1|${SALT}|${hashHost(HIDDEN, SALT)}`;

const FIXTURE = [
  '# a comment',
  '',
  `192.168.1.10 ssh-ed25519 ${KEY_1}`,
  `192.168.1.10 ssh-rsa ${KEY_2}`,
  `192.168.1.11,server-b.lan ssh-ed25519 ${KEY_1} trailing comment`,
  `${HASHED} ssh-ed25519 ${KEY_3}`,
  `@revoked 192.168.1.99 ssh-rsa ${KEY_2}`,
  'bare-key-without-host',
  `192.168.1.12 ssh-ed25519 not-base64!!`,
].join('\n') + '\n';

test('parses comments, blanks, entries, markers and invalid lines', () => {
  const parsed = parseKnownHosts(FIXTURE);
  assert.equal(parsed.lines[0].kind, 'comment');
  assert.equal(parsed.lines[1].kind, 'blank');
  assert.equal(parsed.lines[2].kind, 'entry');
  assert.match(parsed.lines[2].fingerprint, /^SHA256:[A-Za-z0-9+/]{43}$/);
  assert.equal(parsed.lines[4].hosts.length, 2);
  assert.equal(parsed.lines[4].comment, 'trailing comment');
  assert.equal(parsed.lines[5].hosts[0].hashed, true);
  assert.equal(parsed.lines[6].marker, '@revoked');
  assert.equal(parsed.lines[7].reason, 'incomplete');
  assert.equal(parsed.lines[8].reason, 'bad-key');
});

test('groups hosts, dedupes keys and detects shared fingerprints', () => {
  const parsed = parseKnownHosts(FIXTURE);
  const { groups, stats } = buildGroups(parsed);
  const byName = new Map(groups.map((group) => [group.name, group]));

  assert.equal(byName.get('192.168.1.10').keys.length, 2);
  assert.equal(byName.get('192.168.1.10').shared.length, 1);
  assert.equal(byName.get('192.168.1.11').shared.length, 1);
  assert.equal(byName.get('server-b.lan').shared.length, 1);
  assert.equal(byName.get('192.168.1.10').shared[0].with.length, 2);

  // @revoked keys never make hosts look "shared".
  assert.equal(byName.get('192.168.1.99').shared.length, 0);
  assert.equal(byName.get(HASHED).kind, 'hashed');
  assert.equal(stats.invalid, 2);
  assert.equal(stats.keys, 5);
  assert.equal(stats.servers, 4);
  assert.equal(stats.crossIpKeys, 1);
  assert.equal(stats.crossIpGroups, 2);
  assert.equal(Boolean(byName.get('192.168.1.10').dupIp), true);
  assert.equal(Boolean(byName.get('192.168.1.11').dupIp), true);
  assert.equal(Boolean(byName.get('server-b.lan').dupIp), false);
});

test('decorateGroups links names that share a key', () => {
  const parsed = parseKnownHosts(FIXTURE);
  const { groups } = buildGroups(parsed);
  const index = { lookup: () => ({ aliases: [], names: [], target: '', user: '', port: '' }) };
  decorateGroups(groups, index);
  const group = groups.find((entry) => entry.name === '192.168.1.11');
  assert.deepEqual(group.linkedNames.sort(), ['server-b.lan']);
});

test('removes one host from a multi-host line and keeps the other', () => {
  const parsed = parseKnownHosts(FIXTURE);
  const result = applyDeletes(parsed, [{ line: 5, host: '192.168.1.11' }]);
  assert.match(result.text, /^server-b\.lan ssh-ed25519 /m);
  assert.doesNotMatch(result.text, /192\.168\.1\.11/);
  assert.equal(result.removedHosts, 1);
  assert.equal(result.removedLines, 0);
  assert.ok(result.text.endsWith('\n'));
});

test('removes whole lines and reports counts', () => {
  const parsed = parseKnownHosts(FIXTURE);
  const result = applyDeletes(parsed, [
    { line: 3, whole: true },
    { line: 4, whole: true },
    { line: 8, whole: true },
  ]);
  assert.doesNotMatch(result.text, /192\.168\.1\.10/);
  assert.doesNotMatch(result.text, /bare-key-without-host/);
  assert.equal(result.removedLines, 3);
  assert.equal(result.removedHosts, 2);
});

test('rejects stale targets instead of silently skipping them', () => {
  const parsed = parseKnownHosts(FIXTURE);
  assert.throws(
    () => applyDeletes(parsed, [{ line: 3, host: 'nope.lan' }]),
    (error) => error.code === 'stale-target' && error.status === 409,
  );
  assert.throws(
    () => applyDeletes(parsed, [{ line: 999, host: 'nope.lan' }]),
    (error) => error.code === 'stale-target' && error.status === 409,
  );
});

test('hashed hosts can be verified but not reversed blindly', () => {
  assert.equal(hostMatchesHash(HIDDEN, HASHED), true);
  assert.equal(hostMatchesHash('other.lan', HASHED), false);

  const line = parseLine(`${HASHED} ssh-ed25519 ${KEY_3}`, 1);
  assert.equal(line.hosts[0].hashed, true);
  assert.equal(line.hosts[0].hash.length > 10, true);
});

test('preserves CRLF line endings', () => {
  const text = `a.lan ssh-ed25519 ${KEY_1}\r\nb.lan ssh-ed25519 ${KEY_2}\r\n`;
  const parsed = parseKnownHosts(text);
  assert.equal(parsed.eol, '\r\n');
  const result = applyDeletes(parsed, [{ line: 1, whole: true }]);
  assert.equal(result.text, `b.lan ssh-ed25519 ${KEY_2}\r\n`);
});

test('deleting every entry leaves an empty file, not a blank line', () => {
  const parsed = parseKnownHosts(`a.lan ssh-ed25519 ${KEY_1}\n`);
  const result = applyDeletes(parsed, [{ line: 1, whole: true }]);
  assert.equal(result.text, '');
});

test('unknown markers and bad host patterns are surfaced as invalid', () => {
  assert.equal(parseLine(`@bogus a.lan ssh-ed25519 ${KEY_1}`).reason, 'unknown-marker');
  assert.equal(parseLine(`|1|bad ssh-ed25519 ${KEY_1}`).reason, 'bad-host');
  assert.equal(parseLine(`a.lan weirdscheme ${KEY_1}`).reason, 'unknown-key-type');
});
