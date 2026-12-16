/**
 * Safe read / backup / atomic-write / restore for a managed dotfile
 * (known_hosts or ~/.ssh/config).
 *
 * Every mutation first snapshots the current file into the backup directory,
 * then replaces the file via write-to-temp + fsync + rename, preserving the
 * original mode and ownership. A failed write never leaves a half-written
 * file behind. Backups are prefixed per target so two stores can share one
 * backup directory.
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function timestampName(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-');
}

async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

export class FileStore {
  constructor({ file, backupDir, maxBackups = 40, prefix = 'known_hosts' }) {
    this.file = file;
    this.backupDir = backupDir;
    this.prefix = String(prefix || 'known_hosts').replace(/[^A-Za-z0-9_-]/g, '') || 'known_hosts';
    this.backupNameRe = new RegExp(`^${escapeRegExp(this.prefix)}\\.\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z(?:-\\d+)?\\.bak$`);
    const limit = Number(maxBackups);
    this.maxBackups = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 40;
  }

  async readOptional() {
    let stat;
    try {
      stat = await fs.stat(this.file);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    let buf;
    try {
      buf = await fs.readFile(this.file);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    return { buf, stat, text: buf.toString('utf8'), sha: sha256(buf) };
  }

  async readRequired() {
    const current = await this.readOptional();
    if (!current) {
      const error = new Error(`${this.prefix} not found: ${this.file}`);
      error.code = 'missing-file';
      error.status = 404;
      throw error;
    }
    return current;
  }

  async ensureBackupDir() {
    await fs.mkdir(this.backupDir, { recursive: true, mode: 0o700 });
  }

  async createBackup(current, meta = {}) {
    if (!current) return null;
    await this.ensureBackupDir();

    const stamp = timestampName();
    let name = `${this.prefix}.${stamp}.bak`;
    let counter = 1;
    while (await exists(path.join(this.backupDir, name))) {
      name = `${this.prefix}.${stamp}-${counter}.bak`;
      counter += 1;
    }

    const destination = path.join(this.backupDir, name);
    await fs.writeFile(destination, current.buf, { mode: 0o600, flag: 'wx' });
    const createdAt = new Date().toISOString();
    const sidecar = {
      app: 'known-host-manager',
      version: 1,
      target: this.prefix,
      file: this.file,
      createdAt,
      reason: meta.reason || 'manual',
      removedLines: meta.removedLines ?? null,
      removedHosts: meta.removedHosts ?? null,
      names: Array.isArray(meta.names) ? meta.names.slice(0, 80) : [],
      restoredFrom: meta.restoredFrom || null,
      previousSha256: current.sha,
      size: current.buf.length,
    };
    await fs.writeFile(`${destination}.json`, JSON.stringify(sidecar, null, 2), { mode: 0o600 });
    await this.prune();

    return { name, createdAt, size: current.buf.length, reason: sidecar.reason };
  }

  async writeAtomic(text, referenceStat, expectedSha) {
    const target = await fs.realpath(this.file).catch(() => this.file);
    const dir = path.dirname(target);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(dir, `.${this.prefix}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
    const mode = referenceStat ? referenceStat.mode & 0o777 : 0o600;

    const handle = await fs.open(tmp, 'wx', mode);
    try {
      await handle.writeFile(text, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }

    try {
      await fs.chmod(tmp, mode);
    } catch {
      /* best effort */
    }
    if (referenceStat) {
      try {
        await fs.chown(tmp, referenceStat.uid, referenceStat.gid);
      } catch {
        /* not privileged: keep the current user as owner */
      }
    }

    try {
      if (referenceStat && expectedSha) {
        let currentBuf;
        try {
          currentBuf = await fs.readFile(target);
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        if (!currentBuf || sha256(currentBuf) !== expectedSha) {
          const error = new Error(`${this.prefix} changed while saving. Reload and try again.`);
          error.code = 'stale-file';
          error.status = 409;
          throw error;
        }
      }
      await fs.rename(tmp, target);
    } catch (error) {
      await fs.unlink(tmp).catch(() => {});
      throw error;
    }
    try {
      const dirHandle = await fs.open(dir, 'r');
      await dirHandle.sync();
      await dirHandle.close();
    } catch {
      /* some filesystems refuse directory fsync, data is already renamed */
    }
  }

  /** Snapshot the current content, then atomically replace the file. */
  async write(current, text, meta = {}) {
    const backup = await this.createBackup(current, meta);
    await this.writeAtomic(text, current ? current.stat : null, current ? current.sha : null);
    return backup;
  }

  async countBackups() {
    try {
      const names = await fs.readdir(this.backupDir);
      return names.filter((name) => this.backupNameRe.test(name)).length;
    } catch {
      return 0;
    }
  }

  async listBackups() {
    let names;
    try {
      names = await fs.readdir(this.backupDir);
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    const backups = [];
    for (const name of names) {
      if (!this.backupNameRe.test(name)) continue;
      const full = path.join(this.backupDir, name);
      try {
        const stat = await fs.stat(full);
        if (!stat.isFile()) continue;
        let meta = null;
        try {
          meta = JSON.parse(await fs.readFile(`${full}.json`, 'utf8'));
        } catch {
          /* sidecar is optional */
        }
        backups.push({ name, size: stat.size, mtimeMs: stat.mtimeMs, meta });
      } catch {
        /* vanished while listing */
      }
    }
    backups.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return backups;
  }

  async readBackup(name) {
    if (typeof name !== 'string' || !this.backupNameRe.test(name)) {
      const error = new Error('Invalid backup name.');
      error.code = 'bad-backup-name';
      error.status = 400;
      throw error;
    }
    const full = path.join(this.backupDir, name);
    try {
      return await fs.readFile(full, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') {
        const missing = new Error('Backup not found.');
        missing.code = 'missing-backup';
        missing.status = 404;
        throw missing;
      }
      throw error;
    }
  }

  async prune() {
    const backups = await this.listBackups();
    for (const backup of backups.slice(this.maxBackups)) {
      const full = path.join(this.backupDir, backup.name);
      await fs.unlink(full).catch(() => {});
      await fs.unlink(`${full}.json`).catch(() => {});
    }
  }

  async writable() {
    try {
      await fs.access(this.file, fs.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }
}
