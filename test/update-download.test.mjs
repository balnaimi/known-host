import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { downloadUpdateFile, parseChecksum, validateUpdateRequest } = require('../electron/update-download.cjs');

const VERSION = '1.9.0';
const NAME = `known-host-${VERSION}-x86_64.AppImage`;
const BASE = `https://github.com/balnaimi/known-host/releases/download/v${VERSION}`;

function validRequest() {
  return {
    version: VERSION,
    name: NAME,
    url: `${BASE}/${NAME}`,
    checksumUrl: `${BASE}/${NAME}.sha256`,
    size: 12345,
  };
}

test('validates update download requests strictly', () => {
  const valid = validateUpdateRequest(validRequest());
  assert.deepEqual(valid, { version: VERSION, name: NAME, url: `${BASE}/${NAME}`, checksumUrl: `${BASE}/${NAME}.sha256`, size: 12345 });

  for (const mutate of [
    (request) => { request.url = request.url.replace('https:', 'http:'); },
    (request) => { request.url = request.url.replace('github.com', 'example.com'); },
    (request) => { request.url = request.url.replace('v1.9.0', 'v1.8.0'); },
    (request) => { request.checksumUrl = request.url; },
    (request) => { request.name = 'other.AppImage'; },
    (request) => { request.version = '1.9'; },
    (request) => { request.size = 0; },
  ]) {
    const request = validRequest();
    mutate(request);
    assert.throws(() => validateUpdateRequest(request), /invalid-request/);
  }
});

test('parses the checksum file from GitHub Releases', () => {
  const hash = 'a'.repeat(64);
  assert.equal(parseChecksum(`${hash}  /home/runner/work/known-host/${NAME}\n`), hash);
  assert.equal(parseChecksum(`${hash.toUpperCase()} *${NAME}`), hash);
  assert.throws(() => parseChecksum('not-a-checksum'), /bad-checksum/);
});

async function startServer(t, body, checksum = null) {
  const expected = checksum ?? crypto.createHash('sha256').update(body).digest('hex');
  const server = http.createServer((request, response) => {
    if (request.url === `/${NAME}`) {
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': body.length });
      response.end(body);
    } else if (request.url === `/${NAME}.sha256`) {
      response.writeHead(200, { 'content-type': 'text/plain', 'content-length': Buffer.byteLength(`${expected}  ${NAME}\n`) });
      response.end(`${expected}  ${NAME}\n`);
    } else {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test('downloads and verifies an AppImage, then makes it executable', async (t) => {
  const body = crypto.randomBytes(256 * 1024);
  const base = await startServer(t, body);
  const downloadsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'known-host-download-'));
  t.after(() => fs.rm(downloadsDir, { recursive: true, force: true }));
  const phases = [];
  const result = await downloadUpdateFile({
    url: `${base}/${NAME}`,
    checksumUrl: `${base}/${NAME}.sha256`,
    fileName: NAME,
    version: VERSION,
    size: body.length,
    downloadsDir,
    onProgress: (state) => phases.push(state.phase),
  });
  assert.equal(result.ok, true);
  assert.equal(result.bytes, body.length);
  assert.equal(result.name, NAME);
  const saved = await fs.readFile(result.path);
  assert.deepEqual(saved, body);
  assert.equal(result.sha256, crypto.createHash('sha256').update(body).digest('hex'));
  assert.ok(phases.includes('downloading'));
  assert.ok(phases.includes('verifying'));
  assert.ok(phases.includes('done'));
  const stat = await fs.stat(result.path);
  assert.ok(stat.mode & 0o111, 'downloaded AppImage should be executable');
  assert.deepEqual((await fs.readdir(downloadsDir)).filter((name) => name.endsWith('.part')), []);

  const second = await downloadUpdateFile({
    url: `${base}/${NAME}`,
    checksumUrl: `${base}/${NAME}.sha256`,
    fileName: NAME,
    version: VERSION,
    size: body.length,
    downloadsDir,
  });
  assert.equal(second.ok, true);
  assert.notEqual(second.name, NAME);
  assert.match(second.name, /-2\.AppImage$/);
  assert.deepEqual(await fs.readFile(second.path), body);
});

test('rejects a checksum mismatch and removes the partial file', async (t) => {
  const body = Buffer.from('not-the-real-file');
  const base = await startServer(t, body, '0'.repeat(64));
  const downloadsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'known-host-download-'));
  t.after(() => fs.rm(downloadsDir, { recursive: true, force: true }));
  await assert.rejects(
    downloadUpdateFile({
      url: `${base}/${NAME}`,
      checksumUrl: `${base}/${NAME}.sha256`,
      fileName: NAME,
      version: VERSION,
      size: body.length,
      downloadsDir,
    }),
    (error) => error.code === 'checksum-mismatch',
  );
  assert.deepEqual(await fs.readdir(downloadsDir), []);
});

test('cancelling a download removes the partial file', async (t) => {
  const server = http.createServer((request, response) => {
    if (request.url === `/${NAME}.sha256`) {
      const hash = crypto.createHash('sha256').update('slow-body').digest('hex');
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.end(`${hash}  ${NAME}\n`);
      return;
    }
    if (request.url === `/${NAME}`) {
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': 100000 });
      const timer = setInterval(() => response.write(Buffer.alloc(4096, 42)), 30);
      response.on('close', () => clearInterval(timer));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const downloadsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'known-host-download-'));
  t.after(() => fs.rm(downloadsDir, { recursive: true, force: true }));
  const controller = new AbortController();
  const result = downloadUpdateFile({
    url: `http://127.0.0.1:${server.address().port}/${NAME}`,
    checksumUrl: `http://127.0.0.1:${server.address().port}/${NAME}.sha256`,
    fileName: NAME,
    version: VERSION,
    size: 100000,
    downloadsDir,
    signal: controller.signal,
    onProgress: (state) => {
      if (state.phase === 'downloading' && state.received > 0) controller.abort();
    },
  });
  await assert.rejects(result, (error) => error.code === 'cancelled');
  assert.deepEqual(await fs.readdir(downloadsDir), []);
});
