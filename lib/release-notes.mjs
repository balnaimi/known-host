const REPOSITORY_URL = 'https://github.com/balnaimi/known-host';
const PLATFORM_NOTE = '> **Platform:** Linux x86_64 only. There are no Windows or macOS builds, and there is no mobile app.';

/**
 * Returns the Markdown body for one version from CHANGELOG.md.
 * The version heading is removed, and a comparison link is appended.
 */
export function extractReleaseNotes(changelog, version, repository = REPOSITORY_URL) {
  const sections = [...changelog.matchAll(/^## \[([^\]]+)\][^\n]*\r?\n/gm)];
  const index = sections.findIndex((section) => section[1] === version);
  if (index === -1) throw new Error(`CHANGELOG.md has no release notes for ${version}.`);

  const start = sections[index].index + sections[index][0].length;
  const end = index + 1 < sections.length ? sections[index + 1].index : changelog.length;
  const body = changelog.slice(start, end).trim();
  if (!body) throw new Error(`CHANGELOG.md section for ${version} is empty.`);

  const previous = sections[index + 1]?.[1];
  const link = previous
    ? `${repository}/compare/v${previous}...v${version}`
    : `${repository}/commits/v${version}`;
  return `${PLATFORM_NOTE}\n\n${body}\n\n**Full Changelog**: ${link}\n`;
}
