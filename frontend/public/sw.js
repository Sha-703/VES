/* Service worker VES : permet de recharger l'application sans internet (poste de vote hors ligne).
   - Pages : réseau d'abord (toujours à jour), cache en secours.
   - Fichiers de l'application (JS, CSS, images) : cache d'abord, mis à jour en arrière-plan.
   - L'API (autre domaine) n'est JAMAIS interceptée ni mise en cache. */
const CACHE = 'ves-shell-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add(new Request('./', { cache: 'reload' }))).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin || url.pathname.endsWith('/sw.js')) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put('./', copy)); return res; })
        .catch(() => caches.match('./').then((hit) => hit || Response.error())),
    );
    return;
  }
  event.respondWith(
    caches.match(req).then((hit) => {
      const network = fetch(req).then((res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } return res; }).catch(() => hit);
      return hit || network;
    }),
  );
});
