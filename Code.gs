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
      if (existing && existing !== req.adminKey) throw new Error('This script is already connected to another Lalitha Presentation computer. Paste the admin key from that computer.');
      if (!existing) {
        if (!/^\d{4,8}$/.test(req.pin || '')) throw new Error('Choose a 4 to 8 digit PIN.');
        if (!req.adminKey || req.adminKey.length < 16) throw new Error('Admin key too short.');
        setProp_('ADMIN_KEY', req.adminKey);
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
    return { ok: true, roster: JSON.parse(prop_('ROSTER') || '[]'), meeting: JSON.parse(prop_('MEETING') || '{}') };
  },

  // Upload page: start a resumable upload into the Drive folder.
  start(req) {
    pin_(req);
    const size = Number(req.size);
    if (!req.fileName || !(size > 0)) throw new Error('Missing file details.');
    const meta = {
      uploader: String(req.uploader || '').slice(0, 80), memberId: String(req.memberId || '').slice(0, 40),
      purpose: String(req.purpose || 'other').slice(0, 20), note: String(req.note || '').slice(0, 300),
      meetingNo: String(req.meetingNo || '').slice(0, 10)
    };
    const body = { name: String(req.fileName).slice(0, 200), parents: [folder_().getId()], description: JSON.stringify(meta), mimeType: req.mimeType || 'application/octet-stream' };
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
    pin_(req);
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
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }
function setProp_(k, v) { PropertiesService.getScriptProperties().setProperty(k, v); }
function admin_(req) { const k = prop_('ADMIN_KEY'); if (!k || req.adminKey !== k) throw new Error('Admin key does not match. Reconnect in Lalitha Presentation → Settings → Team uploads.'); }
function pin_(req) {
  const p = prop_('PIN');
  if (!p) throw new Error('Uploads are not set up yet. Ask the chapter admin.');
  if (String(req.pin || '') !== p) { Utilities.sleep(1200); throw new Error('Wrong PIN. Ask your chapter admin for the PIN.'); }
}
function saveRoster_(req) {
  if (Array.isArray(req.roster)) setProp_('ROSTER', JSON.stringify(req.roster.slice(0, 120).map(function (m) { return { id: String(m.id).slice(0, 40), name: String(m.name).slice(0, 60), business: String(m.business || '').slice(0, 60) }; })));
  if (req.meeting) setProp_('MEETING', JSON.stringify(req.meeting));
}
function folder_() {
  const id = prop_('FOLDER_ID');
  if (id) { try { const f = DriveApp.getFolderById(id); if (!f.isTrashed()) return f; } catch (e) { } }
  const f = DriveApp.createFolder(FOLDER_NAME);
  setProp_('FOLDER_ID', f.getId());
  return f;
}
function inFolder_(file) {
  const fid = folder_().getId(), ps = file.getParents();
  while (ps.hasNext()) if (ps.next().getId() === fid) return true;
  return false;
}
// Run this once from the editor if Google does not ask for permission on deploy.
function authorize() { folder_(); UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/about?fields=user', { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } }); }
