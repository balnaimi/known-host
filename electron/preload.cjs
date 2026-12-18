'use strict';

const { contextBridge, ipcRenderer } = require('electron');

let maximizeListener = null;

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
});
