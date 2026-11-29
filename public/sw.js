// Crevo AI — Lightweight Deploy-Safe Service Worker (PWA)
const CACHE_NAME = 'crevo-pwa-v1';
const STATIC_ASSETS = [
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
  '/favicon.svg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(STATIC_ASSETS)).catch(() => undefined)
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never intercept cross-origin requests or API calls
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  // For cached static icons/manifest, serve cache-first with network fallback
  if (STATIC_ASSETS.includes(url.pathname)) {
    event.respondWith(
      caches.match(req).then((cached) => cached || fetch(req))
    );
    return;
  }

  // For page navigations, always prefer live network so deploys are instant,
  // with a friendly offline fallback only when completely disconnected.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(
        () =>
          new Response(
            '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Crevo AI — Offline</title><style>body{font-family:system-ui,sans-serif;background:#faf8ff;color:#111827;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center}.card{background:#fff;border:1px solid #e4dcf2;border-radius:16px;padding:28px;max-width:360px;box-shadow:0 8px 30px rgba(87,28,134,.08)}h1{font-size:20px;color:#571c86;margin:0 0 8px}p{font-size:14px;color:#4b5563;margin:0 0 18px}button{background:#571c86;color:#fff;border:none;border-radius:10px;padding:10px 18px;font-weight:700;cursor:pointer}</style></head><body><div class="card"><h1>You\'re offline</h1><p>Crevo AI needs an internet connection to generate thumbnails, clips, and daily posts.</p><button onclick="location.reload()">Try Again</button></div></body></html>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          )
      )
    );
  }
});
