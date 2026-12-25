'use strict';

const { contextBridge, ipcRenderer } = require('electron');

let maximizeListener = null;
let updateProgressListener = null;

contextBridge.exposeInMainWorld('desktop', {
  platform: process.platform,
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
