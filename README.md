# known-host

[![Tests](https://github.com/balnaimi/known-host/actions/workflows/ci.yml/badge.svg)](https://github.com/balnaimi/known-host/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/balnaimi/known-host)](https://github.com/balnaimi/known-host/releases/latest)
[![Changelog](https://img.shields.io/badge/changelog-view-4f8ff7)](CHANGELOG.md)
[![Platform](https://img.shields.io/badge/platform-Linux%20only-f5b942)](#download-and-run-linux-x86_64)
[![License: GPL-3.0-or-later](https://img.shields.io/badge/License-GPL--3.0--or--later-blue.svg)](LICENSE)
[![Website](https://img.shields.io/badge/website-live-4f8ff7)](https://balnaimi.github.io/known-host/)

A Linux-only native Electron desktop app for SSH host keys, config, and public keys, with Simple and Advanced interface modes. Project website: [balnaimi.github.io/known-host](https://balnaimi.github.io/known-host/).

- **`~/.ssh/known_hosts`** — search, verify live host keys, explain duplicate IPs, review and replace changed keys safely, remove stale entries, and connect.
- **`~/.ssh/config`** — browse, add, edit, and delete `Host` blocks with a live preview, pick `IdentityFile` from detected keys, and resolve effective settings with `ssh -G`.
- **Connected workflow** — open SSH in your Linux terminal, copy the exact command, delete changed entries, and connect.
- **SSH keys** — view and copy public keys, launch `ssh-copy-id` or copy a manual install command, inspect ssh-agent keys, assign keys to Hosts, restore missing `.pub` files, create new keys, and review key quality.
- **Simple and advanced modes** — show only the essentials or the full set of tools; the choice is saved.
- **SSH health checks** — inspect permissions, identity files, legacy algorithms, and `ssh-agent` without changing anything.
- **Instant file refresh** — external changes to `known_hosts` or `config` are detected and reloaded while the view is idle.
- **Built-in user guide** — open a bilingual guide from the sidebar or press F1.
- **No external browser for the app UI** — Chromium and Node are bundled in the AppImage.
- **Update checks and download** — checks GitHub Releases once on launch and on demand, then downloads the verified AppImage in-app.

It is built for a common homelab problem: a server gets an old DHCP address, so the next SSH connection reports `REMOTE HOST IDENTIFICATION HAS CHANGED`, or you end up wiping the entire file.

> **Platform:** known-host currently runs on **Linux only** (x86_64). There are no Windows or macOS builds, and no mobile app.

> **Personal project:** I built known-host for myself, around my own needs and workflow. I shared it in case someone else wants something similar or wants to learn the way I am learning. It is not a general-purpose product, and I do not know or try to cover everyone's needs, so it may not fit your setup. I am learning as I build it; the goal is to learn and make something useful for myself. Review the code and keep backups of your SSH files.

![known-host](docs/desktop.png)

## Download and run (Linux x86_64)

The ready-to-use Linux AppImage is published on the [Releases page](https://github.com/balnaimi/known-host/releases/latest). It is Linux-only and it is not committed to Git because the single-file Electron bundle is about 110 MB, above GitHub's 100 MB file limit.

```bash
chmod +x known-host-1.13.0-x86_64.AppImage
./known-host-1.13.0-x86_64.AppImage
```

- Opens a native window directly; the app UI does not load in a browser tab. Update release links open in your system browser.
- A second launch focuses the existing window.
- The internal server listens on a random `127.0.0.1` port, so it does not conflict with old services on port 4599.
- Closing the window stops the internal server and the process.
- If FUSE is unavailable on your system:

```bash
APPIMAGE_EXTRACT_AND_RUN=1 ./known-host-1.13.0-x86_64.AppImage
```

Requirements for the AppImage: x86_64 Linux and FUSE 2. Everything else is bundled. The app targets Node.js 24+ for development and for building from source. The AppImage bundles Electron 45.8.2 (Chromium 156, Node.js 24.24.0).

## Update checks

The desktop app checks GitHub's public Releases API once at launch. Use **Check for updates** in the sidebar to check again at any time. If a newer release exists, the app shows an update banner and a version badge. **View release** opens the release page in the system browser; **Download update** downloads the matching AppImage into your Downloads folder and verifies its SHA-256 checksum before reporting success. The app never installs updates automatically: after a successful download, close known-host and run the new AppImage when you are ready.

The update check is a read-only HTTPS GET to `api.github.com` and sends no SSH data or keys. The optional in-app download reads the AppImage and its `.sha256` checksum from the same allowlisted GitHub release only after you press **Download AppImage**. No periodic polling is performed. If the check fails or the API is rate-limited, startup stays quiet and a manual check shows a short error message.

## Interface

- Custom window titlebar with minimize, maximize, and close controls.
- Sidebar navigation with counts for `known_hosts`, `SSH config`, backups, and public keys; Backups and SSH health appear in Advanced mode.
- **Simple / Advanced** switch at the top of the sidebar; Simple is the default, and the choice is remembered.
- Light and dark themes, controlled from the sun/moon button.
- English (default) and Arabic (RTL) interfaces, controlled from the language button.
- Built-in English and Arabic user guide from the System sidebar (F1).
- The window has a 1040×700 minimum size, and remembers the last view, sort order, and interface mode.

![Light theme](docs/desktop-light.png)

### Keyboard and mouse

- `F1` — open the user guide.
- `/` — focus search.
- `Esc` — close the active modal or clear focus.
- `Ctrl+C`, `Ctrl+V`, and `Ctrl+A` work in inputs through Electron's hidden Edit menu.
- Right-click any text field for **Undo**, **Redo**, **Cut**, **Copy**, **Paste**, **Delete**, and **Select all**.
- Right-click selected read-only text to copy it. Text can be selected with the mouse in host cards, config previews, and dialogs.

## User guide

The **User guide** button in the System sidebar (or **F1**) opens the built-in guide. It covers the window, Simple and Advanced modes, `known_hosts`, live checks and changed keys, connecting, SSH config, SSH keys, SSH health, backups, privacy, and troubleshooting. The guide is available in English and Arabic; its text lives with the rest of the UI copy in `public/locales/en.json` and `public/locales/ar.json`.

![User guide](docs/guide.png)

## Localization

All UI strings live in separate JSON files:

- `public/locales/en.json` — English (default and fallback).
- `public/locales/ar.json` — Arabic (RTL).

The renderer loads both files at startup and switches language without reloading. Source code, comments, documentation, and commit messages are kept in English; Arabic text belongs only in the Arabic locale files (`public/locales/ar.json` and `docs/locales/ar.json`). The test suite checks locale key parity, placeholder parity, and that every literal UI key exists in both files.

The project website is bilingual as well. It opens in English by default, and the language selector in the header switches to Arabic with RTL layout and Arabic-interface screenshots. The website copy lives in `docs/locales/en.json` and `docs/locales/ar.json`; the English source files stay English, and an early script restores a saved language before the page paints.

To add another language, add a locale file, include it in the loader in `public/app.js`, and update the language switch. English remains the fallback for missing keys.

## Simple and advanced modes

The **Simple / Advanced** switch at the top of the sidebar controls how much advanced tooling is visible. **Simple** is the default for a fresh profile; the choice is stored in the desktop profile.

- **Simple** keeps search, live checks, Connect and Delete, SSH config editing, and copying public keys and `ssh-copy-id` commands. It hides statistics, filters, raw config and effective settings, backups, SSH health, and advanced key diagnostics/actions.
- **Advanced** adds known_hosts statistics and filters, per-key fingerprint details, raw config views, effective settings and TCP tests, Backups, SSH health, ssh-agent keys, key quality, missing public-file recovery, direct terminal installs, Host assignment, and new-key creation.
- Switching modes only changes what is visible. It never edits files, keys, or permissions.

Simple mode (the default):

![Simple mode](docs/simple.png)

## Cleanup workflow

`known_hosts` stores no dates or last-used timestamps, so the app cannot label an entry as "old" while that host still responds. It can, however, show the signals that matter:

- **Changed** — the live check found a different host key at the same address. This usually means DHCP reassigned the IP. The result banner offers **Review changed**.
- **No response** — `ssh-keyscan` received nothing from the address. The host may be off, removed, firewalled, or using a name that no longer resolves. The result banner offers **Show unreachable** and the filter bar adds a **No response** filter.
- **Repeated IP** — the same key is stored for multiple IP addresses, a strong DHCP indicator.
- **Hashed** — entries stored by `HashKnownHosts`. They cannot be scanned unless the name is known.
- **Invalid** — malformed lines.
- **Match** — the stored key still matches. If the host is an experiment, it has to be removed manually.

### Steps

1. Optionally search or filter first. The live check only scans visible entries.
2. Press **Live check**.
3. After the scan:
   - use **Review changed** to compare stored and current fingerprints, then replace a key, delete it, or delete and connect;
   - use **Show unreachable** or the **No response** filter for non-responding entries.
4. Review the list. A switched-off server also counts as "no response", so do not delete everything blindly.
5. Press **Select visible**, then **Delete selected**, or delete a single card.

![Cleanup view](docs/cleanup.png)

### Safety notes

- Every delete creates a backup and shows an **Undo** action. Backups can also be restored from the **Backups** sidebar button.
- A matching host key does not mean SSH login works. If the live check says **Match** but authentication fails, check the SSH config (`User`, `Port`, `IdentityFile`) instead of deleting `known_hosts`.
- Hashed entries need a known host name before the app can reveal them; use the **Hashed** filter and remove only entries you no longer need.
- The **SSH config** tab includes effective settings from `ssh -G` and an optional TCP reachability test. The test does not authenticate.

## `known_hosts` features

- **Instant search** by host name, IP, key type, or fingerprint. Short queries do not match inside random fingerprint text.
- **Smart filters**: issues, repeated IPs, shared keys, hashed entries, invalid lines, changed keys, and no-response results after a live check.
- **Per-host deletion**: when a line contains multiple host names (`a,b key`), deleting `a` leaves `b` intact.
- **Live check** through `ssh-keyscan`: compares the key the server presents now with the stored key.
- **Connect and Copy SSH command** for known hosts, including `Delete & connect` after a single-host deletion.
- **Safe key review** before replacing a changed key, with stored and current fingerprints side by side.
- **Immediate external changes**: a file watcher refreshes an idle view instead of waiting for a polling interval.
- **DHCP detection**: groups fingerprints that appear on more than one IP. Click the "keys on several IPs" stat to isolate those cases.
- **`HashKnownHosts` support**: hashed entries appear locked; search by the host name or IP to reveal matches.
- **Automatic backup before every edit** and an immediate Undo action.

## `SSH config` features

- Every `Host` block is shown as a card with aliases, `HostName`, `User`, `Port`, `IdentityFile`, and option count.
- Add, edit, and delete hosts from a form with a **live preview** of the block.
- Extra options (such as `ProxyJump` and `PreferredAuthentications`) go in a separate field, one option per line.
- The IdentityFile field lists private keys from `~/.ssh` and configured key paths, with the key type, comment, and Host usage. The list opens automatically when IdentityFile is empty; choosing a key fills `~/.ssh/...` and you can still type or paste any path.
- Editing rewrites **one block only**. Global options, `Include`, `Match`, comments, and unrelated blocks remain byte-for-byte intact.
- New hosts are inserted **before the first `Host *` or `Match`** block so their priority is not shadowed.
- Duplicate aliases, invalid ports, and `Host`/`Match` lines inside the extra-options field are rejected.
- View and copy the complete raw config file from the UI.
- **Connect** and **Copy SSH command** for non-wildcard Host blocks.
- **Effective settings** from `ssh -G` with an optional TCP reachability test.
- `Include`, `Match`, and global options appear in a read-only panel and are not changed when hosts are edited.

![SSH config](docs/config.png)

![Host editor with the IdentityFile key picker](docs/config-editor.png)

The IdentityFile key list opens automatically for hosts without a key:

![IdentityFile key picker](docs/config-picker.png)

## Connect from the app

Each host and SSH config card has **Connect** and **Copy SSH command** buttons. Connect launches your normal Linux terminal with `ssh` and the current config file when a custom `KH_CONFIG_FILE` is in use. It does not embed a terminal, execute anything from the SSH config, or add keys automatically. If no terminal emulator is found, the command is copied instead.

The terminal launcher prefers `KH_TERMINAL`, then `$TERMINAL`, then `xdg-terminal-exec`, then common terminals such as GNOME Console, GNOME Terminal, Ptyxis, Konsole, Xfce Terminal, Alacritty, Kitty, WezTerm, Foot, and xterm. Connect is available only in the desktop application. The Delete confirmation for a single host includes **Delete & connect**.

## Review and replace changed keys

When a live check finds a changed key, the result banner offers **Review changed**, and each changed card has a clickable **Changed** status. The review dialog shows the stored fingerprints next to the keys the host presents now.

- **Replace with current** writes the current keys, removes the old entries for that host, and creates a backup first. Other hosts on shared lines are preserved.
- **Delete old** opens the normal deletion confirmation, including **Delete & connect** for a single host.
- With multiple changed hosts, the review dialog also offers the bulk **Delete changed** action.

No replacement happens automatically; every action is explicit.

## SSH health

The **SSH health** sidebar button runs read-only local checks and reports warnings with copyable fix commands where applicable:

- access bits on the SSH directories and on `known_hosts` and `config`;
- `IdentityFile` entries from the SSH config, grouped by path, including missing files and unsafe permissions;
- `ssh-dss` entries in `known_hosts` and SSH config directives that enable `ssh-rsa` or `ssh-dss`;
- session `ssh-agent` status and the number of loaded keys.

It does not change permissions, files, or the agent and makes no network request.

## SSH keys

The **SSH keys** button in the System sidebar lists readable public keys from `~/.ssh/*.pub` and any key referenced by an `IdentityFile` directive. Each card shows its type, comment, public key line, SHA-256 fingerprint, public and private key paths, private-key file status, Host-block usage, key size, modification time, and quality flags.

- **Copy public key** copies the full one-line key for pasting into a server's `~/.ssh/authorized_keys`.
- Type or choose a Host under **Add to a server**. **Copy ssh-copy-id** copies a ready `ssh-copy-id -i <public-key> <target>` command; **Install on server** opens it in your terminal. The app is not involved in the prompts.
- **Copy manual command** copies an SSH command that appends the key without requiring `ssh-copy-id`.
- **Assign to Host** opens the Host editor with the key's private path prefilled as `IdentityFile`; review the preview and save. SSH config cards that use a key get a **View key** button.
- **Add to ssh-agent** opens `ssh-add <private-key>` in your terminal. Keys loaded in the agent appear in the **ssh-agent** section, and matching file cards are marked **Loaded in ssh-agent**.
- **Missing public keys** lists configured private keys without a readable `.pub` file. **Create .pub** opens `ssh-keygen -y -f <private> > <public>` in the terminal; you may be asked for the passphrase.
- **New key** opens `ssh-keygen` in the terminal. Choose type, size, comment, and private-key path; the public file is written alongside it. The app never receives or stores the passphrase.
- Search and filters narrow readable key files by use, agent status, issues, type, or Host text; missing-public and agent entries also follow the search.
- The view reads public key files and uses `stat` for private-key existence and permissions. It never displays or returns private-key contents and never changes keys or permissions by itself.

The SSH keys badge shows how many readable public keys were found. It is refreshed at startup and when the sidebar button is used; key files are not watched for live changes. Key-management commands run only after an explicit click and require an interactive terminal.

![SSH keys](docs/keys.png)

## Effective SSH settings and TCP test

On a non-wildcard Host card, **Effective settings** runs `ssh -G` for that alias using the managed SSH config and shows OpenSSH's resolved values, including `HostName`, `User`, `Port`, `ProxyJump`, `IdentityFile`, and the full option list. **Test TCP** opens one TCP connection to the resolved host and port only when you press it. It does not authenticate and does not modify `known_hosts`.

## Live file updates

The internal server watches the directories of `known_hosts` and the SSH config. External changes are detected immediately through Server-Sent Events. If the active view is idle, it reloads and shows a short notice; if a scan or changed-key results are active, the app keeps that state and uses the existing external-change banner. A change that arrives while a modal is open is checked as soon as the modal closes. Writes still require a matching file checksum and always create a backup first.

## DHCP recovery scenario

1. Press **Live check**. It scans only the entries currently visible (after search or filters).
2. An entry marked **Changed** means the current key on the network differs from the stored key — usually another machine received the IP.
3. Use **Review changed** in the red banner, then replace the key, delete it, or delete and connect, or remove entries individually.
4. The next SSH connection asks `yes/no` once and stores the correct key.

A faster alternative is to search for the IP, inspect the key, and delete it.

## How `SSH config` is rewritten

- Blocks are rebuilt in the order `Host`, `HostName`, `User`, `Port`, `IdentityFile`, then extra options.
- Comments and blank lines inside a block are preserved as part of the extra options and written back.
- Deleting a host removes only that block's lines; neighbouring comments and blocks stay.
- Every operation creates a backup first, writes to a temporary file, and atomically renames it into place.
- If the file changed outside the UI, the write is rejected instead of overwriting the external change.
- No command from an SSH config file is ever executed. The file is parsed, edited as text, and written.

## Backups and restore

- All backups are stored in `~/.ssh/known_hosts-backups` (override with `KH_BACKUP_DIR`):
  - `known_hosts.<timestamp>.bak`
  - `config.<timestamp>.bak`
- The last 40 backups of each type are kept.
- The **Backups** sidebar button lists backups for the currently open file, with reason, time, and a restore button.
- Every delete or edit also produces an immediate **Undo** action.

## Settings

Server environment variables apply to both the desktop app and its development preview. The server always binds to loopback (`127.0.0.1`); there is no LAN or mobile mode. Exported desktop launchers do not inherit custom variables automatically; launch from a terminal or set the files directly when you need overriding. Terminal selection variables apply to the desktop app only:

| Variable | Default | Purpose |
| --- | --- | --- |
| `KH_PORT` | `4599` | Browser-mode port; the desktop app uses a random port |
| `KH_HOME` | User home | Base for `~/.ssh` and `~/.ssh/config` |
| `KH_FILE` | `~/.ssh/known_hosts` | known_hosts file |
| `KH_CONFIG_FILE` | `~/.ssh/config` | SSH config file |
| `KH_BACKUP_DIR` | `~/.ssh/known_hosts-backups` | Backup directory |
| `KH_MAX_BACKUPS` | `40` | Backups kept per file |
| `KH_TERMINAL` | Auto-detect | Terminal executable used by Connect |
| `TERMINAL` | Auto-detect | Desktop terminal fallback when `KH_TERMINAL` is unset |

Example:

```bash
KH_HOME=/tmp/kh-demo KH_MAX_BACKUPS=100 ./known-host-1.13.0-x86_64.AppImage
```

## Security notes

- The desktop app listens on `127.0.0.1` on a random port, uses Electron `contextIsolation` and renderer sandboxing, and opens no external links except the allowlisted GitHub release page from the update banner. It does not load remote content inside the app window.
- At launch, and when you press **Check for updates**, the app makes a read-only request to GitHub's public latest-release endpoint. Update checks send no SSH data, keys, or telemetry. An in-app update download additionally fetches the AppImage and its checksum asset from the same GitHub release only when you start it.
- Live checks run `ssh-keyscan` against visible hosts, TCP tests connect to the resolved host and port, and Connect starts an SSH session; all three happen only when you trigger them. SSH health checks and `ssh -G` are local and make no network request.
- Browser mode is a development-only preview on `127.0.0.1`. It has no authentication, is not the shipped desktop app, is not intended for mobile devices, and cannot bind to a LAN interface.
- The app needs write access to `known_hosts` and `config`. If either file is read-only, a banner appears and writes are disabled.
- SSH key actions (`ssh-copy-id`, `ssh-keygen`, and `ssh-add`) run only after you click their button and open in the user's terminal. `known-host` does not receive or store passphrases. The key view reads public key files and uses file metadata for private-key status; private-key contents are never read or returned.
- Copy and paste use the system clipboard only when you invoke a copy button, a right-click menu action, or a keyboard shortcut. The app does not read the clipboard automatically or send its contents anywhere.

## Development

Requires Node.js 24 or newer. Electron is only needed for the desktop app:

```bash
npm install
npm run desktop
```

For a safe test copy:

```bash
mkdir -p /tmp/kh-demo/.ssh
cp ~/.ssh/known_hosts /tmp/kh-demo/.ssh/known_hosts
cp ~/.ssh/config /tmp/kh-demo/.ssh/config 2>/dev/null || true
KH_HOME=/tmp/kh-demo npm run desktop
```

A development-only preview server is available on loopback:

```bash
node server.mjs
# http://127.0.0.1:4599
```

It has no authentication, binds only to `127.0.0.1`, and is not the shipped desktop app. There is no mobile app or phone interface.

## Build the AppImage

```bash
npm install
./build-appimage.sh
```

- The script uses `node_modules/electron/dist`, or you can pass `ELECTRON_DIST=/path/to/electron/dist`.
- It uses a cached `appimagetool` in `.cache/` or downloads one if missing.
- Output: `dist/known-host-1.13.0-x86_64.AppImage` and its `.sha256` checksum.
- Electron is pinned to version 45.8.2 in `package.json`. `npm install` runs the package's `postinstall` hook to download the Electron runtime.

## Release process

The [Release workflow](.github/workflows/release.yml) publishes a GitHub release whenever a version tag is pushed:

1. Update `version` in `package.json` and refresh `package-lock.json`.
2. Add a matching `## [version] - date` section to [CHANGELOG.md](CHANGELOG.md).
3. Run `npm test` and commit the changes.
4. Tag the commit and push the tag.

```bash
git tag -a v1.13.0 -m "known-host 1.13.0"
git push origin v1.13.0
```

The workflow verifies that the tag matches `package.json`, installs Electron, runs the tests, builds the AppImage, extracts the matching `CHANGELOG.md` section as the release notes, and uploads both the AppImage and its `.sha256` file to the GitHub release. It fails if the changelog section for the tag version is missing. The [Tests workflow](.github/workflows/ci.yml) runs the suite on Node 24 and 26 for pushes and pull requests, and release builds use Node 26.

## Tests

```bash
npm test
```

Tests cover both file parsers, exact-token deletion, CRLF endings, hashed HMAC entries, SSH config block editing, duplicate prevention, insertion before `Host *`/`Match`, backup and restore, stale-write rejection (409), safe key replacement, SSH health checks, public-key discovery, key quality and ssh-agent matching, missing public-file recovery, key-action validation and argument planning, IdentityFile picker options, right-click context-menu actions and labels, interface-mode visibility and persistence, profile preference persistence, `ssh -G` resolution, TCP probes, terminal argument handling, SSE file notifications, the in-app user guide and its localization, in-app update asset validation and download verification, license metadata, localization integrity for the app and the project website, update-check version and release parsing, and release-note extraction from `CHANGELOG.md`.

## Project structure

```text
electron/main.cjs       Electron window, hidden menu, IPC, server lifecycle
electron/preload.cjs    Narrow window-control and terminal-launch bridge
electron/terminal.cjs   Linux terminal detection and SSH launch arguments
electron/key-actions.cjs  Validated ssh-copy-id, ssh-keygen, and ssh-add terminal actions
electron/preferences.cjs  Profile-backed UI preferences across random local ports
electron/context-menu.cjs  Localized right-click copy/paste menu model
electron/update-download.cjs  Allowlisted AppImage download and SHA-256 verification
server.mjs              Internal HTTP server, JSON API, SSE file events
lib/known-hosts.mjs     known_hosts parsing, grouping, fingerprints, exact deletion
lib/ssh-config.mjs      SSH config parsing and safe Host-block editing
lib/names.mjs           Names from ~/.ssh/config and /etc/hosts
lib/store.mjs           Backups, atomic writes, restore (per-file prefix)
lib/scan.mjs            Bounded parallel ssh-keyscan checks
lib/health.mjs          Read-only SSH permission, key, and agent checks
lib/keys.mjs            Read-only public-key inventory and fingerprinting
lib/ssh-tools.mjs       ssh -G resolution and TCP reachability probes
lib/release-notes.mjs   Extract one version's release notes from CHANGELOG.md
lib/updates.mjs         GitHub release lookup and version comparison
public/                 UI (HTML, CSS, JS, no framework)
public/locales/         en.json and ar.json UI translation files
public/fonts/           Bundled Inter and Tajawal fonts
public/theme-init.js    Theme, language, and interface mode before first paint
packaging/              AppRun, desktop entry, and icon
build-appimage.sh       Electron AppImage build and checksum
test/                   node:test suites
docs/                   Screenshots and the GitHub Pages site
docs/locales/           en.json and ar.json website translation files
docs/site-init.js       Website language direction before first paint
docs/site.js            Website language switcher
scripts/                Release helper scripts
CHANGELOG.md            Human-written release notes, one section per version
.github/workflows/      Tests and Release workflows
```

## License

[GPL-3.0-or-later](LICENSE); see also [NOTICE](NOTICE). Releases up to 1.7.0 remain available under their original MIT license. Screenshots use synthetic data.
