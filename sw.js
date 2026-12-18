// Service worker : pré-cache de l'application, cache-first, page hors ligne, mise à jour contrôlée.
const VERSION = 'v3';
const CACHE = `reservation-salles-${VERSION}`;
const PRECACHE = [
  './', 'index.html', 'offline.html', 'style.css', 'manifest.webmanifest', 'donnees.json',
  'js/app.js', 'js/db.js', 'js/rules.js', 'js/dom.js', 'js/storage.js',
  'vendor/sql-wasm.js', 'vendor/sql-wasm.wasm',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png',
];

self.addEventListener('install', (e) => {
  // Pas de skipWaiting automatique : l'utilisateur choisit quand mettre à jour (message SKIP_WAITING).
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('reservation-salles-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (e) => { if (e.data === 'SKIP_WAITING') self.skipWaiting(); });

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit; // cache-first : l'app tourne sans réseau
    try {
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    } catch {
      if (req.mode === 'navigate') return (await cache.match('offline.html')) || Response.error();
      return Response.error();
    }
  })());
});
