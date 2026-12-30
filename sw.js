const CACHE = 'lors-v43';
const ASSETS = ['./', './index.html', './pneus.js', './entradas.js', './manifest.json', './icon-192.png', './icon-512.png'];

// Internet primeiro: o cache só é usado sem conexão, para uma versão antiga do
// app nunca continuar aberta (e gravando) depois de uma atualização.
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS.map(u => new Request(u, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.hostname.endsWith('googleapis.com')) return; // banco e login: direto
  const doApp = url.origin === self.location.origin;
  e.respondWith(
    fetch(e.request, doApp ? { cache: 'no-cache' } : {}).then(res => {
      if (res && res.ok) {
        const clone = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, clone));
      }
      return res;
    }).catch(() => caches.match(e.request))
  );
});
