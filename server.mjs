#!/usr/bin/env node
/**
 * known-host — an internal, loopback-only UI server for ~/.ssh/known_hosts and ~/.ssh/config
 *
 *   node server.mjs                 # http://127.0.0.1:4599
 *   KH_PORT=8080 node server.mjs
 *   KH_FILE=/path/to/known_hosts KH_BACKUP_DIR=/tmp/kh node server.mjs
 *
 * The server always listens on loopback, serves static files and a small JSON
 * API for the desktop app, and has no mobile or LAN mode. Its only automatic
 * outbound request is the GitHub Releases check used to look for a newer
 * version of known-host. Network activity from ssh-keyscan, the TCP probe, and
 * (in the desktop app) Connect is triggered explicitly by the user. Nothing is
 * executed from the SSH config — it is parsed, validated and written back.
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import { watch } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  applyDeletes,
  buildGroups,
  hostMatchesHash,
  parseKnownHosts,
} from './lib/known-hosts.mjs';
import { decorateGroups, loadNameIndex } from './lib/names.mjs';
import { applyHostChange, parseSshConfig } from './lib/ssh-config.mjs';
import { FileStore } from './lib/store.mjs';
import { isScannableHost, keyscanAvailable, scanHosts } from './lib/scan.mjs';
import { checkForUpdate } from './lib/updates.mjs';
import { inspectSshHealth } from './lib/health.mjs';
import { inspectSshKeys } from './lib/keys.mjs';
import { checkTcp, runSshEffective } from './lib/ssh-tools.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const VERSION = '1.11.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

export function defaultConfig(env = process.env) {
  const home = env.KH_HOME || os.homedir();
  const port = Number(env.KH_PORT || 4599);
  const maxBackups = Number(env.KH_MAX_BACKUPS || 40);
  return {
    host: '127.0.0.1',
    port: Number.isInteger(port) && port >= 0 ? port : 4599,
    file: env.KH_FILE || path.join(home, '.ssh', 'known_hosts'),
    configFile: env.KH_CONFIG_FILE || path.join(home, '.ssh', 'config'),
    backupDir: env.KH_BACKUP_DIR || path.join(home, '.ssh', 'known_hosts-backups'),
    maxBackups: Number.isFinite(maxBackups) && maxBackups > 0 ? Math.floor(maxBackups) : 40,
    home,
    publicDir: path.join(ROOT, 'public'),
    appImage: env.KH_APPIMAGE === '1',
    allowShutdown: env.KH_APPIMAGE === '1' || env.KH_ALLOW_SHUTDOWN === '1',
  };
}

/* ------------------------------------------------------------------ helpers */

function isLoopbackName(name) {
  const value = String(name || '').toLowerCase();
  return value === 'localhost' || value === '::1' || value === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(value);
}

function hostHeaderAllowed(cfg, req) {
  const bind = cfg.host;
  if (!(bind === '127.0.0.1' || bind === '::1' || bind === 'localhost')) return true;
  const header = String(req.headers.host || '');
  try {
    return isLoopbackName(new URL(`http://${header}`).hostname);
  } catch {
    return false;
  }
}

function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return parsed.host === req.headers.host;
  } catch {
    return false;
  }
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(body);
}

function sendError(res, error) {
  const status = error.status || 500;
  if (status >= 500) console.error('[known-host]', error);
  const payload = {
    ok: false,
    error: error.code || 'server-error',
    message: error.message || 'Unexpected error',
  };
  if (error.details) payload.details = error.details;
  sendJson(res, status, payload);
}

function staleError(label) {
  const error = new Error(`${label} changed on disk. Reload and try again.`);
  error.code = 'stale-file';
  error.status = 409;
  return error;
}

async function readJsonBody(req, limit = 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error('Request body is too large.');
      error.code = 'body-too-large';
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    const error = new Error('Invalid JSON body.');
    error.code = 'bad-json';
    error.status = 400;
    throw error;
  }
}

function safeEqualString(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.length === b.length && a === b;
}

/* -------------------------------------------------------------------- state */

async function buildState(cfg, store) {
  const current = await store.readOptional();
  const text = current ? current.text : '';
  const parsed = parseKnownHosts(text);
  const { groups, stats } = buildGroups(parsed);

  let index;
  try {
    index = await loadNameIndex({ home: cfg.home });
  } catch (error) {
    console.error('[known-host] could not read ssh config:', error.message);
    index = { lookup: () => ({ aliases: [], names: [], target: '', user: '', port: '' }) };
  }
  decorateGroups(groups, index);

  const writable = current ? await store.writable() : false;
  const backupsCount = await store.countBackups().catch(() => 0);
  const warnings = [];
  if (!current) warnings.push({ code: 'missing-file' });
  else if (!writable) warnings.push({ code: 'read-only' });

  return {
    file: {
      kind: 'known_hosts',
      path: cfg.file,
      dir: path.dirname(cfg.file),
      exists: Boolean(current),
      size: current ? current.stat.size : 0,
      mtimeMs: current ? current.stat.mtimeMs : 0,
      sha256: current ? current.sha : null,
      mode: current ? (current.stat.mode & 0o777).toString(8) : null,
      eol: parsed.eol === '\r\n' ? 'crlf' : 'lf',
      writable,
    },
    stats: {
      ...stats,
      size: current ? current.stat.size : 0,
      mtimeMs: current ? current.stat.mtimeMs : 0,
    },
    groups,
    meta: {
      version: VERSION,
      backupDir: cfg.backupDir,
      backupsCount,
      maxBackups: cfg.maxBackups,
      scanAvailable: keyscanAvailable(),
      hashSupport: true,
      canQuit: Boolean(cfg.allowShutdown),
    },
    warnings,
  };
}

async function buildConfigState(cfg, store) {
  const current = await store.readOptional();
  const text = current ? current.text : '';
  const parsed = parseSshConfig(text);
  const writable = current ? await store.writable() : false;
  const backupsCount = await store.countBackups().catch(() => 0);

  const warnings = [];
  if (!current) warnings.push({ code: 'missing-file' });
  else if (!writable) warnings.push({ code: 'read-only' });
  if (parsed.includes.length) warnings.push({ code: 'includes', count: parsed.includes.length });
  if (parsed.matches.length) warnings.push({ code: 'match-blocks', count: parsed.matches.length });

  return {
    file: {
      kind: 'config',
      path: cfg.configFile,
      dir: path.dirname(cfg.configFile),
      exists: Boolean(current),
      size: current ? current.stat.size : 0,
      mtimeMs: current ? current.stat.mtimeMs : 0,
      sha256: current ? current.sha : null,
      mode: current ? (current.stat.mode & 0o777).toString(8) : null,
      eol: parsed.eol === '\r\n' ? 'crlf' : 'lf',
      writable,
    },
    stats: parsed.stats,
    blocks: parsed.blocks,
    matches: parsed.matches,
    globals: parsed.globals,
    includes: parsed.includes,
    warnings,
    raw: parsed.raw,
    meta: {
      version: VERSION,
      backupDir: cfg.backupDir,
      backupsCount,
      maxBackups: cfg.maxBackups,
      canQuit: Boolean(cfg.allowShutdown),
    },
  };
}

function storedFingerprints(parsed) {
  const map = new Map();
  for (const line of parsed.lines) {
    if (line.kind !== 'entry' || line.marker) continue;
    for (const host of line.hosts) {
      if (host.hashed) continue;
      let set = map.get(host.text);
      if (!set) {
        set = new Set();
        map.set(host.text, set);
      }
      if (line.fingerprint) set.add(line.fingerprint);
    }
  }
  return map;
}

/* ------------------------------------------------------------------ handlers */

async function handleDelete(req, res, cfg, store, lock) {
  const body = await readJsonBody(req);
  return lock(async () => {
    const current = await store.readRequired();
    if (body.expectedSha256 && !safeEqualString(String(body.expectedSha256), current.sha)) {
      throw staleError('known_hosts');
    }

    const parsed = parseKnownHosts(current.text);
    const result = applyDeletes(parsed, body.targets);

    const names = new Set();
    for (const target of body.targets) {
      if (typeof target.host === 'string' && target.host) {
        names.add(target.host);
        continue;
      }
      const line = parsed.lines.find((entry) => entry.no === Number(target.line));
      if (line && line.hosts) for (const host of line.hosts) names.add(host.hashed ? '(hashed)' : host.text);
    }

    const backup = await store.write(current, result.text, {
      reason: 'delete',
      removedLines: result.removedLines,
      removedHosts: result.removedHosts,
      names: [...names],
    });
    const state = await buildState(cfg, store);
    return { ok: true, removed: { lines: result.removedLines, hosts: result.removedHosts }, backup, state };
  });
}

async function handleRestore(req, cfg, stores, lock) {
  const body = await readJsonBody(req);
  const inferred = String(body.name || '').startsWith('config.') ? 'config' : 'known_hosts';
  const target = body.target === 'config' ? 'config' : body.target === 'known_hosts' ? 'known_hosts' : inferred;
  const store = target === 'config' ? stores.config : stores.hosts;

  return lock(async () => {
    const current = await store.readOptional();
    const currentSha = current ? current.sha : null;
    if (Object.prototype.hasOwnProperty.call(body, 'expectedSha256') && body.expectedSha256 !== currentSha) {
      throw staleError(target === 'config' ? 'config' : 'known_hosts');
    }
    const text = await store.readBackup(body.name);
    if (!text.trim() && (target === 'known_hosts')) {
      const error = new Error('That backup is empty.');
      error.code = 'empty-backup';
      error.status = 400;
      throw error;
    }
    const backup = await store.write(current, text, { reason: 'restore', restoredFrom: body.name });
    const state = target === 'config' ? await buildConfigState(cfg, store) : await buildState(cfg, store);
    return { ok: true, target, backup, state };
  });
}

async function handleConfigSave(req, cfg, store, lock) {
  const body = await readJsonBody(req);
  return lock(async () => {
    const current = await store.readOptional();
    const currentSha = current ? current.sha : null;
    if (Object.prototype.hasOwnProperty.call(body, 'expectedSha256') && body.expectedSha256 !== currentSha) {
      throw staleError('config');
    }
    if (!current && body.action !== 'create') {
      const error = new Error('SSH config does not exist yet.');
      error.code = 'missing-file';
      error.status = 404;
      throw error;
    }
    if (current && !(await store.writable())) {
      const error = new Error('SSH config is not writable.');
      error.code = 'read-only';
      error.status = 403;
      throw error;
    }

    const text = current ? current.text : '';
    const result = applyHostChange(text, {
      action: body.action,
      blockId: body.blockId,
      host: body.host,
    });
    const reason = body.action === 'delete' ? 'config-delete' : body.action === 'update' ? 'config-edit' : 'config-create';
    const backup = await store.write(current, result.text, {
      reason,
      names: Array.isArray(result.aliases) ? result.aliases : [],
    });
    const state = await buildConfigState(cfg, store);
    return {
      ok: true,
      action: body.action,
      insertReason: result.insertReason || null,
      blockId: result.blockId || null,
      backup,
      state,
    };
  });
}

async function handleReveal(req, cfg, store) {
  const body = await readJsonBody(req);
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 512) {
    const error = new Error('A hostname is required.');
    error.code = 'bad-name';
    error.status = 400;
    throw error;
  }
  const current = await store.readOptional();
  const parsed = parseKnownHosts(current ? current.text : '');
  const candidates = [...new Set([name, name.toLowerCase()])];
  const matches = [];
  for (const line of parsed.lines) {
    if (line.kind !== 'entry') continue;
    for (const host of line.hosts) {
      if (!host.hashed) continue;
      if (candidates.some((candidate) => hostMatchesHash(candidate, host.text))) {
        matches.push({
          line: line.no,
          hashShort: host.hash.slice(0, 10),
          type: line.keyType,
          fp: line.fingerprint,
        });
      }
    }
  }
  return { ok: true, name, matches };
}

async function handleScan(req, cfg, store) {
  if (!keyscanAvailable()) {
    const error = new Error('ssh-keyscan is not available on this machine.');
    error.code = 'no-keyscan';
    error.status = 501;
    throw error;
  }
  const body = await readJsonBody(req);
  const requested = Array.isArray(body.hosts) ? body.hosts : [];
  const hosts = [...new Set(requested.filter(isScannableHost))].slice(0, 25);
  if (!hosts.length) {
    const error = new Error('No valid hosts to scan.');
    error.code = 'no-hosts';
    error.status = 400;
    throw error;
  }

  const current = await store.readOptional();
  const parsed = parseKnownHosts(current ? current.text : '');
  const stored = storedFingerprints(parsed);

  const results = await scanHosts(hosts, { concurrency: 6, timeoutMs: 4000 });
  return {
    ok: true,
    results: results.map((result) => {
      const storedList = [...(stored.get(result.host) || [])];
      const liveFps = new Set(result.live.map((key) => key.fp));
      const matched = storedList.filter((fp) => liveFps.has(fp));
      let status = 'unreachable';
      if (result.live.length > 0) status = matched.length > 0 ? 'match' : 'changed';
      return {
        host: result.host,
        status,
        live: result.live,
        stored: storedList,
        matched,
        error: result.error,
        timedOut: result.timedOut,
        ms: result.ms,
      };
    }),
  };
}

async function handleReplaceKey(req, cfg, store, lock) {
  const body = await readJsonBody(req);
  return lock(async () => {
    const host = typeof body.host === 'string' ? body.host.trim() : '';
    if (!host || !isScannableHost(host)) {
      const error = new Error('A valid host is required.');
      error.code = 'bad-host';
      error.status = 400;
      throw error;
    }
    if (typeof body.expectedSha256 !== 'string' || !body.expectedSha256) {
      const error = new Error('The current file checksum is required.');
      error.code = 'missing-checksum';
      error.status = 400;
      throw error;
    }
    const inputKeys = Array.isArray(body.keys) ? body.keys : [];
    if (!inputKeys.length || inputKeys.length > 16) {
      const error = new Error('One to sixteen replacement keys are required.');
      error.code = 'bad-keys';
      error.status = 400;
      throw error;
    }
    const keys = [];
    const seen = new Set();
    for (const item of inputKeys) {
      const type = typeof item?.type === 'string' ? item.type.trim() : '';
      const keyBase64 = typeof item?.keyBase64 === 'string' ? item.keyBase64.trim() : '';
      if (!/^(?:ssh|ecdsa|sk)-[A-Za-z0-9.+@-]+$/.test(type) || !/^[A-Za-z0-9+/]+={0,2}$/.test(keyBase64)) {
        const error = new Error('Invalid replacement key.');
        error.code = 'bad-keys';
        error.status = 400;
        throw error;
      }
      const id = `${type}\u0000${keyBase64}`;
      if (seen.has(id)) continue;
      seen.add(id);
      keys.push({ type, keyBase64 });
    }

    const current = await store.readRequired();
    if (!safeEqualString(body.expectedSha256, current.sha)) throw staleError('known_hosts');
    const parsed = parseKnownHosts(current.text);
    const targets = [];
    for (const line of parsed.lines) {
      if (line.kind === 'entry' && line.hosts.some((entry) => !entry.hashed && entry.text === host)) {
        targets.push({ line: line.no, host });
      }
    }
    if (!targets.length) {
      const error = new Error(`No stored entries were found for ${host}.`);
      error.code = 'host-not-found';
      error.status = 404;
      throw error;
    }

    const result = applyDeletes(parsed, targets);
    const eol = parsed.eol;
    let nextText = result.text;
    if (nextText && !nextText.endsWith(eol)) nextText += eol;
    nextText += keys.map((key) => `${host} ${key.type} ${key.keyBase64}`).join(eol) + eol;

    const backup = await store.write(current, nextText, {
      reason: 'replace-key',
      names: [host],
      keyTypes: keys.map((key) => key.type),
      removedLines: result.removedLines,
    });
    const state = await buildState(cfg, store);
    return {
      ok: true,
      host,
      replaced: { lines: result.removedLines, keys: keys.length },
      backup,
      state,
    };
  });
}

async function handleEffective(req, cfg) {
  const body = await readJsonBody(req);
  return {
    ok: true,
    ...(runSshEffective({ alias: body.alias, configFile: cfg.configFile })),
  };
}

async function handleTcpCheck(req) {
  const body = await readJsonBody(req);
  return {
    ok: true,
    ...(await checkTcp({ host: body.host, port: body.port })),
  };
}

async function serveStatic(req, res, pathname, cfg) {
  const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.resolve(cfg.publicDir, relative);
  if (file !== cfg.publicDir && !file.startsWith(cfg.publicDir + path.sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  let body;
  try {
    body = await fs.readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('Not found');
      return;
    }
    throw error;
  }
  const ext = path.extname(file);
  res.writeHead(200, {
    'content-type': MIME[ext] || 'application/octet-stream',
    'content-length': body.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'",
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

/* ------------------------------------------------------------------- server */

export async function startServer(options = {}) {
  const cfg = { ...defaultConfig(), ...options };
  // known-host is a desktop-only app; its internal server must never bind to a network interface.
  cfg.host = '127.0.0.1';
  const updateChecker = typeof options.updateCheck === 'function' ? options.updateCheck : checkForUpdate;
  if (options.home) {
    if (!options.file) cfg.file = path.join(cfg.home, '.ssh', 'known_hosts');
    if (!options.configFile) cfg.configFile = path.join(cfg.home, '.ssh', 'config');
    if (!options.backupDir) cfg.backupDir = path.join(cfg.home, '.ssh', 'known_hosts-backups');
  }

  const hostsStore = new FileStore({
    file: cfg.file,
    backupDir: cfg.backupDir,
    prefix: 'known_hosts',
    maxBackups: cfg.maxBackups,
  });
  const configStore = new FileStore({
    file: cfg.configFile,
    backupDir: cfg.backupDir,
    prefix: 'config',
    maxBackups: cfg.maxBackups,
  });
  const store = hostsStore;
  const stores = { hosts: hostsStore, config: configStore };

  let writeChain = Promise.resolve();
  const lock = (task) => {
    const run = writeChain.then(task, task);
    writeChain = run.then(() => {}, () => {});
    return run;
  };

  const sseClients = new Map();
  const broadcastFiles = (targets) => {
    const unique = [...new Set(targets)];
    if (!unique.length) return;
    const payload = `event: files\ndata: ${JSON.stringify({ targets: unique })}\n\n`;
    for (const res of sseClients.keys()) {
      if (res.writableEnded) continue;
      try {
        res.write(payload);
      } catch {
        /* The connection cleanup handler removes dead clients. */
      }
    }
  };

  const watchers = [];
  const watcherTargets = new Map();
  const addWatchTarget = (file, target) => {
    const dir = path.dirname(file);
    const base = path.basename(file);
    let names = watcherTargets.get(dir);
    if (!names) {
      names = new Map();
      watcherTargets.set(dir, names);
    }
    let targets = names.get(base);
    if (!targets) {
      targets = new Set();
      names.set(base, targets);
    }
    targets.add(target);
  };
  addWatchTarget(cfg.file, 'known_hosts');
  addWatchTarget(cfg.configFile, 'config');
  const pendingWatch = new Map();
  const scheduleWatch = (target) => {
    clearTimeout(pendingWatch.get(target));
    const timer = setTimeout(() => {
      pendingWatch.delete(target);
      broadcastFiles([target]);
    }, 120);
    timer.unref?.();
    pendingWatch.set(target, timer);
  };
  for (const [dir, names] of watcherTargets) {
    try {
      const watcher = watch(dir, { persistent: false }, (_event, filename) => {
        if (!filename) {
          for (const targets of names.values()) {
            for (const target of targets) scheduleWatch(target);
          }
          return;
        }
        const targets = names.get(String(filename));
        if (!targets) return;
        for (const target of targets) scheduleWatch(target);
      });
      watcher.on('error', () => {});
      watchers.push(watcher);
    } catch {
      /* The browser fallback still detects changes if watching is unavailable. */
    }
  }
  const closeSse = () => {
    for (const [res, heartbeat] of [...sseClients]) {
      clearInterval(heartbeat);
      try {
        res.end();
      } catch {
        /* already closed */
      }
    }
    sseClients.clear();
  };
  const closeWatchers = () => {
    for (const timer of pendingWatch.values()) clearTimeout(timer);
    pendingWatch.clear();
    for (const watcher of watchers) {
      try {
        watcher.close();
      } catch {
        /* already closed */
      }
    }
    watchers.length = 0;
  };

  const server = http.createServer(async (req, res) => {
    try {
      if (!hostHeaderAllowed(cfg, req)) {
        sendJson(res, 403, { ok: false, error: 'bad-host', message: 'Unexpected Host header.' });
        return;
      }
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      const { pathname } = url;

      if (req.method === 'GET' && pathname === '/api/ping') {
        sendJson(res, 200, {
          ok: true,
          app: 'known-host',
          version: VERSION,
          canQuit: Boolean(cfg.allowShutdown),
        });
        return;
      }
      if (req.method === 'GET' && pathname === '/api/update-check') {
        try {
          sendJson(res, 200, { ok: true, ...(await updateChecker({ currentVersion: VERSION })) });
        } catch {
          sendJson(res, 502, { ok: false, error: 'update-check-failed', message: 'Could not check for updates.' });
        }
        return;
      }
      if (req.method === 'GET' && pathname === '/api/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
          'x-content-type-options': 'nosniff',
        });
        res.write(': connected\n\n');
        const heartbeat = setInterval(() => {
          if (!res.writableEnded) res.write(': ping\n\n');
        }, 15000);
        heartbeat.unref?.();
        sseClients.set(res, heartbeat);
        const cleanup = () => {
          clearInterval(heartbeat);
          sseClients.delete(res);
        };
        req.on('close', cleanup);
        res.on('error', cleanup);
        return;
      }
      if (req.method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          ...(await inspectSshHealth({
            home: cfg.home,
            knownHostsPath: cfg.file,
            configPath: cfg.configFile,
          })),
        });
        return;
      }
      if (req.method === 'GET' && pathname === '/api/keys') {
        sendJson(res, 200, {
          ok: true,
          ...(await inspectSshKeys({
            home: cfg.home,
            configPath: cfg.configFile,
          })),
        });
        return;
      }
      if (req.method === 'GET' && pathname === '/api/state') {
        sendJson(res, 200, { ok: true, ...(await buildState(cfg, store)) });
        return;
      }
      if (req.method === 'GET' && pathname === '/api/config') {
        sendJson(res, 200, { ok: true, ...(await buildConfigState(cfg, configStore)) });
        return;
      }
      if (req.method === 'GET' && pathname === '/api/file') {
        const target = url.searchParams.get('target') === 'config' ? 'config' : 'known_hosts';
        const active = target === 'config' ? configStore : store;
        const current = await active.readOptional();
        sendJson(res, 200, {
          ok: true,
          target,
          exists: Boolean(current),
          sha256: current ? current.sha : null,
          size: current ? current.stat.size : 0,
          mtimeMs: current ? current.stat.mtimeMs : 0,
        });
        return;
      }
      if (req.method === 'GET' && pathname === '/api/backups') {
        const target = url.searchParams.get('target') === 'config' ? 'config' : 'known_hosts';
        const active = target === 'config' ? configStore : store;
        sendJson(res, 200, { ok: true, target, backups: await active.listBackups(), dir: cfg.backupDir });
        return;
      }

      if (req.method === 'POST') {
        if (!originAllowed(req)) {
          sendJson(res, 403, { ok: false, error: 'bad-origin', message: 'Cross-origin request rejected.' });
          return;
        }
        if (pathname === '/api/shutdown') {
          if (!cfg.allowShutdown) {
            sendJson(res, 403, { ok: false, error: 'shutdown-disabled', message: 'Shutdown is disabled.' });
            return;
          }
          sendJson(res, 200, { ok: true });
          setTimeout(() => {
            server.close();
            server.closeAllConnections?.();
            process.exit(0);
          }, 120);
          return;
        }
        if (pathname === '/api/delete') {
          sendJson(res, 200, await handleDelete(req, res, cfg, store, lock));
          return;
        }
        if (pathname === '/api/restore') {
          sendJson(res, 200, await handleRestore(req, cfg, stores, lock));
          return;
        }
        if (pathname === '/api/config/host') {
          sendJson(res, 200, await handleConfigSave(req, cfg, configStore, lock));
          return;
        }
        if (pathname === '/api/reveal') {
          sendJson(res, 200, await handleReveal(req, cfg, store));
          return;
        }
        if (pathname === '/api/scan') {
          sendJson(res, 200, await handleScan(req, cfg, store));
          return;
        }
        if (pathname === '/api/replace-key') {
          sendJson(res, 200, await handleReplaceKey(req, cfg, store, lock));
          return;
        }
        if (pathname === '/api/ssh/effective') {
          sendJson(res, 200, await handleEffective(req, cfg));
          return;
        }
        if (pathname === '/api/ssh/tcp-check') {
          sendJson(res, 200, await handleTcpCheck(req));
          return;
        }
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        await serveStatic(req, res, pathname, cfg);
        return;
      }

      res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' }).end('{"ok":false,"error":"method-not-allowed"}');
    } catch (error) {
      if (!res.headersSent) sendError(res, error);
      else res.destroy();
    }
  });

  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(cfg.port, cfg.host, () => {
      server.off('error', onError);
      resolve();
    });
  });

  const address = server.address();
  const url = `http://127.0.0.1:${address.port}`;

  return {
    server,
    cfg,
    store,
    configStore,
    url,
    close: () => new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      closeSse();
      closeWatchers();
      server.close(finish);
      server.closeIdleConnections?.();
      setTimeout(() => {
        server.closeAllConnections?.();
        finish();
      }, 800).unref?.();
    }),
  };
}

/* ---------------------------------------------------------------------- CLI */

async function main() {
  const cfg = defaultConfig();
  let app;
  try {
    app = await startServer(cfg);
  } catch (error) {
    if (error.code === 'EADDRINUSE') {
      console.error(`\n  ✖ Port ${cfg.port} is already in use. Try: KH_PORT=${cfg.port + 1} node server.mjs\n`);
    } else {
      console.error('\n  ✖ Could not start known-host:', error.message, '\n');
    }
    process.exitCode = 1;
    return;
  }

  let summary = 'no known_hosts file yet';
  try {
    const current = await app.store.readOptional();
    if (current) {
      const { stats } = buildGroups(parseKnownHosts(current.text));
      summary = `${stats.servers} hosts · ${stats.keys} keys · ${stats.sharedKeys} shared fingerprints`;
    }
  } catch {
    /* keep the basic banner */
  }

  const writable = await app.store.writable().catch(() => false);

  console.log('');
  console.log('  known-host');
  console.log(`  ➜  ${app.url}`);
  console.log(`  known    ${cfg.file}`);
  console.log(`  config   ${cfg.configFile}`);
  console.log(`  backups  ${cfg.backupDir}  (keep ${cfg.maxBackups})`);
  console.log(`  content  ${summary}`);
  try {
    const configCurrent = await app.configStore.readOptional();
    if (configCurrent) {
      const parsedConfig = parseSshConfig(configCurrent.text);
      console.log(`  hosts    ${parsedConfig.stats.hosts} Host block(s) in SSH config`);
    }
  } catch {
    /* optional banner detail */
  }
  console.log(`  access   ${writable ? 'read/write' : 'read-only (check file permissions)'}`);
  console.log('');
  console.log('  Ctrl+C to stop.');
  console.log('');

  const shutdown = async () => {
    console.log('\n  stopping…');
    await app.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
