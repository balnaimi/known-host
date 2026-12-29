'use strict';

/**
 * Build and launch explicit, user-triggered SSH key commands in the user's
 * terminal. Commands are argv arrays; no user-supplied shell text is used.
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const { findExecutable, launchProgram } = require('./terminal.cjs');

const KEY_TYPES = new Map([
  ['ed25519', { bits: [], defaultBits: null }],
  ['rsa', { bits: [3072, 4096], defaultBits: 3072 }],
  ['ecdsa', { bits: [256, 384, 521], defaultBits: 256 }],
]);

function fail(code) {
  return { ok: false, error: code };
}

function validPath(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= 4096
    && path.isAbsolute(value)
    && !/[\0\r\n]/.test(value);
}

function validTarget(value) {
  const text = String(value ?? '').trim();
  return Boolean(text)
    && text.length <= 255
    && !text.startsWith('-')
    && !/[\s\0-\x1f]/.test(text);
}

function validComment(value) {
  const text = String(value ?? '');
  return text.length <= 255 && !/[\0\r\n]/.test(text);
}

async function statFile(file) {
  try {
    return await fs.stat(file);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}

async function planKeyAction(request, { env = process.env, find = findExecutable } = {}) {
  if (!request || typeof request !== 'object') return fail('bad-key-action');
  const action = String(request.action || '');
  const pathValue = env.PATH || '';

  if (action === 'install-key') {
    const publicPath = String(request.publicPath ?? '');
    const target = String(request.target ?? '').trim();
    const configFile = String(request.configFile ?? '').trim();
    if (!validPath(publicPath) || !publicPath.endsWith('.pub') || !validTarget(target)) return fail('bad-install-request');
    const publicStat = await statFile(publicPath);
    if (!publicStat || !publicStat.isFile()) return fail('public-key-missing');
    if (configFile) {
      if (!validPath(configFile)) return fail('bad-install-request');
      const configStat = await statFile(configFile);
      if (!configStat || !configStat.isFile()) return fail('config-missing');
    }
    const sshCopyId = find('ssh-copy-id', pathValue);
    if (!sshCopyId) return fail('ssh-copy-id-missing');
    const argv = [sshCopyId, '-i', publicPath];
    if (configFile) argv.push('-F', configFile);
    argv.push(target);
    return { ok: true, action, argv };
  }

  if (action === 'create-public-key') {
    const privatePath = String(request.privatePath ?? '');
    const publicPath = String(request.publicPath ?? '');
    if (!validPath(privatePath) || !validPath(publicPath)) return fail('bad-public-key-request');
    if (privatePath.endsWith('.pub') || publicPath !== `${privatePath}.pub`) return fail('bad-public-key-request');
    const privateStat = await statFile(privatePath);
    if (!privateStat || !privateStat.isFile()) return fail('private-key-missing');
    if (await statFile(publicPath)) return fail('public-key-exists');
    const sshKeygen = find('ssh-keygen', pathValue);
    const shell = find('sh', pathValue);
    if (!sshKeygen) return fail('ssh-keygen-missing');
    if (!shell) return fail('shell-missing');
    return {
      ok: true,
      action,
      argv: [shell, '-c', 'ssh-keygen -y -f "$1" > "$2"', 'known-host-key', privatePath, publicPath],
    };
  }

  if (action === 'generate-key') {
    const type = String(request.type ?? '').trim();
    const spec = KEY_TYPES.get(type);
    if (!spec) return fail('bad-key-type');
    const requestedBits = request.bits === null || request.bits === undefined || request.bits === ''
      ? spec.defaultBits
      : Number(request.bits);
    if (spec.bits.length && !spec.bits.includes(requestedBits)) return fail('bad-key-bits');
    if (!spec.bits.length && request.bits !== null && request.bits !== undefined && request.bits !== '') {
      return fail('bad-key-bits');
    }
    const comment = String(request.comment ?? '');
    const filePath = String(request.filePath ?? '');
    if (!validComment(comment) || !validPath(filePath) || filePath.endsWith('.pub')) return fail('bad-generate-request');
    const parentStat = await statFile(path.dirname(filePath));
    if (!parentStat || !parentStat.isDirectory()) return fail('key-directory-missing');
    if (await statFile(filePath) || await statFile(`${filePath}.pub`)) return fail('key-exists');
    const sshKeygen = find('ssh-keygen', pathValue);
    if (!sshKeygen) return fail('ssh-keygen-missing');
    const argv = [sshKeygen, '-t', type];
    if (spec.bits.length) argv.push('-b', String(requestedBits));
    if (comment) argv.push('-C', comment);
    argv.push('-f', filePath);
    return { ok: true, action, argv };
  }

  if (action === 'add-to-agent') {
    const privatePath = String(request.privatePath ?? '');
    if (!validPath(privatePath) || privatePath.endsWith('.pub')) return fail('bad-agent-request');
    const privateStat = await statFile(privatePath);
    if (!privateStat || !privateStat.isFile()) return fail('private-key-missing');
    const sshAdd = find('ssh-add', pathValue);
    if (!sshAdd) return fail('ssh-add-missing');
    return { ok: true, action, argv: [sshAdd, privatePath] };
  }

  return fail('bad-key-action');
}

async function runKeyAction(request, {
  env = process.env,
  find = findExecutable,
  launch = launchProgram,
} = {}) {
  let plan;
  try {
    plan = await planKeyAction(request, { env, find });
  } catch {
    return fail('key-action-failed');
  }
  if (!plan.ok) return plan;
  try {
    const result = launch(plan.argv, env);
    if (!result || !result.ok) {
      return fail(result && result.error === 'no-terminal' ? 'no-terminal' : 'launch-failed');
    }
    return { ok: true, action: plan.action, terminal: result.terminal };
  } catch {
    return fail('launch-failed');
  }
}

module.exports = {
  KEY_TYPES,
  planKeyAction,
  runKeyAction,
};
