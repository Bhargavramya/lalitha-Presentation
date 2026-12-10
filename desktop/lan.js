// Lalitha Presentation — Wi-Fi link (runs inside the desktop app only)
// Lets a phone be the remote, and a second computer on the same Wi-Fi be the projector.
// Nothing leaves your Wi-Fi: no internet, no accounts, free. A secret code in the link keeps others out.
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, ipcMain } = require('electron');
const { WebSocketServer } = require('ws');

const FIRST_PORT = 47800;
let server = null, wss = null, port = 0, token = '', getWin = () => null;
const pending = new Map();
const mediaCache = new Map(); // id -> { buf, type, at }

function tokenFile() { return path.join(app.getPath('userData'), 'wifi-link.json'); }
function loadToken() {
  try { const t = JSON.parse(fs.readFileSync(tokenFile(), 'utf8')).token; if (/^[a-z0-9]{8,}$/.test(t)) return t; } catch (e) { }
  return newToken();
}
function newToken() {
  const t = crypto.randomBytes(8).toString('hex').slice(0, 10);
  try { fs.writeFileSync(tokenFile(), JSON.stringify({ token: t })); } catch (e) { }
  return t;
}
function lanIPs() {
  const list = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) for (const a of addrs || []) {
    if (a.family === 'IPv4' && !a.internal && !/^169\.254\./.test(a.address)) list.push({ name, address: a.address });
  }
  // Wi-Fi / Ethernet first, virtual adapters last
  list.sort((x, y) => (/(vmnet|vbox|virtual|docker|veth|utun|tailscale|zt)/i.test(x.name) ? 1 : 0) - (/(vmnet|vbox|virtual|docker|veth|utun|tailscale|zt)/i.test(y.name) ? 1 : 0));
  return list.map(x => x.address);
}
function info() {
  const ips = lanIPs();
  return { running: !!server, port, token, ips, urls: ips.map(ip => ({ remote: `http://${ip}:${port}/remote?k=${token}`, projector: `http://${ip}:${port}/projector?k=${token}` })) };
}
function authed(req) {
  const u = new URL(req.url, 'http://x');
  if (u.searchParams.get('k') === token) return 'query';
  const ck = (req.headers.cookie || '').match(/(?:^|;\s*)lpk=([a-z0-9]+)/);
  return ck && ck[1] === token ? 'cookie' : '';
}
// Ask the app window for a file or a saved slide/video (it reads them from its own offline storage)
function ask(kind, p, extra) {
  return new Promise(res => {
    const w = getWin(); if (!w || w.isDestroyed()) return res({ status: 503 });
    const rid = crypto.randomUUID();
    const t = setTimeout(() => { pending.delete(rid); res({ status: 504 }); }, kind === 'upload' ? 180000 : 30000);
    pending.set(rid, r => { clearTimeout(t); res(r); });
    w.webContents.send('lan:req', { rid, kind, path: p, ...(extra || {}) });
  });
}
ipcMain.on('lan:reply', (e, rid, r) => { const f = pending.get(rid); if (f) { pending.delete(rid); f(r || { status: 500 }); } });

function sendBuf(req, res, status, type, buf, cache) {
  const total = buf ? buf.length : 0;
  const range = req.headers.range && /bytes=(\d*)-(\d*)/.exec(req.headers.range);
  const base = { 'Content-Type': type || 'application/octet-stream', 'Accept-Ranges': 'bytes', 'Cache-Control': cache ? 'max-age=300' : 'no-store' };
  if (status === 200 && range && total) {
    let s = range[1] === '' ? total - Number(range[2]) : Number(range[1]);
    let e = range[1] !== '' && range[2] !== '' ? Number(range[2]) : total - 1;
    s = Math.max(0, s); e = Math.min(total - 1, e);
    if (s > e) { res.writeHead(416, { 'Content-Range': `bytes */${total}` }); return res.end(); }
    res.writeHead(206, { ...base, 'Content-Range': `bytes ${s}-${e}/${total}`, 'Content-Length': e - s + 1 });
    return res.end(buf.subarray(s, e + 1));
  }
  res.writeHead(status, { ...base, 'Content-Length': total });
  res.end(buf);
}
const page = (title, msg) => `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font-family:-apple-system,Segoe UI,Arial,sans-serif;display:flex;min-height:90vh;align-items:center;justify-content:center;text-align:center;color:#111"><div><h2 style="color:#CF2030">${title}</h2><p>${msg}</p></div>`;

async function handle(req, res) {
  const u = new URL(req.url, 'http://x');
  const how = authed(req);
  if (!how) { res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(page('Link expired', 'Scan the QR code on the laptop again (Lalitha Presentation → More → Phone remote & Wi-Fi projector).')); }
  const cookie = how === 'query' ? { 'Set-Cookie': `lpk=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000` } : {};
  const p = decodeURIComponent(u.pathname);
  if (p === '/' || p === '/remote') {
    // newest remote page comes with the web app; the copy inside the desktop app is the fallback
    const w = await ask('file', 'remote.html').catch(() => null);
    const html = w && w.status === 200 && w.data ? Buffer.from(w.data) : fs.readFileSync(path.join(__dirname, 'lan-remote.html'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...cookie }); return res.end(html);
  }
  if (p === '/projector') { res.writeHead(302, { Location: '/app/index.html?stage=1&lan=1', ...cookie }); return res.end(); }
  // a photo or file sent from the phone: save it on the laptop and put it on the projector
  if (p === '/upload' && req.method === 'POST') {
    const name = decodeURIComponent(String(req.headers['x-file-name'] || 'phone-file')).replace(/[\\/:*?"<>|]/g, '_').slice(0, 120);
    const type = String(req.headers['content-type'] || 'application/octet-stream');
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 500 * 1024 * 1024) { res.writeHead(413); return res.end('File too big (max 500 MB)'); } chunks.push(c); }
    const buf = Buffer.concat(chunks);
    const r = await ask('upload', name, { type, data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length), present: u.searchParams.get('present') !== '0', member: u.searchParams.get('member') || '' });
    res.writeHead(r.status || 500, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: r.status === 200, name, error: r.error || '' }));
  }
  if (p.startsWith('/app/')) {
    const rel = p.slice(5) || 'index.html';
    if (!/^[\w\-./]+$/.test(rel) || rel.includes('..')) { res.writeHead(400); return res.end(); }
    const r = await ask('file', rel);
    if (r.status !== 200) { res.writeHead(r.status || 404); return res.end(); }
    return sendBuf(req, res, 200, r.type, Buffer.from(r.data), !/index\.html$/.test(rel));
  }
  if (p.startsWith('/media/')) {
    const id = p.slice(7);
    if (!/^[\w\-.]+$/.test(id)) { res.writeHead(400); return res.end(); }
    let c = mediaCache.get(id);
    if (!c) {
      const r = await ask('media', id);
      if (r.status !== 200) { res.writeHead(404); return res.end(); }
      c = { buf: Buffer.from(r.data), type: r.type };
      mediaCache.set(id, c);
      if (mediaCache.size > 6) mediaCache.delete(mediaCache.keys().next().value);
    }
    return sendBuf(req, res, 200, c.type, c.buf, true);
  }
  res.writeHead(404); res.end();
}

function broadcast(role, obj) {
  if (!wss) return;
  const s = JSON.stringify(obj);
  for (const c of wss.clients) if (c.readyState === 1 && c.role === role) c.send(s);
}
ipcMain.on('lan:send', (e, msg) => broadcast('projector', msg));
ipcMain.on('lan:status', (e, s) => broadcast('remote', { type: 'STATUS', ...s }));

function start(winGetter) {
  getWin = winGetter;
  if (server) return Promise.resolve(info());
  token = token || loadToken();
  return new Promise((resolve, reject) => {
    const tryPort = n => {
      const srv = http.createServer((req, res) => handle(req, res).catch(() => { try { res.writeHead(500); res.end(); } catch (e) { } }));
      srv.once('error', err => { if (err.code === 'EADDRINUSE' && n < FIRST_PORT + 20) tryPort(n + 1); else reject(err); });
      srv.listen(n, '0.0.0.0', () => {
        server = srv; port = n;
        wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
        srv.on('upgrade', (req, sock, head) => {
          const u = new URL(req.url, 'http://x');
          if (u.pathname !== '/ws' || !authed(req)) { sock.destroy(); return; }
          wss.handleUpgrade(req, sock, head, ws => {
            ws.role = u.searchParams.get('role') === 'remote' ? 'remote' : 'projector';
            ws.on('message', data => {
              let m; try { m = JSON.parse(String(data)); } catch (e) { return; }
              if (!m || typeof m.type !== 'string') return;
              if (ws.role === 'remote' && m.type !== 'REMOTE') return; // a phone can only send remote buttons
              m._from = ws.role === 'remote' ? 'remote' : 'stage';
              m._id = m._id || crypto.randomUUID();
              const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send('lan:msg', m);
            });
            const w = getWin(); if (w && !w.isDestroyed()) w.webContents.send('lan:msg', { type: ws.role === 'remote' ? 'REMOTE' : 'HELLO', cmd: 'hello', _from: ws.role === 'remote' ? 'remote' : 'stage', _id: crypto.randomUUID() });
          });
        });
        resolve(info());
      });
    };
    tryPort(FIRST_PORT);
  });
}
function stop() {
  if (wss) { for (const c of wss.clients) c.terminate(); wss.close(); wss = null; }
  if (server) { server.close(); server = null; }
  mediaCache.clear();
  return info();
}
function resetCode() { token = newToken(); if (wss) for (const c of wss.clients) c.terminate(); return info(); }
function clients() { if (!wss) return { projectors: 0, remotes: 0 }; let p = 0, r = 0; for (const c of wss.clients) { if (c.role === 'remote') r++; else p++; } return { projectors: p, remotes: r }; }

module.exports = { start, stop, info: () => ({ ...info(), ...clients() }), resetCode };
