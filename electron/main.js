'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, dialog, ipcMain, Menu, screen, session, shell } = require('electron');
const {
  isAllowedLoopbackUrl,
  isSafeExternalUrl,
  isAllowedWebRequest,
  validateDialogKind,
  sanitizeTarget,
  parseCliTarget,
  buildLaunchUrl,
  defaultBackupFilename,
} = require('./lib/security');
const {
  ensureServer,
  requestShutdown,
  watchExternalChanges,
} = require('./lib/server_bridge');

const REPO_ROOT = path.resolve(__dirname, '..');
const cli = parseCliTarget(process.argv.slice(1));
const RESOLVED_DATA_DIR = path.resolve(cli.dataDir || path.join(REPO_ROOT, 'data'));

// Keep Chromium userData + single-instance lock strictly inside this install's data\electron-profile
// so side-by-side installs and test sandboxes never share recovery storage or hijack each other's window.
fs.mkdirSync(RESOLVED_DATA_DIR, { recursive: true });
app.setPath('userData', path.join(RESOLVED_DATA_DIR, 'electron-profile'));

let mainWindow = null;
let serverInfo = null;
let watcher = null;
let dialogActive = false;
let shuttingDown = false;
let explicitQuitRequested = false;

function windowStatePath(dataDir) {
  return path.join(dataDir, 'electron-window.json');
}

function loadWindowBounds(dataDir) {
  const defaults = { width: 1366, height: 860, maximized: false };
  try {
    const raw = JSON.parse(fs.readFileSync(windowStatePath(dataDir), 'utf8'));
    if (!raw || typeof raw !== 'object') return defaults;
    const width = Math.max(840, Math.min(3840, Number(raw.width) || defaults.width));
    const height = Math.max(600, Math.min(2160, Number(raw.height) || defaults.height));
    const bounds = { width, height, maximized: Boolean(raw.maximized) };
    if (Number.isInteger(raw.x) && Number.isInteger(raw.y)) {
      const display = screen.getDisplayMatching({ x: raw.x, y: raw.y, width, height });
      if (display && display.workArea) {
        const wa = display.workArea;
        if (raw.x >= wa.x - 100 && raw.x <= wa.x + wa.width - 120 && raw.y >= wa.y - 40 && raw.y <= wa.y + wa.height - 120) {
          bounds.x = raw.x;
          bounds.y = raw.y;
        }
      }
    }
    return bounds;
  } catch {
    return defaults;
  }
}

function saveWindowBounds(win, dataDir) {
  if (!win || win.isDestroyed() || !dataDir) return;
  try {
    const maximized = win.isMaximized();
    const bounds = maximized ? win.getNormalBounds() : win.getBounds();
    fs.writeFileSync(windowStatePath(dataDir), JSON.stringify({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      maximized,
    }), 'utf8');
  } catch {}
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (!mainWindow.isVisible()) mainWindow.show();
  mainWindow.focus();
}

function installSecurityPolicies(expectedOrigin) {
  const defaultSession = session.defaultSession;
  defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const allow = isAllowedWebRequest(details.url, expectedOrigin);
    callback({ cancel: !allow });
  });
  defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(false);
  });
}

function createWindow(info, launchTarget) {
  const bounds = loadWindowBounds(info.dataDir);
  const iconPath = path.join(REPO_ROOT, 'assets', 'App.ico');
  const win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 800,
    minHeight: 560,
    show: false,
    title: 'Kosh — Local research desk',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      devTools: process.env.KOSH_DEVTOOLS === '1',
    },
  });

  if (bounds.maximized && !cli.smokeTest) win.maximize();

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedLoopbackUrl(url, info.origin)) {
      event.preventDefault();
    }
  });
  win.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  win.webContents.on('will-prevent-unload', (event) => {
    if (cli.smokeTest || explicitQuitRequested) {
      event.preventDefault();
      return;
    }
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question',
      buttons: ['Leave and discard', 'Stay'],
      defaultId: 1,
      cancelId: 1,
      title: 'Unsaved changes in Kosh',
      message: 'You have unsaved edits in this window.',
      detail: 'Close anyway and discard unsaved edits, or stay to save them first?',
    });
    if (choice === 0) {
      event.preventDefault();
    }
  });

  win.once('ready-to-show', () => {
    if (!cli.smokeTest) {
      win.show();
      win.focus();
    }
  });

  win.on('close', () => {
    saveWindowBounds(win, info.dataDir);
  });

  win.on('closed', () => {
    mainWindow = null;
  });

  const url = buildLaunchUrl(info.origin, launchTarget);
  win.loadURL(url);
  return win;
}

function assertTrustedSender(event) {
  const senderUrl = event?.senderFrame?.url || '';
  if (!serverInfo || !isAllowedLoopbackUrl(senderUrl, serverInfo.origin)) {
    throw new Error('Blocked IPC request from untrusted frame.');
  }
}

function registerIpc() {
  ipcMain.handle('kosh:dialog', async (event, kind) => {
    assertTrustedSender(event);
    const validKind = validateDialogKind(kind);
    if (dialogActive) {
      throw new Error('A file selection window is already open. Finish or cancel it first.');
    }
    dialogActive = true;
    try {
      const owner = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
      if (validKind === 'folder') {
        const res = await dialog.showOpenDialog(owner, {
          title: 'Choose an existing folder for Kosh backups',
          properties: ['openDirectory'],
        });
        if (res.canceled || !res.filePaths.length) return { cancelled: true, path: '' };
        return { cancelled: false, path: res.filePaths[0] };
      }
      if (validKind === 'backup-open') {
        const res = await dialog.showOpenDialog(owner, {
          title: 'Choose a Kosh workspace backup',
          filters: [{ name: 'Kosh workspace backup', extensions: ['zip'] }],
          properties: ['openFile'],
        });
        if (res.canceled || !res.filePaths.length) return { cancelled: true, path: '' };
        return { cancelled: false, path: res.filePaths[0] };
      }
      const res = await dialog.showSaveDialog(owner, {
        title: 'Save a new Kosh workspace backup',
        defaultPath: defaultBackupFilename(),
        filters: [{ name: 'Kosh workspace backup', extensions: ['zip'] }],
      });
      if (res.canceled || !res.filePath) return { cancelled: true, path: '' };
      return { cancelled: false, path: res.filePath };
    } finally {
      dialogActive = false;
    }
  });

  ipcMain.handle('kosh:quit-requested', async (event) => {
    assertTrustedSender(event);
    explicitQuitRequested = true;
    await gracefulShutdown({ explicitQuit: true });
    app.quit();
    return { ok: true };
  });

  ipcMain.on('kosh:local-write', (event) => {
    try {
      assertTrustedSender(event);
      watcher?.suppress(3000);
    } catch {}
  });
}

async function gracefulShutdown({ explicitQuit = false } = {}) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (watcher) {
    watcher.stop();
    watcher = null;
  }
  if (serverInfo) {
    const info = serverInfo;
    serverInfo = null;
    await requestShutdown(info, { explicitQuit: explicitQuit || explicitQuitRequested });
  }
}

async function runSmokeTest(win, info) {
  const consoleErrors = [];
  const pageErrors = [];
  win.webContents.on('console-message', (event, legacyLevel, legacyMessage) => {
    const level = typeof event === 'object' && event !== null && 'level' in event ? event.level : legacyLevel;
    const message = typeof event === 'object' && event !== null && 'message' in event ? event.message : legacyMessage;
    if (level >= 3 || level === 'error') consoleErrors.push(String(message || ''));
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    pageErrors.push('render-process-gone: ' + details.reason);
  });

  await new Promise((resolve) => {
    if (!win.webContents.isLoading()) resolve();
    else win.webContents.once('did-finish-load', resolve);
  });

  // Wait up to 8s for Kosh UI bootstrap, first view render, and actual painted layout
  const deadline = Date.now() + 8000;
  let stateCheck = null;
  while (Date.now() < deadline) {
    stateCheck = await win.webContents.executeJavaScript(`new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const status = document.querySelector('#workspace-status')?.textContent || '';
        const main = document.querySelector('#main-view');
        const rect = main ? main.getBoundingClientRect() : { width: 0, height: 0 };
        const overflow = document.documentElement.scrollWidth > window.innerWidth;
        const mainLength = main ? main.innerHTML.length : 0;
        resolve({
          ready: Boolean(status && !status.includes('Connecting') && mainLength > 0 && rect.height > 100),
          status,
          title: document.title,
          isElectronBridge: !!(window.koshDesktop && window.koshDesktop.isElectron === true),
          hasNodeRequire: typeof window.require !== 'undefined',
          hasProcess: typeof window.process !== 'undefined',
          mainLength,
          mainHeight: Math.round(rect.height),
          overflow,
        });
      }));
    })`);
    if (stateCheck && stateCheck.ready) break;
    await new Promise((r) => setTimeout(r, 150));
  }

  let screenshotPath = null;
  if (cli.screenshot) {
    const image = await win.webContents.capturePage();
    fs.mkdirSync(path.dirname(cli.screenshot), { recursive: true });
    fs.writeFileSync(cli.screenshot, image.toPNG());
    screenshotPath = cli.screenshot;
  }

  // Snapshot app console errors BEFORE the intentional negative egress probe
  const appConsoleErrors = consoleErrors.slice();

  // Verify external network egress is blocked by webRequest + CSP
  const egressBlocked = await win.webContents.executeJavaScript(`(async () => {
    try {
      await fetch('https://example.com/');
      return false;
    } catch {
      return true;
    }
  })()`);

  const receipt = {
    ok: Boolean(
      stateCheck?.ready
      && stateCheck?.isElectronBridge
      && !stateCheck?.hasNodeRequire
      && !stateCheck?.hasProcess
      && !stateCheck?.overflow
      && egressBlocked
      && appConsoleErrors.length === 0
      && pageErrors.length === 0
    ),
    port: info.port,
    build: info.build,
    spawned: info.spawned,
    stateCheck,
    egressBlocked,
    consoleErrors: appConsoleErrors,
    pageErrors,
    screenshotPath,
  };
  fs.mkdirSync(path.dirname(cli.smokeTest), { recursive: true });
  fs.writeFileSync(cli.smokeTest, JSON.stringify(receipt, null, 2), 'utf8');
  await gracefulShutdown();
  app.exit(receipt.ok ? 0 : 1);
}

// Single-instance lock: when a second Kosh launch arrives, focus/restore the existing window!
const gotLock = cli.smokeTest ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, commandLine) => {
    focusMainWindow();
    const secondTarget = sanitizeTarget(parseCliTarget(commandLine.slice(1)));
    if ((secondTarget.workspace || secondTarget.note || secondTarget.view) && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('kosh:navigate', secondTarget);
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    registerIpc();
    try {
      serverInfo = await ensureServer({
        rootDir: REPO_ROOT,
        dataDir: RESOLVED_DATA_DIR,
        pythonPath: cli.pythonPath,
        noSpawn: cli.noSpawn,
        checkBuild: !cli.smokeTest,
      });
    } catch (error) {
      if (cli.smokeTest) {
        fs.mkdirSync(path.dirname(cli.smokeTest), { recursive: true });
        fs.writeFileSync(cli.smokeTest, JSON.stringify({ ok: false, error: error.message }, null, 2), 'utf8');
        app.exit(1);
        return;
      }
      dialog.showErrorBox('Kosh — could not open', error.message + '\n\nYour workspace files remain in the app\'s data folder.');
      app.quit();
      return;
    }

    installSecurityPolicies(serverInfo.origin);
    mainWindow = createWindow(serverInfo, cli);

    watcher = watchExternalChanges(serverInfo.dataDir, (payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('kosh:external-change', payload);
      }
    });

    if (cli.smokeTest) {
      await runSmokeTest(mainWindow, serverInfo);
    }
  });

  // Only stop the managed server AFTER all windows have actually closed (never inside before-quit
  // while a window could still cancel unload and remain open).
  app.on('window-all-closed', async () => {
    await gracefulShutdown();
    app.quit();
  });

  app.on('will-quit', (event) => {
    if (!shuttingDown && serverInfo) {
      event.preventDefault();
      void gracefulShutdown().finally(() => app.quit());
    }
  });
}
