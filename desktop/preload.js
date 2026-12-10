// Small, safe bridge: the web app can see it is running as the desktop app and ask for an update check.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('lalithaDesktop', {
  isDesktop: true,
  platform: process.platform,
  checkForUpdates: () => ipcRenderer.invoke('desktop:check-updates'),
  retry: () => ipcRenderer.invoke('desktop:retry')
});
