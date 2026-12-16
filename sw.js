// Lalitha Presentation — offline cache. Bump VERSION on every release so reopening picks up the update.
const VERSION = 'lalitha-presentation-4.30.0';
const FILES = ['./', './index.html', './upload.html', './visitor.html', './remote.html', './poll.html', './live.html', './anthem.mp3', './apps-script.html', './manifest.webmanifest', './lib/html2canvas-pro.min.js', './icons/icon-192.png', './icons/icon-512.png', './icons/icon-180.png', './icons/maskable-512.png', './logos/bni-nucleus-wide.png', './logos/bni-nucleus-stacked.png', './logos/worlds-no1-region.png', './logos/lalitha-icon.png', './photos/kp-kvt-ramesh.jpg', './photos/kp-midhun-kommana.jpg', './photos/kp-uday-kumar.jpg', './photos/kp-harsha-vardan-reddy.jpg', './photos/kp-surya-teja.jpg'].concat(Array.from({ length: 39 }, (_, i) => `./photos/oct26/m${i + 1}.jpg`)).concat(['FoxitDingbats.pfb', 'FoxitFixed.pfb', 'FoxitFixedBold.pfb', 'FoxitFixedBoldItalic.pfb', 'FoxitFixedItalic.pfb', 'FoxitSerif.pfb', 'FoxitSerifBold.pfb', 'FoxitSerifBoldItalic.pfb', 'FoxitSerifItalic.pfb', 'FoxitSymbol.pfb', 'LiberationSans-Bold.ttf', 'LiberationSans-BoldItalic.ttf', 'LiberationSans-Italic.ttf', 'LiberationSans-Regular.ttf'].map(f => './pdfjs/standard_fonts/' + f));
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // never touch Google Apps Script calls
  e.respondWith(caches.match(e.request, { ignoreSearch: u.pathname.endsWith('/index.html') || u.pathname.endsWith('/') }).then(hit => {
    const net = fetch(e.request).then(r => { if (r.ok) caches.open(VERSION).then(c => c.put(e.request, r.clone())); return r; }).catch(() => hit);
    return hit || net;
  }));
});
