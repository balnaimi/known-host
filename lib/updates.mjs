const RELEASES_LATEST_URL = 'https://api.github.com/repos/balnaimi/known-host/releases/latest';
const RELEASES_PAGE_URL = 'https://github.com/balnaimi/known-host/releases';
const RELEASE_ASSET_PATH = /^\/balnaimi\/known-host\/releases\/download\/(v?\d+\.\d+\.\d+)\/(known-host-\d+\.\d+\.\d+-x86_64\.AppImage(?:\.sha256)?)$/;

export function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(String(value ?? '').trim());
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

export function isNewerVersion(latest, current) {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  if (!a || !b) return false;
  if (a.major !== b.major) return a.major > b.major;
  if (a.minor !== b.minor) return a.minor > b.minor;
  return a.patch > b.patch;
}

export function allowedReleaseUrl(value) {
  try {
    const url = new URL(String(value));
    if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password) return null;
    const path = url.pathname;
    if (!(path === '/balnaimi/known-host/releases' || path.startsWith('/balnaimi/known-host/releases/'))) return null;
    return url.href;
  } catch {
    return null;
  }
}


export function allowedReleaseAssetUrl(value) {
  const href = allowedReleaseUrl(value);
  if (!href) return null;
  const url = new URL(href);
  if (url.search || url.hash) return null;
  return RELEASE_ASSET_PATH.test(url.pathname) ? href : null;
}

function downloadAssetFor(release, latestVersion) {
  const assetName = `known-host-${latestVersion}-x86_64.AppImage`;
  const checksumName = `${assetName}.sha256`;
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const asset = assets.find((item) => item?.name === assetName);
  const checksum = assets.find((item) => item?.name === checksumName);
  if (!asset || !checksum) return null;
  const url = allowedReleaseAssetUrl(asset.browser_download_url);
  const checksumUrl = allowedReleaseAssetUrl(checksum.browser_download_url);
  if (!url || !checksumUrl) return null;
  const downloadPath = new URL(url).pathname;
  const checksumPath = new URL(checksumUrl).pathname;
  const downloadMatch = RELEASE_ASSET_PATH.exec(downloadPath);
  const checksumMatch = RELEASE_ASSET_PATH.exec(checksumPath);
  if (!downloadMatch || !checksumMatch) return null;
  if (downloadMatch[1].replace(/^v/, '') !== latestVersion || checksumMatch[1] !== downloadMatch[1]) return null;
  if (downloadMatch[2] !== assetName || checksumMatch[2] !== checksumName) return null;
  const size = Number(asset.size);
  if (!Number.isFinite(size) || size <= 0) return null;
  return { name: assetName, size, url, checksumUrl };
}

export function normalizeRelease(release, currentVersion) {
  const tag = String(release?.tag_name || '').trim();
  if (!parseVersion(tag) || !parseVersion(currentVersion)) throw new Error('Unexpected release version.');
  const latestVersion = tag.replace(/^v/, '');
  const info = {
    currentVersion: String(currentVersion).replace(/^v/, ''),
    latestVersion,
    updateAvailable: isNewerVersion(tag, currentVersion),
    releaseUrl: allowedReleaseUrl(release?.html_url) || RELEASES_PAGE_URL,
    releaseName: typeof release?.name === 'string' && release.name ? release.name : tag,
    publishedAt: typeof release?.published_at === 'string' ? release.published_at : null,
  };
  const download = downloadAssetFor(release, latestVersion);
  if (download) info.download = download;
  return info;
}

export async function checkForUpdate({ currentVersion, fetchImpl = globalThis.fetch, timeoutMs = 5000 } = {}) {
  if (!currentVersion) throw new Error('Current version is required.');
  if (typeof fetchImpl !== 'function') throw new Error('Fetch is not available.');
  const response = await fetchImpl(RELEASES_LATEST_URL, {
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': `known-host/${String(currentVersion).replace(/^v/, '')}`,
      'x-github-api-version': '2022-11-28',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`GitHub release check failed with HTTP ${response.status}.`);
  return normalizeRelease(await response.json(), currentVersion);
}
