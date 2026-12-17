// Small, safe bridge: the web app can see it is running as the desktop app and ask for an update check.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('lalithaDesktop', {
  isDesktop: true,
  platform: process.platform,
  checkForUpdates: () => ipcRenderer.invoke('desktop:check-updates'),
  // Share a window (WhatsApp etc.) on the projector
  shareSources: () => ipcRenderer.invoke('share:sources'),
  sharePick: id => ipcRenderer.invoke('share:pick', id),
  sharePerm: () => ipcRenderer.invoke('share:perm'),
  shareOpenSettings: () => ipcRenderer.invoke('share:open-settings'),
  retry: () => ipcRenderer.invoke('desktop:retry'),
  // Wi-Fi link: phone remote + projector on another computer
  lan: true,
  lanStart: () => ipcRenderer.invoke('lan:start'),
  lanStop: () => ipcRenderer.invoke('lan:stop'),
  lanInfo: () => ipcRenderer.invoke('lan:info'),
  lanResetCode: () => ipcRenderer.invoke('lan:reset'),
  lanSend: msg => { try { ipcRenderer.send('lan:send', msg); } catch (e) { } },
  lanStatus: s => { try { ipcRenderer.send('lan:status', s); } catch (e) { } },
  lanReply: (rid, r) => ipcRenderer.send('lan:reply', rid, r),
  onLanRequest: cb => ipcRenderer.on('lan:req', (e, req) => cb(req)),
  onLanMessage: cb => ipcRenderer.on('lan:msg', (e, m) => cb(m))
});
