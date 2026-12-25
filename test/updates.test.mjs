import test from 'node:test';
import assert from 'node:assert/strict';

import {
  allowedReleaseAssetUrl,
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

test('release asset URLs are restricted to this repository downloads', () => {
  const appImage = 'https://github.com/balnaimi/known-host/releases/download/v1.5.1/known-host-1.5.1-x86_64.AppImage';
  const checksum = `${appImage}.sha256`;
  assert.equal(allowedReleaseAssetUrl(appImage), appImage);
  assert.equal(allowedReleaseAssetUrl(checksum), checksum);
  assert.equal(allowedReleaseAssetUrl(`${appImage}?download=1`), null);
  assert.equal(allowedReleaseAssetUrl('https://github.com/other/repo/releases/download/v1.5.1/known-host-1.5.1-x86_64.AppImage'), null);
  assert.equal(allowedReleaseAssetUrl('https://github.com/balnaimi/known-host/releases/download/v1.5.1/other.AppImage'), null);
});

test('release info exposes matching AppImage and checksum assets', () => {
  const name = 'known-host-1.5.1-x86_64.AppImage';
  const url = `https://github.com/balnaimi/known-host/releases/download/v1.5.1/${name}`;
  const info = normalizeRelease({
    tag_name: 'v1.5.1',
    html_url: 'https://github.com/balnaimi/known-host/releases/tag/v1.5.1',
    assets: [
      { name, size: 12345, browser_download_url: url },
      { name: `${name}.sha256`, size: 78, browser_download_url: `${url}.sha256` },
    ],
  }, '1.5.0');
  assert.deepEqual(info.download, {
    name,
    size: 12345,
    url,
    checksumUrl: `${url}.sha256`,
  });
});

test('release info omits the download when the matching assets are missing', () => {
  const name = 'known-host-1.5.1-x86_64.AppImage';
  const info = normalizeRelease({
    tag_name: 'v1.5.1',
    html_url: 'https://github.com/balnaimi/known-host/releases/tag/v1.5.1',
    assets: [{ name, size: 12345, browser_download_url: `https://github.com/balnaimi/known-host/releases/download/v1.5.1/${name}` }],
  }, '1.5.0');
  assert.equal(Object.hasOwn(info, 'download'), false);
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
