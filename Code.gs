/**
 * Lalitha Presentation — Team Uploads (BNI Nucleus) (Google Apps Script)
 * ------------------------------------------------------
 * Saves files that members upload into a "BNI Nucleus Uploads" folder in YOUR Google Drive,
 * and lets the Lalitha Presentation app list and download them. Free, no keys stored in GitHub.
 *
 * Setup (once):
 *   1. script.google.com → New project → paste this whole file → Save.
 *   2. Deploy → New deployment → type "Web app".
 *        Execute as: Me      Who has access: Anyone
 *   3. Approve access, copy the Web app URL, paste it into Lalitha Presentation → Settings → Team uploads → Connect.
 * After editing this code later: Deploy → Manage deployments → Edit → Version: New version → Deploy.
 */

const FOLDER_NAME = 'BNI Nucleus Uploads';
const CHUNK_MAX = 8 * 1024 * 1024;
const RECOVERY_EMAIL = 'bhargavmail93@gmail.com'; // Forgot PIN codes always go here

function doGet() {
  return out_({ ok: true, app: 'bni-nucleus-uploads', ready: !!prop_('ADMIN_KEY') });
}

function doPost(e) {
  try {
    const req = JSON.parse(e.postData.contents || '{}');
    const fn = ACTIONS[req.action];
    if (!fn) return out_({ ok: false, error: 'Unknown action' });
    return out_(fn(req));
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message || err) });
  }
}

const ACTIONS = {
  // First connection from the Lalitha Presentation app sets the admin key and PIN.
  init(req) {
    const lock = LockService.getScriptLock(); lock.waitLock(10000);
    try {
      const existing = prop_('ADMIN_KEY');
      if (existing) admin_(req); // already set up: only a connected computer can change it
      if (!existing) {
        if (!/^\d{4,8}$/.test(req.pin || '')) throw new Error('Choose a 4 to 8 digit PIN.');
        if (!req.adminKey || req.adminKey.length < 16) throw new Error('Admin key too short.');
        setProp_('ADMIN_KEY', req.adminKey);
        const d = {}; d[devId_(req)] = { h: sha_(req.adminKey), n: String(req.devName || 'First computer').slice(0, 60), a: Date.now(), l: Date.now() };
        setProp_('DEVICES', JSON.stringify(d));
      }
      if (req.pin) {
        if (!/^\d{4,8}$/.test(req.pin)) throw new Error('The PIN must be 4 to 8 digits.');
        setProp_('PIN', req.pin);
      }
      saveRoster_(req);
      folder_();
      return { ok: true };
    } finally { lock.releaseLock(); }
  },

  // Lalitha Presentation keeps the member list on the upload page up to date.
  setup(req) { admin_(req); saveRoster_(req); return { ok: true }; },

  // Upload page: check PIN and get the member list.
  info(req) {
    pin_(req);
    return { ok: true, roster: readJson_('roster.json') || JSON.parse(prop_('ROSTER') || '[]'), meeting: JSON.parse(prop_('MEETING') || '{}') };
  },

  // Upload page: start a resumable upload into the Drive folder.
  start(req) {
    const owner = !!req.adminKey; if (owner) admin_(req); else pin_(req); // the laptop saves its own files with the admin key
    const size = Number(req.size);
    if (!req.fileName || !(size > 0)) throw new Error('Missing file details.');
    const meta = {
      uploader: String(req.uploader || '').slice(0, 80), memberId: String(req.memberId || '').slice(0, 40),
      purpose: String(req.purpose || 'other').slice(0, 20), note: String(req.note || '').slice(0, 300),
      meetingNo: String(req.meetingNo || '').slice(0, 10)
    };
    if (owner) meta.key = String(req.key || '').slice(0, 60);
    const body = { name: String(req.fileName).slice(0, 200), parents: [(owner ? filesFolder_() : folder_()).getId()], description: JSON.stringify(meta), mimeType: req.mimeType || 'application/octet-stream' };
    const res = UrlFetchApp.fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size', {
      method: 'post', contentType: 'application/json; charset=UTF-8', payload: JSON.stringify(body), muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'X-Upload-Content-Type': req.mimeType || 'application/octet-stream', 'X-Upload-Content-Length': String(size) }
    });
    const h = res.getHeaders();
    const loc = h.Location || h.location;
    if (res.getResponseCode() !== 200 || !loc) throw new Error('Google Drive refused the upload (' + res.getResponseCode() + ').');
    return { ok: true, session: loc };
  },

  // Upload page: send one piece of the file (base64).
  chunk(req) {
    if (req.adminKey) admin_(req); else pin_(req);
    if (!/^https:\/\/www\.googleapis\.com\/upload\/drive\//.test(req.session || '')) throw new Error('Bad upload session.');
    const bytes = Utilities.base64Decode(req.data || '');
    if (bytes.length > CHUNK_MAX) throw new Error('Piece too large.');
    const start = Number(req.start), total = Number(req.total), end = start + bytes.length - 1;
    const res = UrlFetchApp.fetch(req.session, {
      method: 'put', payload: bytes, contentType: 'application/octet-stream', muteHttpExceptions: true,
      headers: { 'Content-Range': 'bytes ' + start + '-' + end + '/' + total }
    });
    const code = res.getResponseCode();
    if (code === 308) return { ok: true, done: false };
    if (code === 200 || code === 201) { const f = JSON.parse(res.getContentText() || '{}'); return { ok: true, done: true, id: f.id }; }
    throw new Error('Upload piece failed (' + code + '). Please try again.');
  },

  // Visitor sign-in page (QR at the door): no PIN, a separate visitor key.
  visitorInfo(req) {
    visitorKey_(req);
    const r = readJson_('roster.json') || [];
    return { ok: true, members: r.map(function (m) { return m.name; }), meeting: JSON.parse(prop_('MEETING') || '{}') };
  },
  visitor(req) {
    visitorKey_(req);
    const v = req.visitor || {};
    if (!v.name) throw new Error('Please enter your name.');
    const clean = {}; ['name', 'business', 'category', 'phone', 'invitedBy', 'kind', 'ask'].forEach(function (k) { clean[k] = String(v[k] || '').slice(0, 200); });
    if (/^data:image\/(jpeg|png);base64,/.test(v.photo || '') && v.photo.length < 400000) clean.photo = v.photo;
    clean.at = Date.now();
    const dir = sysFolder_(), it = dir.getFoldersByName('visitors'), vf = it.hasNext() ? it.next() : dir.createFolder('visitors');
    vf.createFile('visitor-' + clean.at + '.json', JSON.stringify(clean), 'application/json');
    return { ok: true };
  },
  visitorList(req) {
    admin_(req);
    const dir = sysFolder_(), it = dir.getFoldersByName('visitors'); if (!it.hasNext()) return { ok: true, visitors: [] };
    const out = [], files = it.next().getFiles(), since = Number(req.since) || 0;
    while (files.hasNext()) { const f = files.next(); if (f.getDateCreated().getTime() > since - 60000) { try { const v = JSON.parse(f.getBlob().getDataAsString()); v.fileId = f.getId(); out.push(v); } catch (e) { } } }
    out.sort(function (a, b) { return a.at - b.at; });
    return { ok: true, visitors: out };
  },

  // Phone remote from anywhere: the laptop and the phone swap small messages here (kept in Google's short-term cache)
  rpoll(req) {
    admin_(req);
    const c = CacheService.getScriptCache();
    if (req.rk && prop_('REMOTE_KEY') !== String(req.rk)) setProp_('REMOTE_KEY', String(req.rk));
    if (req.status) { const st = JSON.stringify({ s: req.status, at: Date.now() }); if (st.length < 95000) c.put('rstat', st, 21600); }
    const lock = LockService.getScriptLock(); lock.waitLock(5000);
    const q = JSON.parse(c.get('rq') || '[]'); c.remove('rq');
    lock.releaseLock();
    return { ok: true, cmds: q, phoneAt: +(c.get('rphone') || 0) };
  },
  rstatus(req) {
    remoteKey_(req);
    const c = CacheService.getScriptCache();
    c.put('rphone', String(Date.now()), 21600);
    const s = JSON.parse(c.get('rstat') || 'null');
    return { ok: true, status: s ? s.s : null, at: s ? s.at : 0, now: Date.now() };
  },
  rcmd(req) {
    remoteKey_(req);
    const cmd = String(req.cmd || '').slice(0, 20);
    if (!/^[a-z]+$/.test(cmd)) throw new Error('Unknown button.');
    const c = CacheService.getScriptCache(), lock = LockService.getScriptLock(); lock.waitLock(5000);
    const q = JSON.parse(c.get('rq') || '[]'); q.push({ cmd: cmd, arg: req.arg === undefined ? null : req.arg, at: Date.now() });
    c.put('rq', JSON.stringify(q.slice(-30)), 600); c.put('rphone', String(Date.now()), 21600);
    lock.releaseLock();
    return { ok: true };
  },

  // Quick poll: the laptop opens a question, members vote from their phones (kept in Google's short-term cache, free)
  pollset(req) {
    admin_(req);
    const p = req.poll || {}, c = CacheService.getScriptCache();
    const opts = (p.opts || []).map(function (o) { return String(o).slice(0, 80); }).slice(0, 6);
    if (!p.id || !p.q || opts.length < 2) throw new Error('Poll needs a question and 2 to 6 answers.');
    const cur = JSON.parse(c.get('poll') || 'null');
    c.put('poll', JSON.stringify({ id: String(p.id).slice(0, 20), q: String(p.q).slice(0, 140), opts: opts, open: !!p.open }), 21600);
    if (!cur || cur.id !== p.id) c.put('pv_' + p.id, JSON.stringify({}), 21600);
    return { ok: true };
  },
  pollinfo(req) {
    const p = JSON.parse(CacheService.getScriptCache().get('poll') || 'null');
    return { ok: true, poll: p };
  },
  pollvote(req) {
    const c = CacheService.getScriptCache(), p = JSON.parse(c.get('poll') || 'null');
    if (!p || p.id !== req.id) throw new Error('This poll has finished.');
    if (!p.open) throw new Error('Voting is closed.');
    const opt = Number(req.opt), voter = String(req.voter || '').slice(0, 40);
    if (!(opt >= 0 && opt < p.opts.length) || voter.length < 8) throw new Error('Could not count that vote.');
    const lock = LockService.getScriptLock(); lock.waitLock(8000);
    try {
      const v = JSON.parse(c.get('pv_' + p.id) || '{}');
      if (!(voter in v) && Object.keys(v).length >= 400) throw new Error('Too many votes for one poll.');
      v[voter] = opt; c.put('pv_' + p.id, JSON.stringify(v), 21600);
    } finally { lock.releaseLock(); }
    return { ok: true };
  },
  pollres(req) {
    admin_(req);
    const c = CacheService.getScriptCache(), v = JSON.parse(c.get('pv_' + String(req.id)) || '{}'), counts = [0, 0, 0, 0, 0, 0];
    Object.keys(v).forEach(function (k) { counts[v[k]] = (counts[v[k]] || 0) + 1; });
    return { ok: true, counts: counts, total: Object.keys(v).length };
  },

  // Live share: a member uploads photos from their phone during the meeting and presents them with the same link.
  // The link works only while you keep live share on (closing the meeting ends it), and at most 6 hours.
  liveOpen(req) {
    admin_(req);
    const code = String(req.code || '');
    if (code.length < 10) throw new Error('Live share code too short.');
    const names = (req.names || []).slice(0, 200).map(function (n) { return String(n).slice(0, 80); });
    setProp_('LIVE', JSON.stringify({ code: code, open: true, exp: Date.now() + 6 * 3600000, names: names }));
    const c = CacheService.getScriptCache(); c.remove('lq'); c.remove('lstate');
    return { ok: true };
  },
  liveClose(req) {
    admin_(req);
    setProp_('LIVE', JSON.stringify({ code: '', open: false }));
    const c = CacheService.getScriptCache(); c.remove('lq'); c.remove('lstate');
    return { ok: true };
  },
  liveInfo(req) {
    const s = live_(req);
    return { ok: true, names: s.names || [], state: JSON.parse(CacheService.getScriptCache().get('lstate') || 'null') };
  },
  livePhoto(req) {
    live_(req);
    const tok = String(req.token || ''), name = String(req.name || '').slice(0, 80);
    if (!/^[a-f0-9]{16,40}$/.test(tok) || !name) throw new Error('Please type your name first.');
    const m = /^data:image\/(jpeg|png);base64,(.+)$/.exec(String(req.data || ''));
    if (!m) throw new Error('Only photos can be shared here.');
    if (m[2].length > 4500000) throw new Error('This photo is too big.');
    const dir = sysFolder_(), it = dir.getFoldersByName('live'), live = it.hasNext() ? it.next() : dir.createFolder('live');
    const f = live.createFile(Utilities.newBlob(Utilities.base64Decode(m[2]), 'image/' + m[1], 'live-' + Date.now() + '.' + (m[1] === 'png' ? 'png' : 'jpg')));
    f.setDescription(JSON.stringify({ live: true, token: tok, name: name }));
    liveQ_({ t: 'photo', id: f.getId(), token: tok, name: name });
    return { ok: true, id: f.getId() };
  },
  liveCmd(req) {
    live_(req);
    const cmd = String(req.cmd || ''), tok = String(req.token || '');
    if (['request', 'next', 'prev', 'go', 'stop'].indexOf(cmd) < 0 || !/^[a-f0-9]{16,40}$/.test(tok)) throw new Error('Unknown button.');
    liveQ_({ t: 'cmd', cmd: cmd, arg: req.arg === undefined ? null : Number(req.arg) || 0, token: tok, name: String(req.name || '').slice(0, 80) });
    return { ok: true, state: JSON.parse(CacheService.getScriptCache().get('lstate') || 'null') };
  },
  livePoll(req) {
    admin_(req);
    const c = CacheService.getScriptCache();
    if (req.state) c.put('lstate', JSON.stringify(req.state).slice(0, 90000), 21600);
    const lock = LockService.getScriptLock(); lock.waitLock(5000);
    const q = JSON.parse(c.get('lq') || '[]'); c.remove('lq');
    lock.releaseLock();
    return { ok: true, events: q };
  },
  liveList(req) {
    admin_(req);
    const it = sysFolder_().getFoldersByName('live'), files = [];
    if (!it.hasNext()) return { ok: true, files: files };
    const all = it.next().getFiles();
    while (all.hasNext()) { const f = all.next(); let meta = {}; try { meta = JSON.parse(f.getDescription() || '{}'); } catch (e) { } files.push({ id: f.getId(), name: f.getName(), size: f.getSize(), created: f.getDateCreated().getTime(), uploader: meta.name || '' }); }
    return { ok: true, files: files };
  },
  liveGet(req) {
    admin_(req);
    const f = DriveApp.getFileById(String(req.id));
    let meta = {}; try { meta = JSON.parse(f.getDescription() || '{}'); } catch (e) { }
    if (!meta.live) throw new Error('Not a live-share photo.');
    return { ok: true, data: Utilities.base64Encode(f.getBlob().getBytes()), mimeType: f.getMimeType() };
  },

  // A new computer (web, Mac or Windows app) joins: a 6-digit code goes to the owner's fixed Gmail
  joinStart(req) {
    if (!prop_('ADMIN_KEY')) throw new Error('Not set up yet.');
    const now = Date.now(), sent = JSON.parse(prop_('JOIN_SENT') || '[]').filter(function (t) { return now - t < 3600000; });
    if (sent.length >= 5) throw new Error('Too many codes asked in the last hour. Please wait and try again.');
    const code = String(Math.floor(100000 + Math.random() * 900000));
    setProp_('JOIN', JSON.stringify({ h: sha_(code), exp: now + 15 * 60000, tries: 0 }));
    sent.push(now); setProp_('JOIN_SENT', JSON.stringify(sent));
    mailCode_('Code to connect a computer', code, 'Someone asked to connect a computer to your Lalitha Presentation (Google Drive). Type this code in that computer: Settings → Admin.', String(req.devName || ''));
    return { ok: true, to: RECOVERY_EMAIL.replace(/^(.{2}).*(.{2}@.*)$/, '$1•••$2') };
  },
  joinFinish(req) {
    const j = JSON.parse(prop_('JOIN') || 'null');
    if (!j || Date.now() > j.exp) throw new Error('This code has expired. Ask for a new one.');
    if (j.tries >= 5) throw new Error('Too many wrong tries. Ask for a new code.');
    if (sha_(String(req.code || '').trim()) !== j.h) { j.tries++; setProp_('JOIN', JSON.stringify(j)); Utilities.sleep(800); throw new Error('Wrong code. Check the email and try again.'); }
    setProp_('JOIN', 'null');
    // each computer gets its own key, so the admin can remove it later
    const token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
    const d = devices_(); d[devId_(req)] = { h: sha_(token), n: String(req.devName || 'Computer').slice(0, 60), a: Date.now(), l: Date.now() };
    setProp_('DEVICES', JSON.stringify(d));
    return { ok: true, adminKey: token, pin: prop_('PIN') || '' };
  },
  pinGet(req) { admin_(req); adminPin_(req); return { ok: true, pin: prop_('PIN') || '' }; },

  // ---------- Admin: computers using the app, admin PIN ----------
  devHello(req) {
    const id = admin_(req), d = devices_();
    if (d[id]) { d[id].l = Date.now(); if (req.devName) d[id].n = String(req.devName).slice(0, 60); setProp_('DEVICES', JSON.stringify(d)); }
    return { ok: true, hasAdminPin: !!prop_('ADMIN_PIN') };
  },
  adminLogin(req) { admin_(req); adminPin_(req); return { ok: true }; },
  adminSetPin(req) {
    admin_(req);
    if (prop_('ADMIN_PIN')) adminPin_(req); // changing needs the current admin PIN
    const p = String(req.newPin || '');
    if (!/^\d{4,8}$/.test(p)) throw new Error('The admin PIN must be 4 to 8 digits.');
    setProp_('ADMIN_PIN', sha_('lp-admin:' + p));
    return { ok: true };
  },
  // Forgot the admin PIN (master password): a 6-digit code goes ONLY to the owner's Gmail
  adminForgot(req) {
    admin_(req);
    const now = Date.now(), sent = JSON.parse(prop_('ARESET_SENT') || '[]').filter(function (t) { return now - t < 3600000; });
    if (sent.length >= 4) throw new Error('Too many codes asked in the last hour. Please wait and try again.');
    const code = String(Math.floor(100000 + Math.random() * 900000));
    setProp_('ARESET', JSON.stringify({ h: sha_(code), exp: now + 15 * 60000, tries: 0 }));
    sent.push(now); setProp_('ARESET_SENT', JSON.stringify(sent));
    mailCode_('Code to reset your admin PIN', code, 'Someone asked to reset the admin PIN (master password) of Lalitha Presentation. Type this code in Settings → Admin → Forgot admin PIN, then choose a new admin PIN.', String(req.devName || ''));
    return { ok: true, to: RECOVERY_EMAIL.replace(/^(.{2}).*(.{2}@.*)$/, '$1•••$2') };
  },
  adminReset(req) { // emailed code + new admin PIN
    admin_(req);
    const j = JSON.parse(prop_('ARESET') || 'null');
    if (!j || Date.now() > j.exp) throw new Error('This code has expired. Ask for a new one.');
    if (j.tries >= 5) { setProp_('ARESET', 'null'); throw new Error('Too many wrong codes. Ask for a new one.'); }
    if (sha_(String(req.code || '').trim()) !== j.h) { j.tries++; setProp_('ARESET', JSON.stringify(j)); Utilities.sleep(800); throw new Error('Wrong code. Check the email and try again.'); }
    const p = String(req.newPin || ''); if (!/^\d{4,8}$/.test(p)) throw new Error('The admin PIN must be 4 to 8 digits.');
    setProp_('ARESET', 'null'); setProp_('ADMIN_PIN', sha_('lp-admin:' + p)); setProp_('ADMIN_BAD', '[]');
    MailApp.sendEmail({ to: RECOVERY_EMAIL, subject: 'Lalitha Presentation — your admin PIN was changed', body: 'Your admin PIN (master password) was just reset using the code sent to this email. If this was not you, reset it again now from Settings → Admin.' });
    return { ok: true };
  },
  devList(req) {
    const me = admin_(req); adminPin_(req);
    const d = devices_();
    return { ok: true, devices: Object.keys(d).map(function (k) { return { id: k, name: d[k].n, added: d[k].a, last: d[k].l, me: k === me }; }) };
  },
  devRemove(req) {
    const me = admin_(req); adminPin_(req);
    const d = devices_(), ids = req.all ? Object.keys(d).filter(function (k) { return k !== me; }) : [String(req.id || '')];
    if (ids.indexOf(me) >= 0) throw new Error('This is the computer you are using.');
    ids.forEach(function (k) { delete d[k]; });
    setProp_('DEVICES', JSON.stringify(d));
    if (req.all) { setProp_('REMOTE_KEY', ''); } // phone remotes stop too
    return { ok: true, removed: ids.length };
  },

  // App lock: Forgot PIN sends a 6-digit code to the recovery email, from your own Gmail
  // The recovery email is fixed to the owner's Gmail; nobody can change it from the app
  setRecovery(req) { admin_(req); return { ok: true, email: RECOVERY_EMAIL }; },
  sendRecovery(req) {
    admin_(req);
    const to = RECOVERY_EMAIL;
    if (!to) throw new Error('No recovery email saved yet. Add it in Settings → App lock.');
    const now = Date.now(), sent = JSON.parse(prop_('RECOVERY_SENT') || '[]').filter(function (t) { return now - t < 3600000; });
    if (sent.length >= 4) throw new Error('Too many codes asked in the last hour. Please wait and try again.');
    const code = String(Math.floor(100000 + Math.random() * 900000));
    setProp_('RECOVERY', JSON.stringify({ h: sha_(code), exp: now + 15 * 60000, tries: 0 }));
    sent.push(now); setProp_('RECOVERY_SENT', JSON.stringify(sent));
    MailApp.sendEmail({
      to: to,
      subject: 'Lalitha Presentation – your PIN recovery code ' + code,
      htmlBody: '<div style="font-family:Arial,sans-serif;font-size:15px;color:#111">' +
        '<p>Your code to reset the Lalitha Presentation app PIN:</p>' +
        '<p style="font-size:32px;font-weight:bold;letter-spacing:6px;color:#CF2030">' + code + '</p>' +
        '<p>It works for 15 minutes. If you did not ask for this, someone tried to open your app. Your data is safe while they do not have this code.</p></div>'
    });
    const u = to.split('@')[0], d = to.split('@')[1];
    return { ok: true, to: u.slice(0, 2) + '•••' + u.slice(-2) + '@' + d };
  },
  checkRecovery(req) {
    admin_(req);
    const r = JSON.parse(prop_('RECOVERY') || 'null');
    if (!r || Date.now() > r.exp) throw new Error('This code has expired. Tap Send a new code.');
    if (r.tries >= 5) { PropertiesService.getScriptProperties().deleteProperty('RECOVERY'); throw new Error('Too many wrong codes. Tap Send a new code.'); }
    if (sha_(String(req.code || '')) !== r.h) { r.tries++; setProp_('RECOVERY', JSON.stringify(r)); Utilities.sleep(800); throw new Error('Wrong code. Check the email and try again.'); }
    PropertiesService.getScriptProperties().deleteProperty('RECOVERY');
    return { ok: true };
  },

  // Sync between laptops + weekly backups (admin only)
  saveState(req) {
    admin_(req);
    writeJson_('state.json', { savedAt: Number(req.savedAt) || Date.now(), device: String(req.device || ''), data: req.data });
    return { ok: true };
  },
  loadState(req) {
    admin_(req);
    const s = readJson_('state.json');
    if (req.peek) return { ok: true, savedAt: s ? s.savedAt : 0, device: s ? s.device : '' };
    return { ok: true, state: s };
  },
  backup(req) {
    admin_(req);
    const dir = sysFolder_(), it = dir.getFoldersByName('backups'), bf = it.hasNext() ? it.next() : dir.createFolder('backups');
    const name = 'backup-' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd_HHmm') + '.json';
    bf.createFile(name, JSON.stringify(req.data), 'application/json');
    const all = [], files = bf.getFiles(); while (files.hasNext()) all.push(files.next());
    all.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
    all.slice(12).forEach(function (f) { f.setTrashed(true); });
    return { ok: true, name: name };
  },

  // Lalitha Presentation: list uploads (newest first).
  list(req) {
    admin_(req);
    const it = folder_().getFiles(), files = [];
    while (it.hasNext()) {
      const f = it.next();
      let meta = {}; try { meta = JSON.parse(f.getDescription() || '{}'); } catch (e) { }
      files.push({ id: f.getId(), name: f.getName(), mimeType: f.getMimeType(), size: f.getSize(), created: f.getDateCreated().getTime(), meta });
    }
    files.sort((a, b) => b.created - a.created);
    return { ok: true, files };
  },

  // Lalitha Presentation: download one piece of a file (base64).
  get(req) {
    admin_(req);
    const f = DriveApp.getFileById(req.id);
    if (!inFolder_(f)) throw new Error('Not an upload file.');
    const start = Number(req.start) || 0, len = Math.min(Number(req.length) || CHUNK_MAX, CHUNK_MAX);
    const res = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(req.id) + '?alt=media', {
      muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), Range: 'bytes=' + start + '-' + (start + len - 1) }
    });
    const code = res.getResponseCode();
    if (code !== 200 && code !== 206) throw new Error('Download failed (' + code + ').');
    return { ok: true, data: Utilities.base64Encode(res.getContent()), total: f.getSize() };
  },

  // Lalitha Presentation: move an upload to the Drive bin.
  trash(req) {
    admin_(req);
    const f = DriveApp.getFileById(req.id);
    if (!inFolder_(f)) throw new Error('Not an upload file.');
    f.setTrashed(true);
    return { ok: true };
  }
};

// ---------- helpers ----------
function live_(req) {
  const s = JSON.parse(prop_('LIVE') || 'null');
  if (!s || !s.open || !s.code || String(req.c || '') !== s.code || Date.now() > s.exp) { Utilities.sleep(500); throw new Error('This live-share link has expired. Ask the presenter for the new QR code.'); }
  return s;
}
function liveQ_(ev) {
  const c = CacheService.getScriptCache(), lock = LockService.getScriptLock(); lock.waitLock(8000);
  try { const q = JSON.parse(c.get('lq') || '[]'); ev.at = Date.now(); q.push(ev); c.put('lq', JSON.stringify(q.slice(-60)), 3600); }
  finally { lock.releaseLock(); }
}
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function remoteKey_(req) { const k = prop_('REMOTE_KEY'); if (!k || String(req.rk || '') !== k) throw new Error('This remote link has expired. Ask for the new link.'); }
function sha_(s) { return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s).map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join(''); }
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }
function setProp_(k, v) { PropertiesService.getScriptProperties().setProperty(k, v); }
// Each computer has its own key (removable by the admin). Returns the computer's id.
function admin_(req) {
  const k = prop_('ADMIN_KEY'); if (!k) throw new Error('Not set up yet.');
  const d = devices_(), h = sha_(String(req.adminKey || ''));
  const ids = Object.keys(d);
  for (var i = 0; i < ids.length; i++) if (d[ids[i]].h === h) return ids[i];
  if (!ids.length && req.adminKey === k) { const id = devId_(req); d[id] = { h: h, n: String(req.devName || 'First computer').slice(0, 60), a: Date.now(), l: Date.now() }; setProp_('DEVICES', JSON.stringify(d)); return id; }
  Utilities.sleep(500);
  throw new Error('REMOVED: This computer is not connected (or was removed by the admin). Settings → Admin → Email me a code to connect it.');
}
function mailCode_(title, code, why, from) {
  MailApp.sendEmail({
    to: RECOVERY_EMAIL, subject: 'Lalitha Presentation — ' + title + ': ' + code,
    body: why + '\n\nCode: ' + code + '\n\nIt works for 15 minutes. If this was not you, ignore this email — nothing changes without the code.',
    htmlBody: '<div style="font-family:Arial,sans-serif;font-size:15px;color:#111;max-width:480px">' +
      '<p style="font-size:13px;color:#CF2030;font-weight:bold;letter-spacing:1px">LALITHA PRESENTATION</p>' +
      '<h2 style="margin:0 0 8px">' + title + '</h2><p>' + why + '</p>' +
      '<p style="font-size:34px;font-weight:bold;letter-spacing:8px;color:#CF2030;margin:18px 0">' + code + '</p>' +
      (from ? '<p style="color:#555">Asked from: ' + from.replace(/[<>&]/g, '') + '</p>' : '') +
      '<p style="color:#555">It works for 15 minutes. If this was not you, ignore this email — nothing changes without the code.</p></div>'
  });
}
function devices_() { return JSON.parse(prop_('DEVICES') || '{}'); }
function devId_(req) { return String(req.dev || ('dev' + Date.now())).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40); }
function adminPin_(req) {
  const h = prop_('ADMIN_PIN');
  if (!h) throw new Error('NO_ADMIN_PIN: Create your admin PIN first.');
  const now = Date.now(), bad = JSON.parse(prop_('ADMIN_BAD') || '[]').filter(function (t) { return now - t < 900000; });
  if (bad.length >= 6) throw new Error('Too many wrong admin PINs. Wait 15 minutes, or use Forgot admin PIN.');
  if (sha_('lp-admin:' + String(req.apin || '')) !== h) { bad.push(now); setProp_('ADMIN_BAD', JSON.stringify(bad)); Utilities.sleep(800); throw new Error('Wrong admin PIN.'); }
}
function visitorKey_(req) {
  const k = prop_('VISITOR_KEY');
  if (!k || String(req.k || '') !== k) { Utilities.sleep(800); throw new Error('This sign-in link has expired. Please ask at the front desk.'); }
}
function pin_(req) {
  const p = prop_('PIN');
  if (!p) throw new Error('Uploads are not set up yet. Ask the chapter admin.');
  if (String(req.pin || '') !== p) { Utilities.sleep(1200); throw new Error('Wrong PIN. Ask your chapter admin for the PIN.'); }
}
function saveRoster_(req) {
  if (Array.isArray(req.roster)) writeJson_('roster.json', req.roster.slice(0, 150));
  if (req.meeting) setProp_('MEETING', JSON.stringify(req.meeting));
  if (req.visitorKey) setProp_('VISITOR_KEY', String(req.visitorKey));
}
function sysFolder_() {
  const f = folder_(), it = f.getFoldersByName('_app');
  return it.hasNext() ? it.next() : f.createFolder('_app');
}
function writeJson_(name, obj, folder) {
  const dir = folder || sysFolder_(), it = dir.getFilesByName(name), txt = JSON.stringify(obj);
  if (it.hasNext()) { it.next().setContent(txt); } else { dir.createFile(name, txt, 'application/json'); }
}
function readJson_(name, folder) {
  const it = (folder || sysFolder_()).getFilesByName(name);
  if (!it.hasNext()) return null;
  try { return JSON.parse(it.next().getBlob().getDataAsString()); } catch (e) { return null; }
}
function folder_() {
  const id = prop_('FOLDER_ID');
  if (id) { try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) { } }
  const f = DriveApp.createFolder(FOLDER_NAME);
  setProp_('FOLDER_ID', f.getId());
  return f;
}
function inFolder_(file) {
  const ids = [folder_().getId(), filesFolder_().getId()], ps = file.getParents();
  while (ps.hasNext()) if (ids.indexOf(ps.next().getId()) >= 0) return true;
  return false;
}
// the laptop's own files (PPT, PDF, videos, music…) saved to Drive: BNI Nucleus Uploads → _app → files
function filesFolder_() {
  const s = sysFolder_(), it = s.getFoldersByName('files');
  return it.hasNext() ? it.next() : s.createFolder('files');
}
// Run this once from the editor if Google does not ask for permission on deploy.
function authorize() { folder_(); UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/about?fields=user', { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } }); }
