'use strict';

/**
 * Download an update AppImage from an allowlisted GitHub release.
 *
 * Only the low-level download function is exercised by tests with local URLs;
 * production requests must pass through validateUpdateRequest() first.
 */

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');

const VERSION_RE = /^\d+\.\d+\.\d+$/;
const FILE_RE = /^known-host-(\d+\.\d+\.\d+)-x86_64\.AppImage$/;
const RELEASE_PATH_RE = /^\/balnaimi\/known-host\/releases\/download\/(v?\d+\.\d+\.\d+)\/(known-host-\d+\.\d+\.\d+-x86_64\.AppImage(?:\.sha256)?)$/;
const MAX_ASSET_SIZE = 2 * 1024 * 1024 * 1024;

function downloadError(code, message) {
  const error = new Error(message || code);
  error.code = code;
  return error;
}

function parseReleaseAssetUrl(value) {
  let url;
  try {
    url = new URL(String(value));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password || url.search || url.hash) {
    return null;
  }
  const match = RELEASE_PATH_RE.exec(url.pathname);
  if (!match) return null;
  return { href: url.href, tag: match[1], name: match[2] };
}

function validateUpdateRequest(request) {
  if (!request || typeof request !== 'object') throw downloadError('invalid-request');
  const version = String(request.version ?? '').trim();
  const name = String(request.name ?? '').trim();
  if (!VERSION_RE.test(version)) throw downloadError('invalid-request');
  const fileMatch = FILE_RE.exec(name);
  if (!fileMatch || fileMatch[1] !== version) throw downloadError('invalid-request');
  const download = parseReleaseAssetUrl(request.url);
  const checksum = parseReleaseAssetUrl(request.checksumUrl);
  if (!download || !checksum) throw downloadError('invalid-request');
  if (download.name !== name || checksum.name !== `${name}.sha256`) throw downloadError('invalid-request');
  if (download.tag !== checksum.tag || download.tag.replace(/^v/, '') !== version) throw downloadError('invalid-request');
  const size = Number(request.size);
  if (!Number.isInteger(size) || size <= 0 || size > MAX_ASSET_SIZE) throw downloadError('invalid-request');
  return { version, name, url: download.href, checksumUrl: checksum.href, size };
}

function parseChecksum(text) {
  const first = String(text || '').split(/\r?\n/, 1)[0]?.trim() || '';
  const match = /^([A-Fa-f0-9]{64})(?:\s+\*?.+)?$/.exec(first);
  if (!match) throw downloadError('bad-checksum');
  return match[1].toLowerCase();
}

async function nextDestination(downloadsDir, fileName) {
  const stem = fileName.replace(/\.AppImage$/, '');
  for (let index = 1; index <= 999; index += 1) {
    const name = index === 1 ? fileName : `${stem}-${index}.AppImage`;
    const candidate = path.join(downloadsDir, name);
    try {
      await fs.access(candidate);
    } catch (error) {
      if (error.code === 'ENOENT') return candidate;
      throw error;
    }
  }
  throw downloadError('destination-exists');
}

async function downloadUpdateFile({
  url,
  checksumUrl,
  fileName,
  version,
  size,
  downloadsDir,
  fetchImpl = globalThis.fetch,
  onProgress = () => {},
  signal,
} = {}) {
  if (typeof fetchImpl !== 'function') throw downloadError('fetch-unavailable');
  if (typeof downloadsDir !== 'string' || !downloadsDir) throw downloadError('no-download-dir');
  try {
    await fs.mkdir(downloadsDir, { recursive: true });
  } catch (error) {
    throw downloadError('no-download-dir', error.message);
  }

  const report = (event) => {
    try {
      onProgress(event);
    } catch {
      /* Download progress is best effort. */
    }
  };
  const request = {
    headers: { 'user-agent': `known-host/${version || 'unknown'}` },
    redirect: 'follow',
    signal,
  };
  const partPath = path.join(downloadsDir, `.known-host-${process.pid}-${crypto.randomBytes(6).toString('hex')}.part`);
  let handle = null;
  let stream = null;
  let received = 0;

  try {
    report({ phase: 'starting', received: 0, total: Number(size) || 0 });
    if (signal?.aborted) throw downloadError('cancelled');
    const checksumResponse = await fetchImpl(checksumUrl, request);
    if (!checksumResponse.ok) throw downloadError('checksum-fetch-failed');
    const checksumText = await checksumResponse.text();
    if (checksumText.length > 4096) throw downloadError('bad-checksum');
    const expected = parseChecksum(checksumText);
    if (signal?.aborted) throw downloadError('cancelled');

    const response = await fetchImpl(url, request);
    if (!response.ok || !response.body) throw downloadError('download-failed');
    const headerTotal = Number(response.headers?.get?.('content-length'));
    const total = Number.isFinite(headerTotal) && headerTotal > 0 ? headerTotal : Number(size) || 0;

    handle = await fs.open(partPath, 'wx', 0o600);
    stream = Readable.fromWeb(response.body);
    const hash = crypto.createHash('sha256');
    let lastSent = 0;
    report({ phase: 'downloading', received: 0, total });

    for await (const chunk of stream) {
      if (signal?.aborted) throw downloadError('cancelled');
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      received += buffer.length;
      if (received > MAX_ASSET_SIZE) throw downloadError('download-too-large');
      hash.update(buffer);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesWritten } = await handle.write(buffer, offset, buffer.length - offset);
        if (!bytesWritten) throw downloadError('write-failed');
        offset += bytesWritten;
      }
      const now = Date.now();
      if (now - lastSent >= 150) {
        lastSent = now;
        report({ phase: 'downloading', received, total });
      }
    }

    if (signal?.aborted) throw downloadError('cancelled');
    await handle.close();
    handle = null;
    report({ phase: 'downloading', received, total });
    report({ phase: 'verifying', received, total });
    const digest = hash.digest('hex');
    if (digest !== expected) throw downloadError('checksum-mismatch');

    const destination = await nextDestination(downloadsDir, fileName);
    await fs.rename(partPath, destination);
    await fs.chmod(destination, 0o755).catch(() => {});
    report({ phase: 'done', received, total, sha256: digest });
    return {
      ok: true,
      path: destination,
      name: path.basename(destination),
      bytes: received,
      sha256: digest,
    };
  } catch (error) {
    if (handle) {
      try {
        await handle.close();
      } catch {
        /* already closed */
      }
    }
    if (stream && typeof stream.destroy === 'function') {
      try {
        stream.destroy();
      } catch {
        /* already ended */
      }
    }
    await fs.rm(partPath, { force: true }).catch(() => {});
    if (signal?.aborted || error.name === 'AbortError' || error.code === 'ABORT_ERR') {
      throw downloadError('cancelled');
    }
    if (error.code) throw error;
    throw downloadError('download-failed', error.message);
  }
}

module.exports = {
  downloadUpdateFile,
  parseChecksum,
  validateUpdateRequest,
};
