// SPDX-License-Identifier: GPL-2.0-only
// Service Worker:
// 1. Injects COOP/COEP headers so WebAssembly threads work on static hosts (GitHub Pages).
// 2. Precaches built assets from precache.json for offline field use.

const BUILD = '__BUILD_ID__';
const CACHE = `fpv-band-monitor-${BUILD}`;

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const res = await fetch('./precache.json', { cache: 'no-store' });
        if (res.ok) {
          const { files } = await res.json();
          const cache = await caches.open(CACHE);
          await cache.addAll(files.map((f) => new Request(f, { cache: 'reload' })));
        }
      } catch {
        // Dev server has no precache.json; skip precaching
      }
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      await self.clients.claim();
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k.startsWith('fpv-band-monitor-') && k !== CACHE)
          .map((k) => caches.delete(k)),
      );
    })(),
  );
});

function isolated(response) {
  if (response.status === 0) return response;
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'cross-origin');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(req, { ignoreSearch: req.mode === 'navigate' });
      if (hit) return isolated(hit);
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return isolated(res);
    })(),
  );
});
