import test from 'node:test';
import assert from 'node:assert/strict';

import {
  allowedReleaseUrl,
  checkForUpdate,
  isNewerVersion,
  normalizeRelease,
  parseVersion,
} from '../lib/updates.mjs';

test('release versions compare numerically', () => {
  assert.deepEqual(parseVersion('v1.5.0'), { major: 1, minor: 5, patch: 0 });
  assert.equal(parseVersion('1.2'), null);
  assert.equal(isNewerVersion('v1.5.1', '1.5.0'), true);
  assert.equal(isNewerVersion('v1.5.0', '1.5.0'), false);
  assert.equal(isNewerVersion('v1.4.9', '1.5.0'), false);
  assert.equal(isNewerVersion('v2.0.0', '1.99.99'), true);
  assert.equal(isNewerVersion('not-a-version', '1.5.0'), false);
});

test('release URLs are restricted to this repository on GitHub', () => {
  assert.equal(allowedReleaseUrl('https://github.com/balnaimi/known-host/releases/tag/v1.5.1'), 'https://github.com/balnaimi/known-host/releases/tag/v1.5.1');
  assert.equal(allowedReleaseUrl('https://github.com/balnaimi/known-host/releases'), 'https://github.com/balnaimi/known-host/releases');
  assert.equal(allowedReleaseUrl('http://github.com/balnaimi/known-host/releases/tag/v1.5.1'), null);
  assert.equal(allowedReleaseUrl('https://github.com/other/repo/releases/tag/v1.5.1'), null);
  assert.equal(allowedReleaseUrl('https://github.com/balnaimi/known-host/releases-malicious'), null);
  assert.equal(allowedReleaseUrl('javascript:alert(1)'), null);
});

test('release info reports an available update', () => {
  const info = normalizeRelease({
    tag_name: 'v1.5.1',
    html_url: 'https://github.com/balnaimi/known-host/releases/tag/v1.5.1',
    name: 'v1.5.1',
    published_at: '2026-12-17T00:00:00Z',
  }, '1.5.0');
  assert.deepEqual(info, {
    currentVersion: '1.5.0',
    latestVersion: '1.5.1',
    updateAvailable: true,
    releaseUrl: 'https://github.com/balnaimi/known-host/releases/tag/v1.5.1',
    releaseName: 'v1.5.1',
    publishedAt: '2026-12-17T00:00:00Z',
  });
});

test('release info falls back to the releases page for an unexpected URL', () => {
  const info = normalizeRelease({ tag_name: 'v1.5.1', html_url: 'https://example.com/release' }, '1.5.0');
  assert.equal(info.releaseUrl, 'https://github.com/balnaimi/known-host/releases');
});

test('update check reads the latest GitHub release', async () => {
  let requested = null;
  const fetchImpl = async (url, options) => {
    requested = { url, options };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        tag_name: 'v1.5.1',
        html_url: 'https://github.com/balnaimi/known-host/releases/tag/v1.5.1',
        published_at: '2026-12-17T00:00:00Z',
      }),
    };
  };
  const info = await checkForUpdate({ currentVersion: '1.5.0', fetchImpl });
  assert.equal(info.updateAvailable, true);
  assert.equal(info.latestVersion, '1.5.1');
  assert.equal(requested.url, 'https://api.github.com/repos/balnaimi/known-host/releases/latest');
  assert.equal(requested.options.headers['user-agent'], 'known-host/1.5.0');
  assert.equal(requested.options.headers.accept, 'application/vnd.github+json');
  assert.ok(requested.options.signal);
});

test('update check surfaces HTTP failures', async () => {
  const fetchImpl = async () => ({ ok: false, status: 503 });
  await assert.rejects(() => checkForUpdate({ currentVersion: '1.5.0', fetchImpl }), /HTTP 503/);
});
