// Lalitha Presentation — desktop app for Mac and Windows (Electron)
// Loads the live app from GitHub Pages, so every change pushed to GitHub reaches
// Mac, Windows and the web at once. Works offline after the first run (service worker cache).
const { app, BrowserWindow, screen, shell, Menu, dialog, ipcMain, net, desktopCapturer, session, systemPreferences } = require('electron');
const path = require('path');
const lan = require('./lan');

const APP_URL = process.env.LALITHA_URL || 'https://bhargavramya.github.io/lalitha-Presentation/index.html';
const APP_ORIGIN = new URL(APP_URL).origin;
const RELEASES_API = 'https://api.github.com/repos/Bhargavramya/lalitha-Presentation/releases/latest';
const RELEASES_PAGE = 'https://github.com/Bhargavramya/lalitha-Presentation/releases/latest';
const IS_MAC = process.platform === 'darwin';

// Videos and the anthem may start without a click on the projector screen
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let mainWin = null;
let projectorWin = null;

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (mainWin) { if (mainWin.isMinimized()) mainWin.restore(); mainWin.focus(); } });

function externalDisplay() {
  const primary = screen.getPrimaryDisplay();
  return screen.getAllDisplays().find(d => d.id !== primary.id) || null;
}

function secureWebPrefs() {
  return { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false };
}

function isAppUrl(u) { try { return new URL(u).origin === APP_ORIGIN; } catch (e) { return false; } }

function guardNavigation(win) {
  win.webContents.on('will-navigate', (e, url) => {
    if (!isAppUrl(url) && !url.startsWith('file:')) { e.preventDefault(); shell.openExternal(url); }
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAppUrl(url) && /[?&]stage=1/.test(url)) {
      // The projector window: put it full screen on the HDMI screen when one is connected
      const ext = externalDisplay();
      const b = ext ? ext.bounds : { x: undefined, y: undefined, width: 1280, height: 720 };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          x: b.x, y: b.y, width: b.width, height: b.height,
          fullscreen: !!ext, backgroundColor: '#000000', autoHideMenuBar: true,
          title: 'Lalitha Presentation — Projector', webPreferences: secureWebPrefs()
        }
      };
    }
    if (isAppUrl(url)) return { action: 'allow', overrideBrowserWindowOptions: { webPreferences: secureWebPrefs() } };
    shell.openExternal(url); // WhatsApp share, Google Apps Script, help pages…
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', child => {
    if (/[?&]stage=1/.test(child.webContents.getURL())) {
      projectorWin = child;
      guardNavigation(child);
      child.on('closed', () => { projectorWin = null; });
      const ext = externalDisplay();
      if (ext) { child.setBounds(ext.bounds); child.setFullScreen(true); }
    }
  });
}

function createMainWindow() {
  const wa = screen.getPrimaryDisplay().workArea;
  mainWin = new BrowserWindow({
    x: wa.x, y: wa.y, width: Math.min(1500, wa.width), height: Math.min(960, wa.height),
    minWidth: 1000, minHeight: 640, title: 'Lalitha Presentation', backgroundColor: '#F8FAFC', show: false,
    webPreferences: secureWebPrefs()
  });
  guardNavigation(mainWin);
  mainWin.once('ready-to-show', () => mainWin.show());
  mainWin.webContents.on('did-fail-load', (e, code, desc, url, isMain) => {
    if (isMain && code !== -3) mainWin.loadFile(path.join(__dirname, 'offline.html'));
  });
  mainWin.webContents.on('did-navigate', (e, url, code) => { if (code >= 400 && isAppUrl(url)) mainWin.loadFile(path.join(__dirname, 'offline.html')); });
  mainWin.loadURL(APP_URL);
  mainWin.on('closed', () => { mainWin = null; if (projectorWin && !projectorWin.isDestroyed()) projectorWin.close(); });
}

// ---------------------------- Updates ----------------------------
function cmpVersion(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map(Number), pb = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0); }
  return 0;
}
async function latestRelease() {
  const res = await net.fetch(RELEASES_API, { headers: { 'User-Agent': 'LalithaPresentation', Accept: 'application/vnd.github+json' } });
  if (!res.ok) throw new Error('GitHub answered ' + res.status);
  const j = await res.json();
  return { version: String(j.tag_name || '').replace(/^v/, ''), notes: j.body || '' };
}
let updaterReady = false, autoUpdater = null;
function setupWindowsUpdater() {
  if (IS_MAC || !app.isPackaged) return;
  try {
    autoUpdater = require('electron-updater').autoUpdater;
    autoUpdater.autoDownload = true;
    autoUpdater.on('update-downloaded', info => {
      dialog.showMessageBox(mainWin, {
        type: 'info', buttons: ['Restart now', 'Later'], defaultId: 0, cancelId: 1,
        title: 'Update ready', message: `Lalitha Presentation ${info.version} is ready.`, detail: 'Restart to finish updating. Your members, slides and files are kept.'
      }).then(r => { if (r.response === 0) autoUpdater.quitAndInstall(); });
    });
    autoUpdater.on('error', () => { });
    updaterReady = true;
  } catch (e) { updaterReady = false; }
}
async function checkForUpdates(manual) {
  // 1) The app itself (slides, features) comes from GitHub on every start; ask the page to refresh its cache
  if (mainWin) mainWin.webContents.executeJavaScript(`navigator.serviceWorker && navigator.serviceWorker.getRegistration().then(r => r && r.update())`).catch(() => { });
  // 2) The desktop shell
  try {
    if (updaterReady) {
      const r = await autoUpdater.checkForUpdates();
      if (manual && (!r || !r.updateInfo || cmpVersion(r.updateInfo.version, app.getVersion()) <= 0)) {
        dialog.showMessageBox(mainWin, { type: 'info', message: 'You have the latest version', detail: `Lalitha Presentation ${app.getVersion()}` });
      } else if (manual) {
        dialog.showMessageBox(mainWin, { type: 'info', message: 'Downloading the update…', detail: 'You will be asked to restart when it is ready.' });
      }
      return;
    }
    const rel = await latestRelease();
    if (cmpVersion(rel.version, app.getVersion()) > 0) {
      const r = await dialog.showMessageBox(mainWin, {
        type: 'info', buttons: ['Download', 'Later'], defaultId: 0, cancelId: 1,
        title: 'New version available', message: `Lalitha Presentation ${rel.version} is available`,
        detail: `You have ${app.getVersion()}. Download the new version, open it and drag it to Applications to replace the old one. Your members, slides and files are kept.`
      });
      if (r.response === 0) shell.openExternal(RELEASES_PAGE);
    } else if (manual) {
      dialog.showMessageBox(mainWin, { type: 'info', message: 'You have the latest version', detail: `Lalitha Presentation ${app.getVersion()}` });
    }
  } catch (e) {
    if (manual) dialog.showMessageBox(mainWin, { type: 'warning', message: 'Could not check for updates', detail: 'Check the internet connection and try again.' });
  }
}

// ---------------------------- Menu ----------------------------
function buildMenu() {
  const openProjector = () => mainWin && mainWin.webContents.executeJavaScript('typeof launchProjectorWindow === "function" && launchProjectorWindow()').catch(() => { });
  const template = [
    ...(IS_MAC ? [{ label: app.name, submenu: [{ role: 'about' }, { label: 'Check for Updates…', click: () => checkForUpdates(true) }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] }] : []),
    { label: 'File', submenu: [{ label: 'Open Projector Window', accelerator: 'CmdOrCtrl+P', click: openProjector }, { type: 'separator' }, IS_MAC ? { role: 'close' } : { role: 'quit' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ label: 'Reload App', accelerator: 'CmdOrCtrl+R', click: () => mainWin && mainWin.webContents.reloadIgnoringCache() }, { role: 'togglefullscreen' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'toggleDevTools' }] },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, ...(IS_MAC ? [{ role: 'front' }] : [])] },
    { label: 'Help', submenu: [...(!IS_MAC ? [{ label: 'Check for Updates…', click: () => checkForUpdates(true) }] : []), { label: 'All Downloads', click: () => shell.openExternal(RELEASES_PAGE) }, { label: `Version ${app.getVersion()}`, enabled: false }] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

ipcMain.handle('desktop:check-updates', () => checkForUpdates(true));
ipcMain.handle('lan:start', () => lan.start(() => mainWin));
ipcMain.handle('lan:stop', () => lan.stop());
ipcMain.handle('lan:info', () => lan.info());
ipcMain.handle('lan:reset', () => lan.resetCode());
// ---------- Share a window on the projector (WhatsApp etc.) ----------
let sharePicked = null;
ipcMain.handle('share:sources', async () => {
  const list = await desktopCapturer.getSources({ types: ['window', 'screen'], thumbnailSize: { width: 400, height: 250 }, fetchWindowIcons: true });
  return list.map(s => ({ id: s.id, name: s.name, thumb: s.thumbnail && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : '', icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : '' }));
});
ipcMain.handle('share:pick', (e, id) => { sharePicked = String(id || ''); return true; });
ipcMain.handle('share:perm', () => IS_MAC ? systemPreferences.getMediaAccessStatus('screen') : 'granted');
ipcMain.handle('share:open-settings', () => shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'));
function setupShare() {
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    desktopCapturer.getSources({ types: ['window', 'screen'] }).then(list => {
      const s = list.find(x => x.id === sharePicked) || list.find(x => x.id.startsWith('screen'));
      sharePicked = null;
      if (s) callback({ video: s }); else callback({});
    }).catch(() => callback({}));
  });
}
ipcMain.handle('desktop:retry', () => { if (mainWin) mainWin.loadURL(APP_URL); });

app.whenReady().then(() => {
  setupShare();
  buildMenu();
  setupWindowsUpdater();
  createMainWindow();
  setTimeout(() => checkForUpdates(false), 8000);
  setInterval(() => checkForUpdates(false), 6 * 60 * 60 * 1000);
  // A projector plugged in after the window opened: move it there
  screen.on('display-added', () => {
    const ext = externalDisplay();
    if (projectorWin && !projectorWin.isDestroyed() && ext) { projectorWin.setBounds(ext.bounds); projectorWin.setFullScreen(true); }
  });
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createMainWindow(); });
});
app.on('window-all-closed', () => { if (!IS_MAC) app.quit(); });
app.on('before-quit', () => { try { lan.stop(); } catch (e) { } });
