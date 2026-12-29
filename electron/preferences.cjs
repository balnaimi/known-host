'use strict';

/**
 * Small profile-backed preferences store for the desktop window.
 *
 * The internal server uses a random loopback port, so a browser-style
 * localStorage origin is not stable between launches. Keeping the handful of
 * UI preferences here makes them survive restarts.
 */

const fs = require('node:fs');
const path = require('node:path');

const PREFERENCE_KEYS = new Set(['kh-lang', 'kh-view', 'kh-sort', 'kh-theme', 'kh-mode']);
const MAX_VALUE_LENGTH = 512;

function normalizePreferences(input) {
  const result = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return result;
  for (const [key, value] of Object.entries(input)) {
    if (!PREFERENCE_KEYS.has(key) || typeof value !== 'string') continue;
    result[key] = value.slice(0, MAX_VALUE_LENGTH);
  }
  return result;
}

class Preferences {
  constructor(file) {
    this.file = file;
    this.values = this.read();
  }

  read() {
    try {
      return normalizePreferences(JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch {
      return {};
    }
  }

  all() {
    return { ...this.values };
  }

  get(key) {
    return Object.prototype.hasOwnProperty.call(this.values, key) ? this.values[key] : null;
  }

  set(key, value) {
    if (!PREFERENCE_KEYS.has(key) || typeof value !== 'string') return false;
    const next = value.slice(0, MAX_VALUE_LENGTH);
    if (this.values[key] === next) return true;
    this.values[key] = next;
    this.save();
    return true;
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const temp = `${this.file}.tmp`;
      fs.writeFileSync(temp, `${JSON.stringify(this.values, null, 2)}\n`, { mode: 0o600 });
      fs.renameSync(temp, this.file);
    } catch {
      /* Preferences are best effort. */
    }
  }
}

module.exports = {
  PREFERENCE_KEYS,
  Preferences,
  normalizePreferences,
};
