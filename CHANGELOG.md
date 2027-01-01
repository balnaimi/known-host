# Changelog

All notable changes to known-host are documented here. Versions follow Semantic Versioning, and the format is based on Keep a Changelog.

## [Unreleased]

## [1.13.0] - 2027-01-01

### Added

- IdentityFile key picker in the Host editor. It lists usable private keys from `~/.ssh` and configured IdentityFile paths with key type, comment, `.pub` status, and Host usage; selecting a key fills `~/.ssh/...` (or the configured path), shows the matching key details, and keeps the field editable. The list opens automatically for new hosts and hosts without an IdentityFile.
- Right-click context menus for text: Undo, Redo, Cut, Copy, Paste, Delete, and Select all in editable fields, plus Copy for selected read-only text. Menu labels follow the English/Arabic interface language.
- The SSH keys API now returns a home-relative `identityFile` path for each key and missing-public entry, so Assign to Host writes `~/.ssh/...` instead of an absolute path.

### Changed

- The Host editor gives HostName a full row and keeps User and Port together, leaving room for longer hostnames and the key list.
- README, website, and the in-app user guide document the key picker, key details, and right-click text menus.
- Tests cover the context-menu model and localization, IdentityFile picker wiring, and home-relative key paths.

### Security

- Right-click copy and paste use the system clipboard only when invoked. The app does not read the clipboard automatically or send its contents anywhere.

## [1.12.0] - 2026-12-29

### Added

- Simple and Advanced interface modes at the top of the sidebar. Simple is the default and keeps the essentials; Advanced shows the full toolset. The choice is saved.
- SSH key actions in the user's terminal: direct `ssh-copy-id` install, a manual install-command fallback, `Add to ssh-agent`, missing `.pub` recovery with `ssh-keygen -y`, and new key generation. Passphrases are entered in the terminal and never handled by the app.
- Expanded SSH key inventory: ssh-agent keys with fingerprint matching, key size and modification time, weak/legacy/duplicate/unused/missing-private/permission flags, Host-aware target picker, Assign to Host with config preview, View key from SSH config cards, Open folder, and search/filter controls.
- Profile-backed preferences for interface mode, language, theme, view, and sort.

### Changed

- README, website feature cards, and the in-app user guide now cover Simple/Advanced modes and the expanded key workflow.
- SSH key search and filters include missing-public and agent entries.
- SSH config Host editing now normalizes multi-alias Host blocks correctly.

### Fixed

- UI preferences now persist across app launches even though the internal server uses a random loopback port.

## [1.11.0] - 2026-12-26

### Added

- SSH keys view in the System sidebar: lists public keys from `~/.ssh/*.pub` and configured `IdentityFile` entries with type, comment, SHA-256 fingerprint, file paths, Host usage, and private-key file status.
- One-click public key and fingerprint copying, plus a ready `ssh-copy-id` command for any SSH alias or `user@host`. Private-key permission warnings include a copyable `chmod` fix.
- SSH keys sidebar badge, user-guide section, README/website documentation, and tests.

### Changed

- README, website, and in-app user guide now cover public keys and `ssh-copy-id`.

### Security

- The SSH keys view reads only public key files. Private keys are checked with file metadata only; their contents are never read or returned.

## [1.10.0] - 2026-12-26

### Changed

- Removed the mobile/narrow-screen UI layouts. known-host is desktop-only and keeps its 1040×700 minimum window; mobile breakpoints and the mobile viewport tag are gone.
- Removed the `KH_HOST` setting and LAN binding. The internal server now always binds to loopback (`127.0.0.1`), including in the development preview.
- Clarified in the README, website, and in-app guide that there is no mobile app, and removed browser-mode wording from the guide.

## [1.9.0] - 2026-12-25

### Added

- In-app update downloads: when a newer release is available, **Download update** fetches the matching AppImage from GitHub Releases into Downloads, verifies its SHA-256 checksum, marks it executable, and shows progress with cancel, retry, and an **Open Downloads folder** action. The app does not install the update automatically.
- Update checks now read the AppImage and checksum asset metadata from the GitHub release.

### Changed

- README, website, and the in-app user guide describe the download flow and its network behavior.

## [1.8.0] - 2026-12-25

### Added

- Built-in user guide, available from the System sidebar or with F1, in English and Arabic. It covers known_hosts, live checks, safe key replacement, connecting, SSH config, SSH health, backups, privacy, and troubleshooting.

### Changed

- Guide content is stored with the rest of the UI copy in the locale files.
- Use the canonical GPL-3.0 text in `LICENSE`, add `NOTICE`, and bundle both in the AppImage.
- README and website mention the built-in guide.

## [1.7.1] - 2026-12-23

### Changed

- Relicensed known-host under the GNU General Public License, version 3 or later (GPL-3.0-or-later).
- Updated the README, project website, and package metadata for the new license.
- Bundled the full GPL license text with the AppImage.

Releases up to 1.7.0 remain available under the MIT License.

## [1.7.0] - 2026-12-19

### Added

- Connect to a host or SSH config alias in the system terminal, copy the exact SSH command, and choose Delete & connect after a single-host deletion.
- Review changed live keys with stored and current fingerprints; replace the old key with a backup, delete it, or connect afterward.
- SSH health checks for directory and file permissions, IdentityFile entries, legacy algorithms, and ssh-agent, with copyable chmod suggestions.
- Effective SSH settings via ssh -G on each Host card, plus a manual TCP reachability test.
- Instant file monitoring for known_hosts and SSH config through Server-Sent Events; idle views reload automatically when files change externally.

### Changed

- The changed-key scan banner now opens key review instead of immediately offering bulk deletion; bulk deletion remains available in the review dialog.
- Terminal launching honors KH_TERMINAL, then $TERMINAL, then xdg-terminal-exec and common Linux terminals.
- README and website describe the new tools and their network behavior.

## [1.6.0] - 2026-12-18

### Changed

- Updated the Electron runtime from 44.0.0 to 45.8.2, which bundles Chromium 156 and Node.js 24.24.0.
- Updated GitHub Actions to current stable releases: actions/checkout v7.0.1, actions/setup-node v7.2.0, and softprops/action-gh-release v3.0.6.
- Development now requires Node.js 24 or newer; CI tests Node 24 and 26, and release builds use Node 26.
- Updated the README and website to describe Electron 45 and Node 24+.

## [1.5.0] - 2026-12-16

### Added

- Automatic update check once at desktop launch, plus a **Check for updates** action in the sidebar.
- Update banner and sidebar version badge when a newer GitHub release exists; **View release** opens the allowlisted release page in the system browser. Updates are never downloaded or installed automatically.
- Read-only `/api/update-check` endpoint with version comparison and release-URL validation.

### Changed

- The README, website, and in-app local-status wording now explain the single GitHub Releases request used for update checks.

## [1.4.1] - 2026-12-16

A maintenance release with the bilingual website, clearer Linux-only support, and the transparent app icon.

### Added

- A bilingual English/Arabic project website with an in-page language selector; English stays the default.
- An English/Arabic "Why I built this" story and a lighthearted OpenSSH warning card.
- Arabic-interface screenshots for the Arabic website, captured in the app's RTL Arabic mode.
- Changelog-backed release notes: the Release workflow publishes the matching `CHANGELOG.md` section and fails when that section is missing.

### Changed

- The website swaps every app screenshot when the selected language changes.
- Automated checks now cover website locale parity, markup keys, image pairs, and aspect-ratio-safe image styling.
- Linux-only platform support is now explicit in the README, website download buttons and platform notes, release notes, and repository metadata.

### Fixed

- Website screenshots no longer stretch vertically; every screenshot keeps its 1584x990 proportions.
- The language selector now fits the mobile header in both English and Arabic.
- The application icon now has a transparent background, removing the white square around the rounded icon in the window, taskbar, desktop entry, and website.

## [1.4.0] - 2026-12-16

First release under the known-host name.

### Changed

- Renamed the application from SSH Manager to known-host throughout the window title, sidebar, translations, desktop entry, executable, AppImage, README, and website.
- Renamed the npm package from `known-host-manager` to `known-host`.
- New release artifacts use the `known-host-<version>-x86_64.AppImage` naming scheme, with matching `.sha256` files.
- Moved the local app-data directory to `known-host`; the previous `ssh-manager` directory is migrated automatically on first launch to keep existing UI preferences.

## [1.3.0] - 2026-12-16

Initial public release, published under the historical SSH Manager name.

### Added

- known_hosts browser with filters for shared keys, hashed entries, invalid lines, repeated IPs, and related issues.
- Live ssh-keyscan checks that separate changed keys and unreachable hosts from working entries.
- Safe Host-block editing for ~/.ssh/config with a live preview and read-only views for Include, Match, and global options.
- Automatic backups, restore, and undo for both files.
- Light and dark themes in a native desktop window.
- English interface by default, with Arabic RTL translations in external locale files.
- Self-contained Linux x86_64 AppImage with Electron 44.
