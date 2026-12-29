'use strict';

const { contextBridge, ipcRenderer } = require('electron');

let maximizeListener = null;
let updateProgressListener = null;
let preferenceState = {};
try {
  const initial = ipcRenderer.sendSync('app:preferences-read');
  if (initial && typeof initial === 'object' && !Array.isArray(initial)) preferenceState = { ...initial };
} catch {
  preferenceState = {};
}

contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
  preferences: {
    get(key) {
      const value = preferenceState[String(key)];
      return typeof value === 'string' ? value : null;
    },
    set(key, value) {
      const name = String(key);
      const text = String(value);
      preferenceState[name] = text;
      ipcRenderer.send('app:preferences-write', name, text);
    },
  },
  minimize() {
    ipcRenderer.send('window:minimize');
  },
  toggleMaximize() {
    ipcRenderer.send('window:toggle-maximize');
  },
  close() {
    ipcRenderer.send('window:close');
  },
  isMaximized() {
    return ipcRenderer.invoke('window:is-maximized');
  },
  onMaximizeChange(callback) {
    if (typeof callback !== 'function') return;
    if (maximizeListener) ipcRenderer.removeListener('window:maximized', maximizeListener);
    maximizeListener = (_event, value) => callback(Boolean(value));
    ipcRenderer.on('window:maximized', maximizeListener);
  },
  openExternal(url) {
    return ipcRenderer.invoke('app:open-external', String(url));
  },
  connectSsh(target) {
    return ipcRenderer.invoke('app:connect-ssh', target || {});
  },
  keyAction(request) {
    return ipcRenderer.invoke('app:key-action', request || {});
  },
  openPath(target) {
    return ipcRenderer.invoke('app:open-path', String(target || ''));
  },
  downloadUpdate(request) {
    return ipcRenderer.invoke('app:update-download', request || {});
  },
  cancelUpdateDownload() {
    return ipcRenderer.invoke('app:update-cancel');
  },
  openDownloads() {
    return ipcRenderer.invoke('app:open-downloads');
  },
  onUpdateProgress(callback) {
    if (typeof callback !== 'function') return;
    if (updateProgressListener) ipcRenderer.removeListener('app:update-progress', updateProgressListener);
    updateProgressListener = (_event, value) => callback(value || {});
    ipcRenderer.on('app:update-progress', updateProgressListener);
  },
});
