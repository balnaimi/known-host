const RELEASES_LATEST_URL = 'https://api.github.com/repos/balnaimi/known-host/releases/latest';
const RELEASES_PAGE_URL = 'https://github.com/balnaimi/known-host/releases';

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

export function normalizeRelease(release, currentVersion) {
  const tag = String(release?.tag_name || '').trim();
  if (!parseVersion(tag) || !parseVersion(currentVersion)) throw new Error('Unexpected release version.');
  return {
    currentVersion: String(currentVersion).replace(/^v/, ''),
    latestVersion: tag.replace(/^v/, ''),
    updateAvailable: isNewerVersion(tag, currentVersion),
    releaseUrl: allowedReleaseUrl(release?.html_url) || RELEASES_PAGE_URL,
    releaseName: typeof release?.name === 'string' && release.name ? release.name : tag,
    publishedAt: typeof release?.published_at === 'string' ? release.published_at : null,
  };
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
