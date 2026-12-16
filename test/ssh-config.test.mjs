import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyHostChange,
  formatHostBlock,
  normalizeHostInput,
  parseSshConfig,
} from '../lib/ssh-config.mjs';

const SAMPLE = `# SSH configuration file
Host devserver
    HostName 192.168.30.35
    User mrn

Host Termix
    HostName termix.majlis.lab
    User mrn
    PreferredAuthentications keyboard-interactive,password
`;

test('parses host blocks, fields, extras and global text', () => {
  const parsed = parseSshConfig(SAMPLE);
  assert.equal(parsed.blocks.length, 2);
  assert.equal(parsed.stats.hosts, 2);
  assert.equal(parsed.stats.options, 5);

  const [dev, termix] = parsed.blocks;
  assert.deepEqual(dev.aliases, ['devserver']);
  assert.equal(dev.hostName, '192.168.30.35');
  assert.equal(dev.user, 'mrn');
  assert.equal(dev.port, '');
  assert.equal(dev.extra, '');

  assert.equal(termix.hostName, 'termix.majlis.lab');
  assert.equal(termix.extra, 'PreferredAuthentications keyboard-interactive,password');
  assert.equal(termix.optionCount, 3);
  assert.match(parsed.raw, /^# SSH configuration file/);
});

test('comments between blocks are not swallowed by the previous block', () => {
  const text = `Host a
    HostName 10.0.0.1

# b lives here
Host b
    HostName 10.0.0.2
`;
  const parsed = parseSshConfig(text);
  assert.equal(parsed.blocks[0].endLine, 2);
  assert.equal(parsed.blocks[1].startLine, 5);

  const updated = applyHostChange(text, {
    action: 'update',
    blockId: 'h0',
    host: { aliases: 'a', hostName: '10.0.0.9' },
  });
  assert.match(updated.text, /# b lives here\nHost b/);
  assert.match(updated.text, /Host a\n    HostName 10\.0\.0\.9/);
});

test('updates one block and preserves extra options and unrelated text', () => {
  const result = applyHostChange(SAMPLE, {
    action: 'update',
    blockId: 'h1',
    host: {
      aliases: 'Termix',
      hostName: 'termix.majlis.lab',
      user: 'root',
      port: '2222',
      identityFile: '~/.ssh/id_ed25519',
      extra: 'PreferredAuthentications keyboard-interactive,password',
    },
  });
  assert.match(result.text, /^# SSH configuration file/m);
  assert.match(result.text, /Host devserver\n    HostName 192\.168\.30\.35\n    User mrn/);
  assert.match(result.text, /Host Termix\n    HostName termix\.majlis\.lab\n    User root\n    Port 2222\n    IdentityFile ~\/\.ssh\/id_ed25519\n    PreferredAuthentications/);
});

test('deletes only the requested block and keeps surrounding comments', () => {
  const text = `# keep me
Host a
    HostName 10.0.0.1

# b note
Host b
    HostName 10.0.0.2
`;
  const result = applyHostChange(text, { action: 'delete', blockId: 'h1' });
  assert.match(result.text, /Host a/);
  assert.doesNotMatch(result.text, /Host b/);
  assert.match(result.text, /# b note/);
  assert.match(result.text, /# keep me/);
});

test('creates a new host before a wildcard block and its comments', () => {
  const text = `Host a
    HostName 10.0.0.1

# defaults for everything
Host *
    User root
`;
  const result = applyHostChange(text, {
    action: 'create',
    host: { aliases: 'nas', hostName: '192.168.1.20', user: 'admin' },
  });
  const position = result.text.indexOf('Host nas');
  assert.ok(position > 0);
  assert.ok(position < result.text.indexOf('# defaults for everything'));
  assert.ok(result.text.indexOf('# defaults for everything') < result.text.indexOf('Host *'));
  assert.match(result.text, /Host nas\n    HostName 192\.168\.1\.20\n    User admin/);
  assert.equal(result.insertReason, 'before-wildcard');
});

test('creates before a Match block without jumping to the top', () => {
  const text = `Include ~/.ssh/config.d/*
ServerAliveInterval 60

Host a
    HostName 10.0.0.1

Match host 10.*
    User root
`;
  const result = applyHostChange(text, {
    action: 'create',
    host: { aliases: 'newbox', hostName: '10.0.0.2' },
  });
  assert.equal(result.text.split('\n')[0], 'Include ~/.ssh/config.d/*');
  assert.ok(result.text.indexOf('Host newbox') > result.text.indexOf('Host a'));
  assert.ok(result.text.indexOf('Host newbox') < result.text.indexOf('Match host'));
  assert.equal(result.insertReason, 'before-match');
});

test('creates before Match when it appears before a wildcard block', () => {
  const text = `Host a
    HostName 10.0.0.1

Match host 10.*
    User root

Host *
    User fallback
`;
  const result = applyHostChange(text, {
    action: 'create',
    host: { aliases: 'newbox', hostName: '10.0.0.2' },
  });
  assert.ok(result.text.indexOf('Host newbox') > result.text.indexOf('Host a'));
  assert.ok(result.text.indexOf('Host newbox') < result.text.indexOf('Match host'));
  assert.equal(result.insertReason, 'before-match');
});

test('creates at the end of a config without wildcards and keeps the trailing newline', () => {
  const result = applyHostChange(SAMPLE, {
    action: 'create',
    host: { aliases: 'nas', hostName: '192.168.1.20' },
  });
  assert.ok(result.text.endsWith('\n'));
  assert.match(result.text, /Host Termix[\s\S]*\n\nHost nas\n    HostName 192\.168\.1\.20\n$/);
});

test('creates the first host in an empty or missing config', () => {
  const result = applyHostChange('', {
    action: 'create',
    host: { aliases: 'first', hostName: '10.0.0.1' },
  });
  assert.equal(result.text, 'Host first\n    HostName 10.0.0.1\n');
});

test('rejects duplicate aliases with details', () => {
  assert.throws(
    () => applyHostChange(SAMPLE, {
      action: 'create',
      host: { aliases: 'devserver', hostName: '10.0.0.3' },
    }),
    (error) => error.code === 'duplicate-alias' && error.details.alias === 'devserver',
  );
  assert.throws(
    () => applyHostChange(SAMPLE, {
      action: 'update',
      blockId: 'h0',
      host: { aliases: 'Termix', hostName: '10.0.0.3' },
    }),
    (error) => error.code === 'duplicate-alias',
  );
});

test('validates ports, fields and reserved extra directives', () => {
  assert.throws(() => normalizeHostInput({ aliases: 'a', port: '99999' }), /Port/);
  assert.throws(() => normalizeHostInput({ aliases: 'a', port: 'abc' }), /Port/);
  assert.throws(() => normalizeHostInput({ aliases: '' }), /alias/i);
  assert.throws(() => normalizeHostInput({ aliases: 'a', hostName: 'two words' }), /spaces/);
  assert.throws(
    () => normalizeHostInput({ aliases: 'a', extra: 'Host nested' }),
    (error) => error.code === 'reserved-directive',
  );
  assert.equal(normalizeHostInput({ aliases: 'a', extra: 'Include other.conf' }).extra, 'Include other.conf');
});

test('supports multiple aliases and duplicate IdentityFile lines', () => {
  const parsed = parseSshConfig(`Host a b
    HostName 10.0.0.1
    IdentityFile ~/.ssh/id_one
    IdentityFile ~/.ssh/id_two
`);
  assert.deepEqual(parsed.blocks[0].aliases, ['a', 'b']);
  assert.equal(parsed.blocks[0].identityFile, '~/.ssh/id_one');
  assert.match(parsed.blocks[0].extra, /IdentityFile ~\/\.ssh\/id_two/);
});

test('preserves CRLF line endings', () => {
  const text = 'Host a\r\n    HostName 10.0.0.1\r\n';
  const result = applyHostChange(text, {
    action: 'update',
    blockId: 'h0',
    host: { aliases: 'a', hostName: '10.0.0.2' },
  });
  assert.equal(result.text, 'Host a\r\n    HostName 10.0.0.2\r\n');
});

test('Match blocks and Include directives are reported read-only', () => {
  const parsed = parseSshConfig(`Include ~/.ssh/config.d/*
Host a
    HostName 10.0.0.1
Match host 10.0.0.*
    User root
`);
  assert.equal(parsed.stats.includes, 1);
  assert.equal(parsed.matches.length, 1);
  assert.equal(parsed.matches[0].condition, 'host 10.0.0.*');
  assert.ok(parsed.warnings.some((warning) => warning.code === 'includes'));
  assert.equal(parsed.globals.length, 0);
});

test('formatHostBlock produces the canonical block', () => {
  const lines = formatHostBlock({
    aliases: ['nas', 'storage'],
    hostName: '10.0.0.5',
    user: 'admin',
    port: '2222',
    identityFile: '~/.ssh/id_ed25519',
    extra: 'ProxyJump bastion\n\n# comment',
  });
  assert.deepEqual(lines, [
    'Host nas storage',
    '    HostName 10.0.0.5',
    '    User admin',
    '    Port 2222',
    '    IdentityFile ~/.ssh/id_ed25519',
    '    ProxyJump bastion',
    '',
    '    # comment',
  ]);
});
