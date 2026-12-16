// Service worker: makes the site installable on phones and keeps the last
// loaded data available when the connection is weak. Data and pages use
// network-first so new cards and prices show up as soon as they are saved.
const CACHE = 'pkc-v6';
const SHELL = [
  './', 'index.html', 'admin.html', 'css/style.css', 'manifest.webmanifest',
  'js/common.js', 'js/gallery.js', 'js/admin.js', 'js/scanner.js', 'js/auto-match.js', 'js/native.js',
  'data/catalog.json',
  'icons/icon-192.png', 'icons/icon-512.png', 'data/cards.json', 'data/prices.json',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => Promise.allSettled(SHELL.map(u => c.add(u)))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // GitHub API, CDN and image hosts go straight to the network
  const isImage = req.destination === 'image' || /\.(jpg|jpeg|png|webp|gif|svg)$/i.test(url.pathname);
  if (isImage) {
    e.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => hit)));
    return;
  }
  e.respondWith(fetch(req).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req)));
});
