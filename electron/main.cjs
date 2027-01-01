'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, screen, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { launchSsh } = require('./terminal.cjs');
const { runKeyAction } = require('./key-actions.cjs');
const { downloadUpdateFile, validateUpdateRequest } = require('./update-download.cjs');
const { Preferences } = require('./preferences.cjs');
const { buildMenuTemplate, contextMenuItems, menuLabels } = require('./context-menu.cjs');

const APP_NAME = 'known-host';
const ROOT = path.join(__dirname, '..');
const DEBUG = process.env.KNOWN_HOST_DEBUG === '1';
const ICON = path.join(__dirname, 'icon.png');
const CONTEXT_LOCALES = {
  en: require('../public/locales/en.json'),
  ar: require('../public/locales/ar.json'),
};

app.setName(APP_NAME);
app.setDesktopName('known-host.desktop');
// Independent settings/localStorage folder, independent of the browser build.
// Migrate the previous ssh-manager folder name once, preserving UI preferences.
const appDataDir = app.getPath('appData');
const userDataDir = path.join(appDataDir, 'known-host');
const legacyUserDataDir = path.join(appDataDir, 'ssh-manager');
let preferences = null;
try {
  if (!fs.existsSync(userDataDir) && fs.existsSync(legacyUserDataDir)) {
    fs.renameSync(legacyUserDataDir, userDataDir);
  }
  fs.mkdirSync(userDataDir, { recursive: true });
  app.setPath('userData', userDataDir);
  preferences = new Preferences(path.join(userDataDir, 'preferences.json'));
} catch {
  /* fall back to Electron's default userData location */
}
app.commandLine.appendSwitch('class', 'known-host');
if (DEBUG) {
  app.commandLine.appendSwitch('remote-debugging-port', process.env.KNOWN_HOST_DEBUG_PORT || '9222');
}

let mainWindow = null;
let serverApp = null;
let activeUpdateDownload = null;

function windowFromEvent(event) {
  const win = BrowserWindow.fromWebContents(event.sender);
  return win && win === mainWindow ? win : null;
}

function broadcastWindowState(win) {
  if (win && !win.isDestroyed()) win.webContents.send('window:maximized', win.isMaximized());
}

function createWindow(url) {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const width = Math.max(1040, Math.min(1480, Math.round(area.width * 0.88)));
  const height = Math.max(700, Math.min(1000, Math.round(area.height * 0.88)));

  mainWindow = new BrowserWindow({
    width,
    height,
    minWidth: 1040,
    minHeight: 700,
    frame: false,
    show: false,
    backgroundColor: '#070c14',
    title: APP_NAME,
    icon: ICON,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      devTools: DEBUG,
    },
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.setAutoHideMenuBar(true);
  mainWindow.once('ready-to-show', () => {
    if (mainWindow) mainWindow.show();
  });
  mainWindow.loadURL(url);

  const allowedOrigin = new URL(url).origin;
  mainWindow.webContents.on('will-navigate', (event, target) => {
    try {
      if (new URL(target).origin !== allowedOrigin) event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('context-menu', (_event, params) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const language = preferences && preferences.get('kh-lang') === 'ar' ? 'ar' : 'en';
    const items = contextMenuItems(params, menuLabels(CONTEXT_LOCALES, language));
    if (!items.length) return;
    const menu = Menu.buildFromTemplate(buildMenuTemplate(items, mainWindow.webContents));
    menu.popup({ window: mainWindow });
  });
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = String(input.key || '').toLowerCase();
    if (key === 'f5' || (input.control && key === 'r')) event.preventDefault();
  });

  mainWindow.on('maximize', () => broadcastWindowState(mainWindow));
  mainWindow.on('unmaximize', () => broadcastWindowState(mainWindow));
  mainWindow.on('enter-full-screen', () => broadcastWindowState(mainWindow));
  mainWindow.on('leave-full-screen', () => broadcastWindowState(mainWindow));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return;
    dialog.showErrorBox(APP_NAME, `The window process stopped unexpectedly.\n\n${details.reason}`);
  });
}

async function startLocalServer() {
  const serverUrl = pathToFileURL(path.join(ROOT, 'server.mjs')).href;
  const mod = await import(serverUrl);
  return mod.startServer({ host: '127.0.0.1', port: 0, allowShutdown: false });
}

function installMenu() {
  const template = [];
  if (process.platform === 'darwin') {
    template.push({
      label: APP_NAME,
      submenu: [
        { role: 'about' }, { type: 'separator' }, { role: 'hide' },
        { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
      ],
    });
  }
  template.push({
    label: 'Edit',
    submenu: [
      { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
      { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
    ],
  });
  template.push({ label: 'View', submenu: [{ role: 'togglefullscreen' }] });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    installMenu();
    try {
      serverApp = await startLocalServer();
    } catch (error) {
      dialog.showErrorBox(APP_NAME, `Could not start the local server.\n\n${error.message}`);
      app.quit();
      return;
    }
    createWindow(serverApp.url);
  }).catch((error) => {
    dialog.showErrorBox(APP_NAME, `Could not start ${APP_NAME}.\n\n${error.stack || error.message}`);
    app.quit();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', (event) => {
    if (!serverApp) return;
    event.preventDefault();
    const current = serverApp;
    serverApp = null;
    current.close().catch(() => {}).finally(() => {
      app.quit();
    });
  });

  app.on('activate', () => {
    if (!mainWindow && serverApp) createWindow(serverApp.url);
  });

  process.on('SIGINT', () => app.quit());
  process.on('SIGTERM', () => app.quit());
}

ipcMain.on('window:minimize', (event) => {
  windowFromEvent(event)?.minimize();
});
ipcMain.on('window:toggle-maximize', (event) => {
  const win = windowFromEvent(event);
  if (!win) return;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
});
ipcMain.on('window:close', (event) => {
  windowFromEvent(event)?.close();
});
ipcMain.handle('window:is-maximized', (event) => Boolean(windowFromEvent(event)?.isMaximized()));

ipcMain.on('app:preferences-read', (event) => {
  event.returnValue = preferences ? preferences.all() : {};
});

ipcMain.on('app:preferences-write', (_event, key, value) => {
  if (preferences) preferences.set(String(key), String(value));
});

ipcMain.handle('app:connect-ssh', async (event, request) => {
  if (!windowFromEvent(event)) return { ok: false, error: 'bad-window' };
  return launchSsh(request || {});
});

ipcMain.handle('app:key-action', async (event, request) => {
  if (!windowFromEvent(event)) return { ok: false, error: 'bad-window' };
  return runKeyAction(request || {});
});

ipcMain.handle('app:open-path', async (event, target) => {
  if (!windowFromEvent(event)) return false;
  try {
    const resolved = path.resolve(String(target || ''));
    const stat = await fs.promises.stat(resolved);
    if (!stat.isDirectory()) return false;
    return (await shell.openPath(resolved)) === '';
  } catch {
    return false;
  }
});

ipcMain.handle('app:update-download', async (event, request) => {
  if (!windowFromEvent(event)) return { ok: false, error: 'bad-window' };
  if (activeUpdateDownload) return { ok: false, error: 'busy' };
  let update;
  try {
    update = validateUpdateRequest(request);
  } catch (error) {
    return { ok: false, error: error.code || 'invalid-request' };
  }
  const controller = new AbortController();
  activeUpdateDownload = controller;
  try {
    return await downloadUpdateFile({
      ...update,
      fileName: update.name,
      downloadsDir: app.getPath('downloads'),
      signal: controller.signal,
      onProgress: (progress) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('app:update-progress', progress);
        }
      },
    });
  } catch (error) {
    return {
      ok: false,
      error: error.code || (error.name === 'AbortError' ? 'cancelled' : 'download-failed'),
    };
  } finally {
    activeUpdateDownload = null;
  }
});

ipcMain.handle('app:update-cancel', (event) => {
  if (!windowFromEvent(event) || !activeUpdateDownload) return false;
  activeUpdateDownload.abort();
  return true;
});

ipcMain.handle('app:open-downloads', async (event) => {
  if (!windowFromEvent(event)) return false;
  try {
    const downloads = app.getPath('downloads');
    await fs.promises.mkdir(downloads, { recursive: true });
    return (await shell.openPath(downloads)) === '';
  } catch {
    return false;
  }
});

ipcMain.handle('app:open-external', async (event, target) => {
  if (!windowFromEvent(event)) return false;
  try {
    const url = new URL(String(target || ''));
    const releasePath = url.pathname === '/balnaimi/known-host/releases'
      || url.pathname.startsWith('/balnaimi/known-host/releases/');
    if (url.protocol !== 'https:' || url.hostname !== 'github.com' || url.username || url.password || !releasePath) {
      return false;
    }
    await shell.openExternal(url.href);
    return true;
  } catch {
    return false;
  }
});
